import {searchVois} from "./brand-analytics.mjs";

const origin="https://timmel6.github.io", day=86400000;
function reply(status,body) {
  return new Response(body===null?null:JSON.stringify(body),{status,headers:{
    "Content-Type":"application/json; charset=utf-8",
    "Access-Control-Allow-Origin":origin, "Access-Control-Allow-Methods":"POST, OPTIONS",
    "Access-Control-Allow-Headers":"Authorization, Content-Type",
    "Cache-Control":"no-store", Vary:"Origin"
  }});
}
async function matches(a,b) {
  if (typeof a!=="string"||!/^[-_A-Za-z0-9]{32,128}$/.test(a)|| typeof b!=="string" || !/^[-_A-Za-z0-9]{32,128}$/.test(b)) return false;
  const bytes=new TextEncoder();
  const sha=x=>crypto.subtle.digest("SHA-256",bytes.encode(x)).then(r=>new Uint8Array(r));
  const [x,y]=await Promise.all([sha(a),sha(b)]);
  let diff=0; for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
  return diff===0;
}
const fmt=ms=>new Date(ms).toISOString().slice(0,19).replace("T"," ");

export async function voisRoute(req,env,search=searchVois,now=Date.now()) {
  if(req.headers.get("Origin")!==origin)return reply(403,{error:"Доступ только из Радара."});
  if(req.method==="OPTIONS")return reply(204,null);
  if(req.method!=="POST")return reply(405,{error:"Нужен POST."});
  if(!env.BRAND_ANALYTICS_MCP_URL || !/^[-_A-Za-z0-9]{32,128}$/.test(env.RADAR_VOIS_TEAM_CODE??""))return reply(503,{error:"Brand Analytics пока не настроен."});
  if(!await matches((req.headers.get("Authorization")??"").match(/^Bearer (.+)$/)?.[1],env.RADAR_VOIS_TEAM_CODE))
    return reply(401,{error:"Неверный код доступа команды."});
  if(!/^application\/json(?:;|$)/i.test(req.headers.get("Content-Type")??""))return reply(415,{error:"Нужен JSON."});
  let value;
  try {
    const reader=req.body?.getReader();
    if(!reader) return reply(400,{error:"Нет запроса."});
    let size=0, input="", dec=new TextDecoder();
    for(;;){
      const {value:chunk,done}=await reader.read();
      if(done)break;
      size+=chunk.byteLength;
      if(size>3500){void reader.cancel().catch(()=>{});return reply(413,{error:"Слишком большой запрос."});}
      input+=dec.decode(chunk,{stream:true});
    }
    value=JSON.parse(input+dec.decode());
  } catch {return reply(400,{error:"Не удалось прочитать запрос."});}
  const {query,from,to}=value??{};
  if(typeof query!=="string" || !query.trim() || query.length>300 ||
    !Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>=to||from<Date.UTC(2004,0,1)||
    to>now+5*60000||to-from>31*day)
    return reply(400,{error:"Проверьте запрос и период (не более 31 дня)."});
  try {
    const batch=await search({endpoint:env.BRAND_ANALYTICS_MCP_URL,query,
      period:{from:fmt(Math.floor(from/1000)*1000),to:fmt(Math.ceil(to/1000)*1000),timezone:"Etc/UTC"},limit:50});
    return reply(200,{items:batch.results.filter(r=>{const t=Date.parse(r.publishedAt);return t>=from&&t<=to;}),
      truncated:batch.total>batch.received, skipped:batch.skipped});
  } catch {return reply(502,{error:"Сервис Brand Analytics не ответил на поиск."});}
}
