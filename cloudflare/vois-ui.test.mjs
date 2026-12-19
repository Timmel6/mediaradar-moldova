import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

function setup() {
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
      return Response.json(path==="/" ? {periods:true} : path==="/brand-search" ? {items:[post],skipped:0} : [post]);}});
  vm.runInContext(script,ctx);
  get("q").value="депутаты 101 61";
  return {get,storage,calls};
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
