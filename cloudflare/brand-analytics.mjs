const THEME = 14039292;
const PERIODS = new Set(["last24h","last7d","last30d"]);
const HOSTS = new Set(["facebook.com","www.facebook.com","m.facebook.com","mbasic.facebook.com"]);

/** @param {string} query @param {string | {from:string,to:string,timezone:string}} period @param {number} limit */
export function argumentsFor(query, period = "last24h", limit = 30) {
  if (typeof query !== "string" || !query.trim() || query.length > 300)
    throw new Error("Запрос должен содержать от 1 до 300 символов.");
  const goodPeriod = typeof period === "string" ? PERIODS.has(period) :
    period != null && period.timezone === "Etc/UTC" &&
    [period.from,period.to].every(v => typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d\d:\d\d:\d\d$/.test(v));
  if (!goodPeriod) throw new Error("Недопустимый период.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 150) throw new Error("Лимит: 1–150.");
  return {
    theme_id: THEME, period, query: query.trim(),
    filter: { fsource: {"4":"on","18011":"on"}, ftype: {post:"on"}, fot: {"2":"on"} },
    limit, sorting_field:"time_create", sorting_order:"DESC"
  };
}

function postUrl(raw) {
  if (typeof raw !== "string") return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!HOSTS.has(u.hostname) || !["http:","https:"].includes(u.protocol) || u.username || u.password || u.port)
    return null;
  const path = u.pathname.replace(/\/+$/, "");
  const m = path.match(/^\/(?:groups\/)?([\w.\-]+)\/(?:posts|permalink)\/(\d+)$/i);
  if (m) return { url:"https://www.facebook.com"+path+"/", key:m[1].toLowerCase()+":"+m[2] };
  return null;
}

function readPayload(result) {
  if (result?.isError) throw new Error("Brand Analytics отклонил запрос поиска.");
  const candidates = [result?.structuredContent, result];
  for (const x of result?.content ?? []) if (x.type === "text") {
    try { candidates.push(JSON.parse(x.text)); } catch {}
  }
  for (const item of candidates) for (const p of [item,item?.data,item?.result]) {
    if (Array.isArray(p?.messages)) return p;
  }
  throw new Error("Формат живого ответа не распознан: неизвестна структура messages.");
}

export function normalize(result) {
  const payload = readPayload(result);
  const items = new Map();
  let skipped = 0;
  for (const row of payload.messages) {
    const link = postUrl(row.url ?? row.link ?? row.permalink);
    const date = row.time ?? row.timeCreate ?? row.time_create;
    const timestamp = typeof date === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(date) ? Date.parse(date) : NaN;
    const body = row.text ?? row.messageText ?? row.message_text ?? row.content;
    if (!link || !Number.isFinite(timestamp) || typeof body !== "string" || !body.trim()) { skipped++; continue; }
    if (!items.has(link.key)) items.set(link.key,{
      source:"Facebook", url:link.url, publishedAt:new Date(timestamp).toISOString(),
      text:body.trim(), title:[...body.trim().split("<ecsn_subtitles/>",1)[0].replace(/\s+/gu," ")].slice(0,150).join("")
    });
  }
  return {
    total:Number.isInteger(payload.total) ? payload.total : payload.messages.length,
    received:payload.messages.length, skipped,
    results:[...items.values()].sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt))
  };
}

async function parseResponse(response, id) {
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    try { return await response.json(); } catch { throw new Error("Ответ MCP не в формате JSON."); }
  }
  if (!response.body) throw new Error("Пустой поток MCP.");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const {value,done} = await reader.read();
      buffer += (done ? decoder.decode() : decoder.decode(value,{stream:true}));
      if (buffer.length > 12000000) throw new Error("Слишком большой ответ MCP.");
      const chunks = buffer.split(/\r?\n\r?\n/);
      buffer = chunks.pop() ?? "";
      if (done && buffer) chunks.push(buffer);
      for (const chunk of chunks) {
        const data = chunk.split(/\r?\n/).filter(s=>s.startsWith("data:")).map(s=>s.slice(5).trimStart()).join("\n");
        if (!data) continue;
        let msg;
        try { msg = JSON.parse(data); } catch { continue; }
        if (msg.id === id) return msg;
      }
      if (done) throw new Error("В потоке MCP не было ответа на запрос.");
    }
  } finally { void reader.cancel().catch(()=>{}); }
}

export async function searchVois({endpoint, query, period, limit, fetcher = fetch}) {
  const arguments_ = argumentsFor(query,period,limit);
  let u;
  try { u = new URL(endpoint); } catch { throw new Error("Не задана ссылка MCP."); }
  if (u.protocol !== "https:" || u.username || u.password || u.hash) throw new Error("Нужна HTTPS-ссылка MCP.");
  let session, version;
  async function send(method, params, id) {
    const headers = {"Accept":"application/json, text/event-stream","Content-Type":"application/json"};
    if (session) headers["Mcp-Session-Id"] = session;
    if (version) headers["MCP-Protocol-Version"] = version;
    const payload = {jsonrpc:"2.0",method,params,...(id === undefined ? {} : {id})};
    let res;
    try {
      res = await fetcher(u,{method:"POST",headers,redirect:"error",body:JSON.stringify(payload),signal:AbortSignal.timeout(25000)});
    } catch { throw new Error("Не удалось связаться с сервером MCP."); }
    if (!res.ok) throw new Error("Brand Analytics MCP: HTTP "+res.status);
    if (id === undefined) { if (res.body) void res.body.cancel().catch(()=>{}); return; }
    if (method === "initialize") session = res.headers.get("Mcp-Session-Id");
    let msg;
    try { msg = await parseResponse(res,id); } catch { throw new Error("Не удалось прочитать ответ MCP."); }
    if (msg?.id !== id || msg.error || !msg.result) throw new Error("Сервер MCP отклонил "+method+".");
    return msg.result;
  }
  const init = await send("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"radar-vois-pilot",version:"0.1.0"}},1);
  version = init.protocolVersion;
  if (!["2025-11-25","2025-06-18","2025-03-26"].includes(version))
    throw new Error("Неподдерживаемая версия MCP.");
  await send("notifications/initialized",{},undefined);
  return normalize(await send("tools/call",{name:"search_messages",arguments:arguments_},2));
}
