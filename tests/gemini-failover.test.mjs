import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { readFile } from "node:fs/promises";

const PRIMARY="gemini-3.5-flash-lite";
const BACKUP="gemini-3.1-flash-lite";
const SECRET="never-return-this-gemini-secret";

function makeDb(){
 let count=0;
 return {prepare(sql){return {bind(){return {async first(){if(sql.startsWith("INSERT INTO jarvis_api_rate_limits"))return {request_count:++count};return null;},async run(){return {meta:{changes:1}};}};}};}};
}
function request(path,body={}){
 return new Request("https://jarvis-test.example"+path,{method:"POST",headers:{"Content-Type":"application/json","Origin":"https://hrhemanth2006-oss.github.io","CF-Connecting-IP":"203.0.113.19"},body:JSON.stringify(body)});
}
function env(extra={}){return {GEMINI_API_KEY:SECRET,MEMORY_DB:makeDb(),MEMORY_CURSOR_SECRET:"test-rate-limit-secret-with-at-least-32-bytes",...extra};}
function success(text="answer"){return Response.json({candidates:[{content:{parts:[{text}]}}]});}
function failure(status,message="provider unavailable",headers={}){return Response.json({error:{message}}, {status,headers});}

test("primary model answers and response metadata identifies it exactly",async()=>{
 const old=globalThis.fetch;const urls=[];
 globalThis.fetch=async url=>{urls.push(String(url));return success("primary answer");};
 try{const r=await worker.fetch(request("/chat",{message:"hi"}),env());const d=await r.json();assert.equal(r.status,200);assert.equal(d.model,PRIMARY);assert.equal(d.fallback_used,false);assert.equal(d.fallback_reason,null);assert.deepEqual(urls.length,1);assert.match(urls[0],new RegExp(PRIMARY));}finally{globalThis.fetch=old;}
});

test("daily free-tier quota switches to backup and reports quota reason",async()=>{
 const old=globalThis.fetch;let n=0;
 globalThis.fetch=async()=>++n===1?failure(429,"Quota exceeded for generate_content_free_tier_requests per day"):success("backup answer");
 try{const r=await worker.fetch(request("/chat",{message:"hi"}),env());const d=await r.json();assert.equal(r.status,200);assert.equal(d.reply,"backup answer");assert.equal(d.model,BACKUP);assert.equal(d.fallback_used,true);assert.equal(d.fallback_reason,"quota");assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("ordinary HTTP 429 switches to backup with rate-limit reason",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(429):success("backup");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_reason,"rate_limit");}finally{globalThis.fetch=old;}
});

test("HTTP 500 switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(500):success("ok");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_used,true);assert.equal(d.fallback_reason,"server_error");}finally{globalThis.fetch=old;}
});

test("HTTP 502 switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(502):success("ok");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("HTTP 503 switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(503):success("ok");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_reason,"server_error");}finally{globalThis.fetch=old;}
});

test("HTTP 504 switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(504):success("ok");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("Cloudflare 524 switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(524):success("ok");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_reason,"server_error");}finally{globalThis.fetch=old;}
});

test("primary timeout switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{if(++n===1)throw new DOMException("timeout","AbortError");return success("backup");};
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_reason,"timeout");assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("primary network failure switches to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{if(++n===1)throw new TypeError("connection reset");return success("backup");};
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_reason,"network_error");}finally{globalThis.fetch=old;}
});

test("invalid API key does not trigger backup request",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return failure(401,"API key invalid");};
 try{const r=await worker.fetch(request("/chat",{message:"x"}),env());const d=await r.json();assert.equal(r.status,401);assert.equal(d.attempt_count,1);assert.equal(n,1);assert.equal(d.model,null);}finally{globalThis.fetch=old;}
});

test("malformed provider request response does not trigger backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return failure(400,"Invalid request payload");};
 try{const r=await worker.fetch(request("/chat",{message:"x"}),env());const d=await r.json();assert.equal(r.status,400);assert.equal(d.attempt_count,1);assert.equal(n,1);}finally{globalThis.fetch=old;}
});

