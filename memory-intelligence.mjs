const STOP_WORDS=new Set([
 "the","and","for","with","from","that","this","what","when","where","which","about","your","you","have","does","did","was","were","are","is","a","an","to","of","in","on","my","me",
 "ನನ್ನ","ನನಗೆ","ನೀನು","ನೀವು","ಮತ್ತು","ಇದು","ಅದು","ಏನು","ಯಾವ","ಹೇಗೆ","ಒಂದು","ಇದೆ","ಆಗಿದೆ","ಮಾಡು","ಮಾಡಿದ"
]);
export function tokenizeMemoryText(value){
 return (String(value||"").normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{M}\p{N}]{2,}/gu)||[])
  .filter(token=>!STOP_WORDS.has(token));
}
export function classifyMemoryDomain(record={}){
 if(String(record.record_type||"")==="conversation"||String(record.source||"")==="voice"||String(record.source||"")==="chat")return "conversation";
 const text=(String(record.title||"")+" "+String(record.content||"")).normalize("NFKC").toLocaleLowerCase();
 if(record.category==="working"||/\b(task|todo|pending|next step)\b/u.test(text)||["ಬಾಕಿ","ಮುಂದಿನ ಹಂತ","ಕೆಲಸ"].some(term=>text.includes(term)))return "task";
 if(/\b(decision|decided)\b/u.test(text)||["ನಿರ್ಧಾರ","ತೀರ್ಮಾನ","ಆಯ್ಕೆ"].some(term=>text.includes(term)))return "decision";
 if(/\b(preference|prefer|preferred|i like)\b/u.test(text)||["ಇಷ್ಟ","ಆದ್ಯತೆ"].some(term=>text.includes(term)))return "preference";
 if(/\bproject\b/u.test(text)||text.includes("ಯೋಜನೆ")||text.includes("ಪ್ರಾಜೆಕ್ಟ್"))return "project";
 return "fact";
}
function timestampOf(record){
 const value=Number(record.updated_at||record.created_at)||Date.parse(record.saved_at||record.started_at||"")/1000;
 return Number.isFinite(value)&&value>0?value:0;
}
export function buildMemoryTimeline(records=[],limit=12){
 return records.map(record=>({
  id:String(record.memory_id||""),title:String(record.title||"Untitled memory"),
  domain:classifyMemoryDomain(record),category:String(record.category||"semantic"),
  timestamp:timestampOf(record)
 })).sort((a,b)=>b.timestamp-a.timestamp||a.title.localeCompare(b.title)).slice(0,Math.max(0,limit));
}
export function buildKnowledgeLinks(records=[],limit=12){
 const recent=records.slice().sort((a,b)=>timestampOf(b)-timestampOf(a)).slice(0,200);
 const prepared=recent.map(record=>({record,tokens:new Set(tokenizeMemoryText(String(record.title||"")+" "+String(record.content||"")))}));
 const links=[];
 for(let i=0;i<prepared.length;i++){
  for(let j=i+1;j<prepared.length;j++){
   const a=prepared[i],b=prepared[j],shared=[];
   for(const token of a.tokens)if(b.tokens.has(token))shared.push(token);
   if(shared.length<2)continue;
   const union=new Set([...a.tokens,...b.tokens]).size,score=union?shared.length/union:0;
   links.push({
    fromId:String(a.record.memory_id||""),toId:String(b.record.memory_id||""),
    fromTitle:String(a.record.title||"Untitled memory"),toTitle:String(b.record.title||"Untitled memory"),
    sharedTerms:shared.slice(0,5),score
   });
  }
 }
 return links.sort((a,b)=>b.score-a.score||b.sharedTerms.length-a.sharedTerms.length).slice(0,Math.max(0,limit));
}
export function findMemoryConflicts(records=[]){
 const normalize=value=>String(value||"").normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu," ").trim();
 const branchGroups=new Map(),legacyGroups=new Map();
 for(const record of records){
  const content=normalize(record.content),title=normalize(record.title);
  if(!content||!title)continue;
  const groupId=String(record.version_group_id||"").trim();
  const parentId=String(record.previous_memory_id||"").trim();
  if(groupId&&parentId){
   const key=groupId+"::"+parentId;
   if(!branchGroups.has(key))branchGroups.set(key,[]);
   branchGroups.get(key).push(record);
   continue;
  }
  // Records without version ancestry retain the conservative legacy title check.
  if(groupId)continue;
  if(!legacyGroups.has(title))legacyGroups.set(title,new Map());
  const versions=legacyGroups.get(title);
  if(!versions.has(content))versions.set(content,[]);
  versions.get(content).push(record);
 }
 const conflicts=[];
 for(const siblings of branchGroups.values()){
  const distinct=new Map();
  for(const record of siblings){
   const content=normalize(record.content);
   if(!distinct.has(content))distinct.set(content,[]);
   distinct.get(content).push(record);
  }
  if(distinct.size>1){
   conflicts.push({
    title:String(siblings[0].title||"Untitled memory"),
    versions:distinct.size,
    records:[...distinct.values()].flat().map(record=>String(record.memory_id||""))
   });
  }
 }
 for(const [title,versions] of legacyGroups){
  if(versions.size>1)conflicts.push({
   title,versions:versions.size,
   records:[...versions.values()].flat().map(record=>String(record.memory_id||""))
  });
 }
 return conflicts;
}
export function buildProjectContinuity(records=[],limit=5){
 return records.filter(record=>{
  const domain=classifyMemoryDomain(record);
  return domain==="project"||domain==="task";
 }).sort((a,b)=>timestampOf(b)-timestampOf(a)).slice(0,Math.max(0,limit)).map(record=>({
  id:String(record.memory_id||""),title:String(record.title||"Untitled memory"),
  content:String(record.content||""),category:String(record.category||"semantic"),
  updated_at:timestampOf(record)
 }));
}
export function buildMemoryVersionHistory(records=[]){
 const groups=new Map();
 for(const record of records){
  const groupId=String(record.version_group_id||record.memory_id||"");
  if(!groupId)continue;
  if(!groups.has(groupId))groups.set(groupId,[]);
  groups.get(groupId).push({id:String(record.memory_id||""),version:Number.isInteger(Number(record.version_number))&&Number(record.version_number)>0?Number(record.version_number):1,title:String(record.title||"Untitled memory"),timestamp:timestampOf(record),previousId:String(record.previous_memory_id||"")});
 }
 return [...groups.entries()].map(([groupId,versions])=>({groupId,versions:versions.sort((a,b)=>a.version-b.version||a.timestamp-b.timestamp),latestVersion:Math.max(...versions.map(item=>item.version)),count:versions.length}))
  .filter(group=>group.count>1).sort((a,b)=>b.versions[b.versions.length-1].timestamp-a.versions[a.versions.length-1].timestamp);
}
export function buildMemoryDashboard(records=[]){
 const counts={project:0,task:0,decision:0,preference:0,fact:0,conversation:0};
 for(const record of records)counts[classifyMemoryDomain(record)]++;
 return {
  total:records.length,counts,
  timeline:buildMemoryTimeline(records,12),
  links:buildKnowledgeLinks(records,12),
  conflicts:findMemoryConflicts(records).slice(0,8),
  versionHistory:buildMemoryVersionHistory(records).slice(0,12),
  currentWork:buildProjectContinuity(records,5)
 };
}
const api=Object.freeze({tokenizeMemoryText,classifyMemoryDomain,buildMemoryTimeline,buildKnowledgeLinks,findMemoryConflicts,buildProjectContinuity,buildMemoryVersionHistory,buildMemoryDashboard});
if(typeof window!=="undefined")window.jarvisMemoryIntelligence=api;
