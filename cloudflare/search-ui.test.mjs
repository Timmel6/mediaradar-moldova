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
  get("period").value="1"; get("searchMode").value="keywords";
  const post={url:"https://www.facebook.com/42/posts/555/",publishedAt:new Date(Date.now()-10000).toISOString(),
    title:"депутаты 101 61",text:"депутаты 101 61"};
  const script=readFileSync(new URL("../index.html",import.meta.url),"utf8").split("<script>")[1].split("</script>")[0];
  const ctx=vm.createContext({document:{getElementById:get,createElement:el,createTextNode:text=>({textContent:text})},
    URL,URLSearchParams,AbortSignal,TextEncoder,Blob,
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    fetch:async(url,params)=>{calls.push({url:new URL(url),params});const path=new URL(url).pathname;
      if(options.fail?.includes(path))return new Response(null,{status:502});
      return Response.json(path==="/" ? {periods:true} : options.web??[post]);}});
  vm.runInContext(script,ctx);
  get("q").value="депутаты 101 61";
  return {get,storage,calls, visible:()=>vm.runInContext('visiblePosts()',ctx), excel:()=>vm.runInContext('xlsxFor(visiblePosts())',ctx)};
}

test("Facebook web search uses only GET search endpoint and exports relevant direct posts",async()=>{
  const {get,calls,visible,excel}=setup();
  await get("run").onclick();
  const search=calls.filter(c=>c.url.pathname==="/search");
  assert.equal(search.length,1);
  assert.equal(search[0].url.searchParams.get("source"),"facebook");
  assert.equal(search[0].url.searchParams.get("q"),"депутаты 101 61");
  assert.ok(calls.every(c=>["/","/search"].includes(c.url.pathname)));
  assert.ok(calls.every(c=>!c.params?.headers?.Authorization));
  assert.equal(visible().length,1);
  assert.equal(get("export").disabled,false);
  assert.match(Buffer.from(await excel().arrayBuffer()).toString("utf8"),/posts\/555/);
});
test("web-only keywords search handles more than six queries",async()=>{
  const {get,calls}=setup();
  get("q").value=Array.from({length:9},(_,i)=>"депутаты 101 61 "+i).join("\n");
  await get("run").onclick();
  assert.equal(calls.filter(c=>c.url.pathname==="/search").length,9);
});
test("web service error handled without crash",async()=>{
  const {get,visible}=setup({fail:["/search"]});
  await get("run").onclick();
  assert.equal(visible().length,0);
  assert.equal(get("run").disabled,false);
  assert.match(get("status").textContent,/HTTP 502/);
});
