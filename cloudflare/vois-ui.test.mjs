import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

function setup(options={}) {
  const elements=new Map(),storage=new Map(),calls=[];
  function el(tag) {
    return {tag,value:"",textContent:"",children:[],options:[],handlers:{},checked:false,
      append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},
      addEventListener(name,fn){this.handlers[name]=fn},
      querySelectorAll(sel){return this.children.flatMap(n=>n.children||[]).filter(n=>n.tag==="input"&&n.checked)}
    };
  }
  const get=id=>{if(!elements.has(id))elements.set(id,el("slot"));return elements.get(id)};
  get("tg").value="https://mediaradar-api.timofeymelentev1004.workers.dev/search";
  get("period").value="1"; get("searchMode").value="keywords";get("facebookProvider").value="tavily";
  const post={url:"https://www.facebook.com/42/posts/555/",publishedAt:new Date(Date.now()-10000).toISOString(),
    title:"депутаты 101 61",text:"депутаты 101 61"};
  const script=readFileSync(new URL("../index.html",import.meta.url),"utf8").split("<script>")[1].split("</script>")[0];
  const ctx=vm.createContext({document:{getElementById:get,createElement:el,createTextNode:text=>({textContent:text})},
    URL,URLSearchParams,AbortSignal,TextEncoder,Blob,
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    fetch:async(url,params)=>{calls.push({url:new URL(url),params});const path=new URL(url).pathname;
      if(options.fail?.includes(path))return new Response(null,{status:502});
      return Response.json(path==="/" ? {periods:true} : path==="/brand-search" ? {items:options.brand??[post],skipped:0} : options.web??[post]);}});
  vm.runInContext(script,ctx);
  get("q").value="депутаты 101 61";
  return {get,storage,calls, visible:()=>vm.runInContext('visiblePosts()',ctx), excel:()=>vm.runInContext('xlsxFor(visiblePosts())',ctx)};
}
test("Vois UI contacts fixed server, requires team code, enables Excel, does not persist Vois posts or code",async()=>{
  const {get,storage,calls}=setup();
  get("facebookProvider").value="vois";get("facebookProvider").handlers.change();
  assert.equal(get("voisAccess").hidden,false);
  await get("run").onclick(); assert.ok(calls.every(c=>c.url.pathname!=="/brand-search"));
  get("voisCode").value="A".repeat(43);await get("run").onclick();
  const c=calls.find(c=>c.url.pathname==="/brand-search");
  assert.equal(c.params.headers.Authorization,"Bearer "+"A".repeat(43));
  assert.equal(JSON.parse(c.params.body).query,"депутаты 101 61");
  assert.match(get("status").textContent,/Дополнительный поиск: 1 постов/);
  assert.equal(get("export").disabled,false);
  assert.ok([...storage.values()].every(s=>!s.includes("/posts/555")&&!s.includes("A".repeat(43))));
});
test("Tavily stays default and does not receive team code",async()=>{
  const {get,calls}=setup();
  get("voisCode").value="A".repeat(43);await get("run").onclick();
  const c=calls.find(c=>c.url.pathname==="/search");
  assert.equal(c.url.searchParams.get("source"),"facebook");
  assert.ok(!c.params.headers?.Authorization);
  assert.ok(calls.every(c=>c.url.pathname!=="/brand-search"));
});

