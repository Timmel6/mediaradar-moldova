import {test} from "node:test";
import assert from "node:assert/strict";
import {voisRoute} from "./vois-route.mjs";

const origin="https://timmel6.github.io", code="A".repeat(43), endpoint="https://brand.invalid/opaque";
const env={RADAR_VOIS_TEAM_CODE:code,BRAND_ANALYTICS_MCP_URL:endpoint};
const now=Date.parse("2026-12-19T23:39:00Z");
const body={query:"депутаты 101 61",from:now-86400000,to:now};
const request=(opts={})=>new Request("https://worker.invalid/brand-search",{
  method:opts.method??"POST",
  headers:{Origin:opts.origin??origin,Authorization:"Bearer "+(opts.code??code),"Content-Type":"application/json"},
  ...((opts.method??"POST")==="POST"?{body:JSON.stringify(opts.data??body)}:{})
});
const noCall=()=>assert.fail("unauthorized or invalid call reached provider");

test("blocks untrusted origin, missing configuration, weak or wrong team code",async()=>{
  for(const [req,settings,status] of [
    [request({origin:"https://another.invalid"}),env,403],
    [request(),{},503],
    [request(),{...env,RADAR_VOIS_TEAM_CODE:"weak"},503],
    [request({code:"B".repeat(43)}),env,401],
    [request({method:"GET"}),env,405],
    [request({data:{...body,from:now-32*86400000}}),env,400],
  ]) assert.equal((await voisRoute(req,settings,noCall,now)).status,status);
});

test("CORS preflight accepts Authorization; no third-party call",async()=>{
  const r=await voisRoute(request({method:"OPTIONS"}),{},noCall,now);
  assert.equal(r.status,204); assert.match(r.headers.get("access-control-allow-headers"),/Authorization/);
});

test("one authenticated request: precise time window, no caching or credential leakage",async()=>{
  const r=await voisRoute(request(),env,async args=>{
    assert.equal(args.endpoint,endpoint); assert.equal(args.query,body.query);
    assert.deepEqual(args.period,{from:"2026-12-18 23:39:00",to:"2026-12-19 23:39:00",timezone:"Etc/UTC"});
    return {results:[{publishedAt:new Date(now-1).toISOString(),url:"https://www.facebook.com/42/posts/555/"},
      {publishedAt:new Date(now-2*86400000).toISOString()}],total:2,received:2,skipped:0};
  },now);
  assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");
  const out=await r.json(); assert.equal(out.items.length,1); assert.ok(!JSON.stringify(out).includes(endpoint));
});

test("upstream errors never returned to client",async()=>{
  const r=await voisRoute(request(),env,async()=>{throw new Error(endpoint)},now);
  assert.equal(r.status,502); assert.ok(!(await r.text()).includes(endpoint));
});
