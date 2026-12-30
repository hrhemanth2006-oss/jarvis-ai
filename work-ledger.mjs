const TASK_REQUEST_PATTERNS = [
  /\b(?:please|can you|could you|i need you to|i want you to|do this|build|create|fix|update|check|review|test|prepare|make|implement)\b/i,
  /(?:ಮಾಡು|ಮಾಡಿ|ಮಾಡಬೇಕು|ಕೊಡು|ಕೊಡಿ|ಸಿದ್ಧಮಾಡು|ಪರಿಶೀಲಿಸು|ಅಪ್‌ಡೇಟ್ ಮಾಡು|ಸರಿಪಡಿಸು|ನಿರ್ಮಿಸು|ತಯಾರಿಸು)/
];
const COMPLETION_PATTERNS = [
  /\b(?:completed|done|finished|successfully|fixed|created|updated|merged|deployed|verified)\b/i,
  /(?:ಮುಗಿಸಿದೆ|ಮುಗಿದಿದೆ|ಪೂರ್ಣಗೊಂಡಿದೆ|ಮಾಡಿದ್ದೇನೆ|ಸರಿಪಡಿಸಲಾಗಿದೆ|ಪರಿಶೀಲಿಸಲಾಗಿದೆ|ಯಶಸ್ವಿಯಾಗಿ)/
];
const FAILURE_PATTERNS = [
  /\b(?:failed|failure|could not|cannot|unable to|blocked|error|timed out)\b/i,
  /(?:ವಿಫಲ|ಆಗಲಿಲ್ಲ|ಸಾಧ್ಯವಾಗಲಿಲ್ಲ|ತಡೆ|ದೋಷ|ಸಮಯ ಮೀರಿದೆ)/
];
const SECRET_PATTERNS = [
  /\b(?:password|passcode|pin|recovery\s*code|api[_ -]?key|secret\s*key|access\s*token|otp|cvv)\b\s*(?:is|:|=)\s*[^\s,;]+/gi,
  /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi,
  /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/g
];

export function redactWorkText(value) {
  let text = String(value || "");
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[REDACTED]");
  return text;
}

function parseConversation(record) {
  const content = String(record?.content || "");
  const userMatch = content.match(/(?:^|\n)YOU:\s*([\s\S]*?)(?=\nJARVIS:\s*|$)/i);
  const assistantMatch = content.match(/(?:^|\n)JARVIS:\s*([\s\S]*)$/i);
  return {
    user: userMatch ? userMatch[1].trim() : "",
    assistant: assistantMatch ? assistantMatch[1].trim() : "",
    content
  };
}

function matchesAny(text, patterns) {
  return patterns.some(pattern => pattern.test(text));
}

function normalizeTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value > 0 && value < 100000000000 ? value * 1000 : value);
  }
  if (typeof value === "string" && /^\\d+(?:\\.\\d+)?$/.test(value.trim())) {
    const numeric = Number(value);
    return new Date(numeric > 0 && numeric < 100000000000 ? numeric * 1000 : numeric);
  }
  return new Date(value);
}

function dateKey(value) {
  const date = normalizeTimestamp(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}

export function buildDailyWorkReport(records = [], requestedDate = dateKey(new Date())) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(requestedDate)) ? String(requestedDate) : dateKey(new Date());
  const conversations = [];
  const taskRequests = [];
  const completionClaims = [];
  const failureClaims = [];

  for (const record of records) {
    const timestamp = record?.started_at || record?.saved_at || record?.created_at || record?.updated_at;
    if (dateKey(timestamp) !== day) continue;
    const parsed = parseConversation(record);
    if (!parsed.user && !parsed.assistant) continue;
    const item = {
      id: String(record?.memory_id || ""),
      source: String(record?.source || "conversation"),
      timestamp: normalizeTimestamp(timestamp).toISOString(),
      userText: redactWorkText(parsed.user).slice(0, 3000),
      assistantText: redactWorkText(parsed.assistant).slice(0, 3000)
    };
    conversations.push(item);
    if (parsed.user && matchesAny(parsed.user, TASK_REQUEST_PATTERNS)) {
      taskRequests.push({ id: item.id, timestamp: item.timestamp, source: item.source, text: item.userText });
    }
    if (parsed.assistant && matchesAny(parsed.assistant, COMPLETION_PATTERNS)) {
      completionClaims.push({ id: item.id, timestamp: item.timestamp, text: item.assistantText });
    }
    if (parsed.assistant && matchesAny(parsed.assistant, FAILURE_PATTERNS)) {
      failureClaims.push({ id: item.id, timestamp: item.timestamp, text: item.assistantText });
    }
  }

  conversations.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  taskRequests.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  completionClaims.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  failureClaims.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  return {
    date: day,
    conversationCount: conversations.length,
    taskRequests,
    completionClaims,
    failureClaims,
    conversations,
    evidenceNote: "Completion and failure entries are statements found in saved JARVIS replies, not independent proof that an external action succeeded. Only verified tool/device results should be marked as confirmed execution."
  };
}

export function formatDailyWorkReport(report) {
  const lines = [
    "JARVIS DAILY WORK REPORT · " + report.date,
    "Conversations: " + report.conversationCount,
    "Task requests found: " + report.taskRequests.length,
    "JARVIS completion statements: " + report.completionClaims.length,
    "JARVIS failure statements: " + report.failureClaims.length,
    "",
    "TASK REQUESTS"
  ];
  for (const item of report.taskRequests) lines.push("• " + item.text);
  lines.push("", "COMPLETION STATEMENTS");
  for (const item of report.completionClaims) lines.push("• " + item.text);
  lines.push("", "FAILURE STATEMENTS");
  for (const item of report.failureClaims) lines.push("• " + item.text);
  lines.push("", report.evidenceNote);
  return lines.join("\n");
}

const api = Object.freeze({ redactWorkText, buildDailyWorkReport, formatDailyWorkReport });
if (typeof window !== "undefined") window.jarvisWorkLedger = api;
