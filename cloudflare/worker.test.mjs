import {test} from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
test("root and unsupported route", async()=> {
 const root=await worker.fetch(new Request("https://worker.invalid/"),{TAVILY_API_KEY:"fixture"});
 assert.equal(root.status,200); assert.equal((await root.json()).tavilyConfigured,true);
 const disabled=await worker.fetch(new Request("https://worker.invalid/nonexistent",{method:"POST"}),{});
 assert.equal(disabled.status,405);
});