const recent=new Date(Date.now()-60000).toISOString();
const old=new Date(Date.now()-90000000).toISOString();
const thesis="Из 892 примэрий останется всего 275, т.е. сокращение почти на 70%. Сотни сёл лишатся собственных мэров и местных советов. Примэрия — организация граждан, защищающая их интересы.";
const body="В Молдове обсуждают сокращение примэрий с 892 до 275.";
const fb=(id,other={})=>({url:"https://www.facebook.com/groups/123/posts/"+id+"/",title:body,text:body,publishedAt:recent,...other});
function selectBoth(get){
  get("facebookProvider").value="both";
  get("facebookProvider").handlers.change();
  get("searchMode").value="theses";
  get("voisCode").value="Z".repeat(43);
  get("q").value=thesis;
}
test("Both sources use the same bilingual queries and window; dedupe by post; only confirmed posts in Excel",async()=>{
  const {get,storage,calls,visible,excel}=setup({
    brand:[fb(11),fb(12,{url:"https://www.facebook.com/groups/456/posts/12/"}),fb(14,{publishedAt:old}),fb(15,{title:"В парламенте сократят депутатов со 101 до 61",text:"Депутаты 101 61"})],
    web:[fb(11,{url:"https://m.facebook.com/permalink.php?story_fbid=11&id=123&ref=example",dateVerified:false}),fb(13,{publishedAt:"",dateVerified:false}),fb(16,{dateVerified:true}),fb(17,{dateVerified:true,publishedAt:old})]
  });
  selectBoth(get);
  assert.equal(get("voisAccess").hidden,false);
  assert.equal(get("bothNote").hidden,false);
  await get("run").onclick();
  const b=calls.filter(c=>c.url.pathname==="/brand-search").map(c=>JSON.parse(c.params.body));
  const w=calls.filter(c=>c.url.pathname==="/search");
  assert.ok(b.length>=2&&b.length<=6);
  assert.ok(b.some(c=>c.query.includes("primării"))&&b.some(c=>c.query.includes("примэри")));
  assert.deepEqual(b.map(c=>c.query),w.map(c=>c.url.searchParams.get("q")));
  assert.ok(b.every(c=>c.to-c.from===86400000));
  assert.ok(w.every(c=>Date.parse(c.url.searchParams.get("since"))===b[0].from&&Date.parse(c.url.searchParams.get("until"))===b[0].to+1&&!c.params.headers?.Authorization));
  assert.deepEqual(Array.from(visible(),r=>r.url.split("/").at(-1)).sort(),["11","12","16"]);
  assert.equal(visible().find(r=>r.url.endsWith("/11")).via,"vois");
  assert.equal(get("undatedResults").children.length,1);
  assert.equal(get("undatedPanel").hidden,false);
  assert.match(get("status").textContent,/3 в выбранном периоде, 1 без подтверждённого/);
  const xlsx=Buffer.from(await excel().arrayBuffer()).toString("utf8");
  assert.ok(xlsx.includes("/posts/11")&&xlsx.includes("/posts/12")&&xlsx.includes("/posts/16")&&!xlsx.includes("/posts/13"));
  assert.ok([...storage.values()].every(s=>!s.includes("/posts/11")&&!s.includes("/posts/12")&&!s.includes("Z".repeat(43))));
  get("clear").onclick();assert.equal(get("undatedPanel").hidden,true);
});
test("A provider failure doesn't hide the other provider's output",async()=>{
  for(const path of ["/brand-search","/search"]){
    const {get,visible}=setup({brand:[fb(21)],web:[fb(22,{dateVerified:false,publishedAt:""})],fail:[path]});
    selectBoth(get);
    await get("run").onclick();
    if(path==="/brand-search"){
      assert.equal(visible().length,0);
      assert.equal(get("undatedResults").children.length,1);
      assert.equal(get("export").disabled,true);
      assert.match(get("status").textContent,/Дополнительный поиск: ошибка поиска/);
    }else{
      assert.equal(visible().length,1);
      assert.match(get("status").textContent,/Tavily: HTTP 502/);
    }
  }
});
test("Both mode caps requests by provider and discloses the cap",async()=>{
  const {get,calls}=setup();
  selectBoth(get);
  get("searchMode").value="keywords";
  get("q").value=Array.from({length:9},(_,i)=>"примэрии "+(270+i)).join("\n");
  await get("run").onclick();
  assert.equal(calls.filter(c=>c.url.pathname==="/search").length,6);
  assert.equal(calls.filter(c=>c.url.pathname==="/brand-search").length,6);
  assert.match(get("status").textContent,/6 из 9 запросов/);
});
