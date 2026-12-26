const SECRET_ASSIGNMENT = /\b(password|passcode|pin|recovery\s*code|api[_ -]?key|secret\s*key|access\s*token|otp|cvv)\b\s*(?:is|:|=)\s*([^\s,;]+)/gi;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi;
const EMAIL_ADDRESS = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PAYMENT_CARD = /\b(?:\d[ -]*?){13,19}\b/g;
const PRIVATE_KEY_BLOCK = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g;
const COMMON_API_KEYS = /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/g;
export function mergeTranscriptChunk(existing,incoming){
 const current=String(existing||"").trim(),next=String(incoming||"").trim();
 if(!current)return next;
 if(!next||current===next||current.endsWith(next))return current;
 if(next.startsWith(current))return next;
 if(current.startsWith(next)||next.endsWith(current))return current;
 const left=current.split(/\s+/),right=next.split(/\s+/);
 const normalize=token=>token.toLocaleLowerCase().replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu,"");
 for(let overlap=Math.min(left.length,right.length);overlap>0;overlap--){
  const leftTail=left.slice(-overlap).map(normalize).join(" ");
  const rightHead=right.slice(0,overlap).map(normalize).join(" ");
  if(leftTail&&leftTail===rightHead)return left.concat(right.slice(overlap)).join(" ");
 }
 return current+" "+next;
}
export function redactSensitiveConversationText(value){
 return String(value||"")
  .replace(PRIVATE_KEY_BLOCK,"[PRIVATE KEY REDACTED]")
  .replace(BEARER_TOKEN,"Bearer [REDACTED]")
  .replace(COMMON_API_KEYS,"[API KEY REDACTED]")
  .replace(SECRET_ASSIGNMENT,"$1: [REDACTED]")
  .replace(EMAIL_ADDRESS,"[EMAIL REDACTED]")
  .replace(PAYMENT_CARD,"[PAYMENT NUMBER REDACTED]");
}
export function createConversationRecord(input={}){
 const source=String(input.source||"").toLowerCase();
 if(source!=="voice"&&source!=="chat")throw new TypeError("Conversation source must be voice or chat.");
 const turnId=String(input.turnId||"").trim();
 if(!turnId||turnId.length>128)throw new TypeError("Conversation turn ID is required and must be at most 128 characters.");
 const parsed=input.startedAt?new Date(input.startedAt):new Date();
 const startedAt=Number.isNaN(parsed.getTime())?new Date().toISOString():parsed.toISOString();
 const userText=redactSensitiveConversationText(input.userText).trim();
 const assistantText=redactSensitiveConversationText(input.assistantText).trim();
 const content=[userText?"YOU: "+userText:"",assistantText?"JARVIS: "+assistantText:""].filter(Boolean).join("\n");
 return {
  title:(source==="voice"?"Voice conversation · ":"Chat conversation · ")+startedAt,
  content,category:"episodic",record_type:"conversation",source,turn_id:turnId,
  started_at:startedAt,saved_at:new Date().toISOString(),transcript_only:true
 };
}
const api=Object.freeze({mergeTranscriptChunk,redactSensitiveConversationText,createConversationRecord});
if(typeof window!=="undefined")window.jarvisConversationMemory=api;
