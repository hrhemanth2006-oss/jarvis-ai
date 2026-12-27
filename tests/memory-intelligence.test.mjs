import test from "node:test";
import assert from "node:assert/strict";
import {tokenizeMemoryText,classifyMemoryDomain,buildMemoryTimeline,buildKnowledgeLinks,findMemoryConflicts,buildProjectContinuity,buildMemoryVersionHistory,buildMemoryDashboard} from "../memory-intelligence.mjs";
const records=[
 {memory_id:"1",title:"JARVIS Android project",content:"Current task: test Gemini voice on Galaxy Android",category:"working",created_at:100,updated_at:120},
 {memory_id:"2",title:"JARVIS voice decision",content:"Decision: use Orus voice for Android project testing",category:"semantic",created_at:90,updated_at:110},
 {memory_id:"3",title:"Preferred language",content:"Kannada and English",category:"semantic",created_at:80,updated_at:80},
 {memory_id:"4",title:"Chat conversation · 2026",content:"YOU: test JARVIS Android voice",category:"episodic",record_type:"conversation",source:"chat",created_at:130,updated_at:130},
 {memory_id:"5",title:"Android project roadmap",content:"Project milestones and delivery",category:"semantic",created_at:70,updated_at:70}
];
test("tokenizer preserves Kannada and English tokens",()=>{const tokens=tokenizeMemoryText("JARVIS ಕೆಲಸ ಮುಂದುವರಿಸು");assert.ok(tokens.includes("jarvis"));assert.ok(tokens.includes("ಕೆಲಸ"));});
test("tokenizer removes common stop words",()=>assert.deepEqual(tokenizeMemoryText("the JARVIS project and the app"),["jarvis","project","app"]));
test("classifies conversation records separately",()=>assert.equal(classifyMemoryDomain(records[3]),"conversation"));
test("classifies active work as a task",()=>assert.equal(classifyMemoryDomain(records[0]),"task"));
test("classifies project records",()=>assert.equal(classifyMemoryDomain({title:"Android project",content:"release"}),"project"));
test("classifies decision records",()=>assert.equal(classifyMemoryDomain(records[1]),"decision"));
test("classifies preferences",()=>assert.equal(classifyMemoryDomain(records[2]),"preference"));
test("defaults unknown records to facts",()=>assert.equal(classifyMemoryDomain({title:"Capital city",content:"Bengaluru"}),"fact"));
test("timeline sorts newest records first",()=>assert.equal(buildMemoryTimeline(records)[0].id,"4"));
test("timeline applies the requested limit",()=>assert.equal(buildMemoryTimeline(records,2).length,2));
test("timeline reports inferred memory domains",()=>assert.equal(buildMemoryTimeline(records)[0].domain,"conversation"));
test("knowledge graph links records with at least two shared terms",()=>assert.ok(buildKnowledgeLinks(records).some(link=>link.fromId==="1"&&link.toId==="2")));
test("knowledge graph exposes shared terms for explainability",()=>assert.ok(buildKnowledgeLinks(records).some(link=>link.sharedTerms.length>=2)));
test("knowledge graph ignores unrelated records",()=>assert.equal(buildKnowledgeLinks([{memory_id:"a",title:"red apple",content:"fruit"},{memory_id:"b",title:"blue car",content:"vehicle"}]).length,0));
test("knowledge graph respects maximum link count",()=>assert.ok(buildKnowledgeLinks([...records,...records.map((r,i)=>({...r,memory_id:"x"+i}))],2).length<=2));
test("conflict detector flags same-title different-content versions",()=>assert.equal(findMemoryConflicts([{memory_id:"a",title:"Decision",content:"Use Orus"},{memory_id:"b",title:"Decision",content:"Use another voice"}])[0].versions,2));
test("conflict detector ignores exact duplicate content",()=>assert.equal(findMemoryConflicts([{title:"Decision",content:"Use Orus"},{title:"Decision",content:"Use Orus"}]).length,0));
test("conflict detector normalizes title punctuation and case",()=>assert.equal(findMemoryConflicts([{title:"JARVIS: Voice",content:"A"},{title:"jarvis voice",content:"B"}]).length,1));
test("project continuity returns active tasks and projects",()=>assert.equal(buildProjectContinuity(records).length,2));
test("project continuity sorts newest work first",()=>assert.equal(buildProjectContinuity(records)[0].id,"1"));
test("dashboard reports loaded-record count and domain counts",()=>{const d=buildMemoryDashboard(records);assert.equal(d.total,5);assert.equal(d.counts.conversation,1);assert.equal(d.counts.task,1);assert.equal(d.counts.project,1);});
test("dashboard returns timeline, graph, conflicts and current work",()=>{const d=buildMemoryDashboard(records);assert.ok(Array.isArray(d.timeline));assert.ok(Array.isArray(d.links));assert.ok(Array.isArray(d.conflicts));assert.ok(Array.isArray(d.currentWork));});

test("classifies Kannada project records",()=>assert.equal(classifyMemoryDomain({title:"ನನ್ನ ಯೋಜನೆ",content:"ಪ್ರಾಜೆಕ್ಟ್ ಮುಂದುವರಿಕೆ"}),"project"));
test("classifies Kannada decision records",()=>assert.equal(classifyMemoryDomain({title:"ಮುಂದಿನ ನಿರ್ಧಾರ",content:"ಆಯ್ಕೆ"}),"decision"));

