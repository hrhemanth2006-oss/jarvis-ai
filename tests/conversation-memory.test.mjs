import test from "node:test";
import assert from "node:assert/strict";
import {mergeTranscriptChunk,redactSensitiveConversationText,createConversationRecord} from "../conversation-memory.mjs";
test("merge uses an incoming chunk when current transcript is empty",()=>assert.equal(mergeTranscriptChunk("","ನಮಸ್ಕಾರ"),"ನಮಸ್ಕಾರ"));
test("merge ignores an empty incoming chunk",()=>assert.equal(mergeTranscriptChunk("hello",""),"hello"));
test("merge does not duplicate identical transcription events",()=>assert.equal(mergeTranscriptChunk("hello there","hello there"),"hello there"));
test("merge replaces a partial transcript with cumulative final form",()=>assert.equal(mergeTranscriptChunk("hello","hello there"),"hello there"));
test("merge ignores a shorter cumulative duplicate",()=>assert.equal(mergeTranscriptChunk("hello there","hello"),"hello there"));
test("merge appends a genuinely new chunk",()=>assert.equal(mergeTranscriptChunk("hello","how are you"),"hello how are you"));
test("merge ignores a repeated suffix chunk",()=>assert.equal(mergeTranscriptChunk("hello how are you","how are you"),"hello how are you"));
test("merge trims surrounding whitespace",()=>assert.equal(mergeTranscriptChunk("  hello  ","  world  "),"hello world"));
test("redacts password values assigned with a colon",()=>assert.equal(redactSensitiveConversationText("password: hunter2"),"password: [REDACTED]"));
test("redacts PIN values assigned with equals",()=>assert.equal(redactSensitiveConversationText("PIN=123456"),"PIN: [REDACTED]"));
test("redacts recovery code values",()=>assert.equal(redactSensitiveConversationText("recovery code is AbCd123456789"),"recovery code: [REDACTED]"));
test("redacts API key assignments",()=>assert.equal(redactSensitiveConversationText("api_key: abc123"),"api_key: [REDACTED]"));
test("redacts bearer access tokens",()=>assert.equal(redactSensitiveConversationText("Authorization Bearer abc.def.ghi"),"Authorization Bearer [REDACTED]"));
test("redacts email addresses",()=>assert.equal(redactSensitiveConversationText("Contact me at person@example.com"),"Contact me at [EMAIL REDACTED]"));
test("redacts long payment-number candidates",()=>assert.equal(redactSensitiveConversationText("Card 4111 1111 1111 1111"),"Card [PAYMENT NUMBER REDACTED]"));
test("redacts PEM private key blocks",()=>assert.equal(redactSensitiveConversationText("-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----"),"[PRIVATE KEY REDACTED]"));
test("redaction preserves Kannada conversation text",()=>assert.equal(redactSensitiveConversationText("ನಮಸ್ಕಾರ, ಹೇಗಿದ್ದೀಯ?"),"ನಮಸ್ಕಾರ, ಹೇಗಿದ್ದೀಯ?"));
test("redaction preserves ordinary English without secret patterns",()=>assert.equal(redactSensitiveConversationText("Please continue the JARVIS project"),"Please continue the JARVIS project"));
test("creates voice transcript records as episodic conversations",()=>{
 const record=createConversationRecord({source:"voice",turnId:"v-1",startedAt:"2026-12-26T10:00:00.000Z",userText:"Hi",assistantText:"Hello"});
 assert.equal(record.source,"voice");assert.equal(record.category,"episodic");assert.equal(record.record_type,"conversation");
});
test("creates chat transcript records as episodic conversations",()=>{
 const record=createConversationRecord({source:"chat",turnId:"c-1",userText:"Hi",assistantText:"Hello"});
 assert.equal(record.source,"chat");assert.match(record.title,/^Chat conversation · /);
});
test("stores user and JARVIS transcript with role labels",()=>{
 const record=createConversationRecord({source:"chat",turnId:"c-2",userText:"Question",assistantText:"Answer"});
 assert.equal(record.content,"YOU: Question\nJARVIS: Answer");
});
test("marks transcript-only records and never includes audio payload",()=>{
 const record=createConversationRecord({source:"voice",turnId:"v-2",userText:"spoken",assistantText:"reply"});
 assert.equal(record.transcript_only,true);assert.equal("audio" in record,false);assert.equal("audio_blob" in record,false);
});
test("supports saving only user text when assistant response is unavailable",()=>{
 const record=createConversationRecord({source:"chat",turnId:"c-3",userText:"Question"});
 assert.equal(record.content,"YOU: Question");
});
test("normalizes invalid timestamps to valid ISO",()=>{
 const record=createConversationRecord({source:"chat",turnId:"c-4",startedAt:"not-a-date",userText:"Hi"});
 assert.doesNotThrow(()=>new Date(record.started_at).toISOString());
});
test("rejects unknown conversation sources",()=>assert.throws(()=>createConversationRecord({source:"audio",turnId:"x"}),/source must be voice or chat/i));
test("rejects missing or oversized turn identifiers",()=>{
 assert.throws(()=>createConversationRecord({source:"chat",turnId:""}),/turn ID is required/i);
 assert.throws(()=>createConversationRecord({source:"chat",turnId:"x".repeat(129)}),/turn ID is required/i);
});

test("merge removes word overlap between adjacent partial transcription chunks",()=>assert.equal(mergeTranscriptChunk("hello there","there friend"),"hello there friend"));
