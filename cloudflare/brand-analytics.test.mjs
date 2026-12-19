import {test} from "node:test";
import assert from "node:assert/strict";
import {argumentsFor, normalize, searchVois} from "./brand-analytics.mjs";

const time = "2026-12-16T18:40:02+03:00";
function post(owner, id) { return {url:"http://www.facebook.com/"+owner+"/posts/"+id,text:"Тестовый текст",time}; }
const payload = {total:5,messages:[
  post("111","123"),{...post("111","123"),url:"https://m.facebook.com/111/posts/123/?fbclid=1"},
  post("222","123"), {...post("333","124"),time:""}, {...post("444","125"),url:"https://facebook.com.invalid/444/posts/125/"}
]};
test("scope: only Vois, group posts, no geography, 24-hour default",()=>{
  assert.deepEqual(argumentsFor(" депутаты 101 61 "),{
    theme_id:14039292,period:"last24h",query:"депутаты 101 61",
    filter:{fsource:{"4":"on","18011":"on"},ftype:{post:"on"},fot:{"2":"on"}},
    limit:30,sorting_field:"time_create",sorting_order:"DESC"
  });
  assert.throws(()=>argumentsFor("", "last24h")); assert.throws(()=>argumentsFor("газ","bad")); assert.throws(()=>argumentsFor("газ","last7d",151));
});
test("duplicate URLs collapse; identical copy in two groups remains separate",()=>{
  const x = normalize({structuredContent:payload});
  assert.equal(x.received,5); assert.equal(x.skipped,2);
  assert.equal(x.results.length,2);
  assert.equal(x.results[0].publishedAt,"2026-12-16T15:40:02.000Z");
  assert.equal(x.results[0].url,"https://www.facebook.com/111/posts/123/");
});
test("empty response distinguished from unrecognized and failed schemas",()=>{
  assert.deepEqual(normalize({content:[{type:"text",text:'{"messages":[]}'}]}).results,[]);
  assert.throws(()=>normalize({isError:true})); assert.throws(()=>normalize({structuredContent:{count:5}}));
});
test("MCP handshake, then read-only search via SSE",async()=>{
  const events=[];
  const fetcher=async(_,req)=>{
    const msg=JSON.parse(req.body);
    events.push(msg.method);
    assert.equal(req.redirect,"error");
    if (msg.method==="initialize") return Response.json({jsonrpc:"2.0",id:1,result:{protocolVersion:"2025-06-18"}},{headers:{"Mcp-Session-Id":"test"}});
    assert.equal(req.headers["Mcp-Session-Id"],"test");
    if (msg.method==="notifications/initialized") return new Response(null,{status:202});
    assert.equal(msg.params.name,"search_messages"); assert.equal(msg.params.arguments.theme_id,14039292);
    const body=JSON.stringify({jsonrpc:"2.0",id:2,result:{structuredContent:payload}});
    return new Response("event: message\r\ndata: "+body+"\r\n\r\n",{headers:{"content-type":"text/event-stream"}});
  };
  const out=await searchVois({endpoint:"https://test.invalid/mcp?token=fixture",query:"депутаты 101 61",period:"last7d",fetcher});
  assert.deepEqual(events,["initialize","notifications/initialized","tools/call"]); assert.equal(out.results.length,2);
});
test("network exceptions do not leak the URL or credential",async()=>{
  await assert.rejects(searchVois({endpoint:"https://test.invalid/?token=secret",query:"газ",fetcher:async()=>{throw new Error("token=secret")}}),
    e=>!e.message.includes("secret"));
});

test("observed field names work; an unzoned time is not guessed",()=>{
  const results = normalize({structuredContent:{messages:[
    {text:"Запись", url:"https://www.facebook.com/42/posts/555/", time:"2026-12-19T23:29:00+03:00"},
    {text:"Запись без часового пояса", url:"https://www.facebook.com/42/posts/556/", time:"2026-12-19 23:29:00"}
  ]}});
  assert.equal(results.results[0].publishedAt,"2026-12-19T20:29:00.000Z");
  assert.equal(results.skipped,1);
});