test("knowledge graph bounds pairwise analysis to the 200 most recent records",()=>{
 const many=Array.from({length:201},(_,i)=>({memory_id:String(i),title:"x"+i,content:"y"+i,created_at:i,updated_at:i}));
 many[0]={memory_id:"old",title:"shared legacy project",content:"same old link",created_at:0,updated_at:0};
 many[200]={memory_id:"new",title:"shared legacy project",content:"same old link",created_at:999,updated_at:999};
 assert.equal(buildKnowledgeLinks(many).length,0);
});

test("version history groups revisions without losing earlier versions",()=>{
 const history=buildMemoryVersionHistory([
  {memory_id:"v1",version_group_id:"root",version_number:1,title:"Decision v1",created_at:10},
  {memory_id:"v2",version_group_id:"root",version_number:2,previous_memory_id:"v1",title:"Decision v2",created_at:20},
  {memory_id:"other",title:"Independent note",created_at:30}
 ]);
 assert.equal(history.length,1);assert.equal(history[0].count,2);assert.equal(history[0].latestVersion,2);
 assert.deepEqual(history[0].versions.map(item=>item.id),["v1","v2"]);
});
test("version history treats unversioned memories as independent records",()=>{
 assert.equal(buildMemoryVersionHistory([{memory_id:"a",title:"A"},{memory_id:"b",title:"B"}]).length,0);
});
test("version history sorts groups by latest revision timestamp",()=>{
 const history=buildMemoryVersionHistory([
  {memory_id:"a1",version_group_id:"a",version_number:1,created_at:1},
  {memory_id:"a2",version_group_id:"a",version_number:2,created_at:2},
  {memory_id:"b1",version_group_id:"b",version_number:1,created_at:5},
  {memory_id:"b2",version_group_id:"b",version_number:2,created_at:9}
 ]);
 assert.equal(history[0].groupId,"b");
});

const simulatedDeviceVersions=[
 {memory_id:"base-v1",version_group_id:"shared-memory",version_number:1,title:"JARVIS voice preference",content:"Use Orus voice",device_id:"device-A",created_at:100,updated_at:100},
 {memory_id:"device-a-v2",version_group_id:"shared-memory",version_number:2,previous_memory_id:"base-v1",title:"JARVIS voice preference",content:"Use Orus voice with Kannada",device_id:"device-A",created_at:200,updated_at:200},
 {memory_id:"device-b-v2",version_group_id:"shared-memory",version_number:2,previous_memory_id:"base-v1",title:"JARVIS voice preference",content:"Use Orus voice with English",device_id:"device-B",created_at:210,updated_at:210}
];
test("simulated divergent edits from two devices are surfaced without including their common ancestor",()=>{
 const conflicts=findMemoryConflicts(simulatedDeviceVersions);
 assert.equal(conflicts.length,1);
 assert.equal(conflicts[0].versions,2);
 assert.deepEqual(new Set(conflicts[0].records),new Set(["device-a-v2","device-b-v2"]));
});
test("simulated concurrent branches preserve the common ancestor and both device revisions",()=>{
 const history=buildMemoryVersionHistory(simulatedDeviceVersions);
 assert.equal(history.length,1);
 assert.equal(history[0].count,3);
 assert.deepEqual(new Set(history[0].versions.map(version=>version.id)),new Set(["base-v1","device-a-v2","device-b-v2"]));
});
test("sequential revisions in one version group are not conflicts",()=>{
 const sequential=[
  {memory_id:"v1",version_group_id:"sequential",version_number:1,title:"Voice preference",content:"Use Orus",created_at:100},
  {memory_id:"v2",version_group_id:"sequential",version_number:2,previous_memory_id:"v1",title:"Voice preference",content:"Use Orus with Kannada",created_at:200},
  {memory_id:"v3",version_group_id:"sequential",version_number:3,previous_memory_id:"v2",title:"Voice preference",content:"Use Orus with Kannada and English",created_at:300}
 ];
 assert.equal(findMemoryConflicts(sequential).length,0);
});
test("concurrent identical child revisions with a common ancestor are not conflicts",()=>{
 const identical=[
  simulatedDeviceVersions[0],
  {...simulatedDeviceVersions[1],content:"Use Orus with Kannada"},
  {...simulatedDeviceVersions[2],content:"Use Orus with Kannada"}
 ];
 assert.equal(findMemoryConflicts(identical).length,0);
});
test("identical concurrent edits from two devices do not create a content conflict",()=>{
 const sameContent=[
  {...simulatedDeviceVersions[1],device_id:"device-A"},
  {...simulatedDeviceVersions[1],memory_id:"device-b-v2",device_id:"device-B"}
 ];
 assert.equal(findMemoryConflicts(sameContent).length,0);
});
test("separate version groups from different devices remain separate histories",()=>{
 const records=[
  {...simulatedDeviceVersions[0],version_group_id:"group-A"},
  {...simulatedDeviceVersions[1],version_group_id:"group-A"},
  {...simulatedDeviceVersions[0],memory_id:"other-base",version_group_id:"group-B",device_id:"device-B"},
  {...simulatedDeviceVersions[2],memory_id:"other-v2",version_group_id:"group-B",device_id:"device-B"}
 ];
 const history=buildMemoryVersionHistory(records);
 assert.equal(history.length,2);
 assert.deepEqual(new Set(history.map(group=>group.groupId)),new Set(["group-A","group-B"]));
});
test("simulated conflict detection never mutates source records or removes prior versions",()=>{
 const before=structuredClone(simulatedDeviceVersions);
 findMemoryConflicts(simulatedDeviceVersions);
 buildMemoryVersionHistory(simulatedDeviceVersions);
 assert.deepEqual(simulatedDeviceVersions,before);
});