test("permission denied 403 does not trigger backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return failure(403,"Permission denied");};
 try{const r=await worker.fetch(request("/chat",{message:"x"}),env());const d=await r.json();assert.equal(r.status,403);assert.equal(d.attempt_count,1);assert.equal(n,1);}finally{globalThis.fetch=old;}
});

test("quota evidence in 403 response does trigger backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(403,"RESOURCE_EXHAUSTED quota exceeded"):success("backup");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_reason,"quota");}finally{globalThis.fetch=old;}
});

test("both models failing returns no falsely selected model",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return failure(503,"temporary");};
 try{const r=await worker.fetch(request("/chat",{message:"x"}),env());const d=await r.json();assert.equal(r.status,503);assert.equal(d.model,null);assert.equal(d.fallback_used,false);assert.equal(d.attempt_count,2);assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("both models failing never leaks API key or raw provider response",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>failure(503,"raw diagnostic "+SECRET);
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(JSON.stringify(d).includes(SECRET),false);assert.equal(JSON.stringify(d).includes("raw diagnostic"),false);}finally{globalThis.fetch=old;}
});

test("Friend Mode primary success reports actual model and preserves history",async()=>{
 const old=globalThis.fetch;let payload;
 globalThis.fetch=async(_url,options)=>{payload=JSON.parse(options.body);return success("friend answer");};
 try{const d=await (await worker.fetch(request("/friend-chat",{message:"hello",history:[{role:"user",content:"old"}]}),env())).json();assert.equal(d.model,PRIMARY);assert.equal(d.mode,"friend");assert.equal(d.fallback_used,false);assert.equal(payload.contents[0].parts[0].text,"old");}finally{globalThis.fetch=old;}
});

test("Friend Mode switches to backup after primary quota failure",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(429,"daily quota exceeded"):success("friend backup");
 try{const d=await (await worker.fetch(request("/friend-chat",{message:"hello"}),env({GROQ_API_KEY:"groq-test"}))).json();assert.equal(d.reply,"friend backup");assert.equal(d.model,BACKUP);assert.equal(d.fallback_used,true);assert.equal(d.fallback_reason,"quota");assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("removed collaboration endpoint returns 404 and never calls Groq",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return success();};
 try{const r=await worker.fetch(request("/collaborate",{message:"do it"}),env({GROQ_API_KEY:"groq-test"}));assert.equal(r.status,404);assert.equal(n,0);}finally{globalThis.fetch=old;}
});

test("backup model metadata diagnostic does not claim GenerateContent verification",async()=>{
 const old=globalThis.fetch;let calledUrl="";
 globalThis.fetch=async(url,options)=>{calledUrl=String(url);assert.equal(options.method,"GET");return Response.json({name:"models/"+BACKUP,displayName:"Gemini Flash Lite",supportedGenerationMethods:["generateContent","countTokens"]});};
 try{const r=await worker.fetch(request("/diagnostics/gemini-backup-model",{}),env());const d=await r.json();assert.equal(r.status,200);assert.equal(d.accessible,true);assert.equal(d.model,BACKUP);assert.equal(d.generate_content_verified,false);assert.match(calledUrl,new RegExp(BACKUP));}finally{globalThis.fetch=old;}
});

test("backup model metadata diagnostic sanitizes inaccessible model response",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>failure(404,"private key detail");
 try{const r=await worker.fetch(request("/diagnostics/gemini-backup-model",{}),env());const d=await r.json();assert.equal(r.status,502);assert.equal(d.accessible,false);assert.equal(d.upstream_http_status,404);assert.equal(JSON.stringify(d).includes("private key detail"),false);}finally{globalThis.fetch=old;}
});

test("backup model metadata diagnostic reports missing key without provider call",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return success();};
 try{const r=await worker.fetch(request("/diagnostics/gemini-backup-model",{}),env({GEMINI_API_KEY:""}));assert.equal(r.status,503);assert.equal(n,0);}finally{globalThis.fetch=old;}
});

test("Gemini response history identifies both models without exposing credential headers",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?failure(503,"temporary"):success("backup");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.deepEqual(d.attempt_history.map(x=>x.model),[PRIMARY,BACKUP]);assert.equal(JSON.stringify(d).includes(SECRET),false);assert.equal(d.model,BACKUP);}finally{globalThis.fetch=old;}
});

test("JARVIS UI displays model identity from response metadata and distinguishes Live Voice",async()=>{
 const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
 assert.match(html,/id="modelIndicator"/);
 assert.match(html,/metadata\.model/);
 assert.match(html,/metadata\.fallback_used/);
 assert.match(html,/LIVE VOICE · models\/gemini-3\.8-live/);
 assert.ok(html.includes('DEFAULT_TEXT_MODEL="gemini-3.5-flash-lite"'));
 assert.doesNotMatch(html,/Model unknown/);
});

test("JARVIS UI no longer exposes collaboration controls or routes",async()=>{
 const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
 assert.equal(html.includes("collaborate_project"),false);
 assert.equal(html.includes("collaborationStages"),false);
 assert.equal(html.includes('API_URL+"collaborate"'),false);
 assert.equal(html.includes("DUAL AI"),false);
});

test("JARVIS inline browser script parses after the UI changes",async()=>{
 const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
 const match=html.match(/<script>([\s\S]*?)<\/script>/);
 assert.ok(match,"one inline application script should exist");
 assert.doesNotThrow(()=>new Function(match[1]));
});

test("primary HTTP 200 with missing candidates falls back to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?Response.json({}):success("backup after empty");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,BACKUP);assert.equal(d.fallback_used,true);assert.equal(d.fallback_reason,"empty_response");assert.deepEqual(d.attempt_history.map(x=>x.outcome),["empty_response","success"]);assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("primary HTTP 200 with empty text parts falls back to backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>++n===1?Response.json({candidates:[{content:{parts:[{text:"   "}]},finishReason:"STOP"}]}):success("backup text");
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.reply,"backup text");assert.equal(d.fallback_reason,"empty_response");assert.equal(n,2);}finally{globalThis.fetch=old;}
});

test("primary prompt-level safety block never falls back",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return Response.json({promptFeedback:{blockReason:"SAFETY"}});};
 try{const r=await worker.fetch(request("/chat",{message:"x"}),env());const d=await r.json();assert.equal(r.status,502);assert.equal(d.model,null);assert.equal(d.attempt_count,1);assert.equal(d.attempt_history[0].outcome,"blocked_response");assert.equal(n,1);}finally{globalThis.fetch=old;}
});

test("primary candidate SAFETY finish reason never falls back",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return Response.json({candidates:[{finishReason:"SAFETY",content:{parts:[]}}]});};
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.model,null);assert.equal(d.attempt_count,1);assert.equal(d.attempt_history[0].failure,"non_retryable");assert.equal(n,1);}finally{globalThis.fetch=old;}
});

test("primary RECITATION finish reason never falls back",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return Response.json({candidates:[{finishReason:"RECITATION",content:{parts:[]}}]});};
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.attempt_count,1);assert.equal(d.attempt_history[0].outcome,"blocked_response");assert.equal(n,1);}finally{globalThis.fetch=old;}
});

test("primary MAX_TOKENS response does not retry with backup",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return Response.json({candidates:[{finishReason:"MAX_TOKENS",content:{parts:[]}}]});};
 try{const d=await (await worker.fetch(request("/chat",{message:"x"}),env())).json();assert.equal(d.attempt_count,1);assert.equal(d.attempt_history[0].outcome,"max_tokens");assert.equal(n,1);}finally{globalThis.fetch=old;}
});

test("backup HTTP 200 empty response fails without falsely reporting a model",async()=>{
 const old=globalThis.fetch;let n=0;globalThis.fetch=async()=>{n++;return n===1?failure(503,"temporary"):Response.json({candidates:[{content:{parts:[]}}]});};
 try{const r=await worker.fetch(request("/chat",{message:"x"}),env());const d=await r.json();assert.equal(r.status,502);assert.equal(d.model,null);assert.equal(d.attempt_count,2);assert.equal(d.attempt_history[1].outcome,"empty_response");assert.equal(n,2);}finally{globalThis.fetch=old;}
});
