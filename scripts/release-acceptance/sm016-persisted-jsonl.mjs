import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const MAX_SESSION_BYTES = 64 * 1024 * 1024;

/** Return bounded durable evidence from the canonical native Pi session JSONL. */
export function inspectPersistedSession({
  sessionFile,
  nativeSessionDir,
  userTexts,
  assistantTokens,
}) {
  const root = realpathSync(nativeSessionDir);
  const file = realpathSync(sessionFile);
  if (!isContained(file, root))
    throw new Error("SM016_SESSION_OUTSIDE_NATIVE_DIR");
  const bytes = statSync(file).size;
  if (bytes > MAX_SESSION_BYTES)
    throw new Error("SM016_SESSION_FILE_TOO_LARGE");
  const counts = { user: 0, assistant: 0 };
  const users = Object.fromEntries(
    Object.keys(userTexts).map((name) => [name, 0]),
  );
  const assistantEvidence = createAssistantMarkerEvidence(assistantTokens);
  const textHashes = new Map(
    Object.entries(userTexts).map(([name, text]) => [sha256(text), name]),
  );
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error("SM016_SESSION_JSONL_MALFORMED");
    }
    const message = messageOf(record);
    if (!message) continue;
    if (message.role === "user") {
      counts.user += 1;
      const name = textHashes.get(sha256(message.text));
      if (name !== undefined) users[name] += 1;
    } else if (message.role === "assistant") {
      counts.assistant += 1;
      addAssistantMarkerEvidence(
        assistantEvidence,
        message.text,
        assistantTokens,
      );
    }
  }
  return {
    relativePath: path.relative(root, file).split(path.sep).join("/"),
    bytes,
    entryCounts: counts,
    userTextCounts: users,
    assistantTokenCounts: assistantEvidence.counts,
    assistantMarkerBoundaries: assistantEvidence.boundaries,
  };
}

/** Sanitized ordered acknowledgement markers from assistant text only. */
export function assistantMarkerEvidence(messages, assistantTokens) {
  const evidence = createAssistantMarkerEvidence(assistantTokens);
  for (const message of messages) {
    if (message?.role === "assistant")
      addAssistantMarkerEvidence(evidence, message.text ?? "", assistantTokens);
  }
  return evidence;
}

function createAssistantMarkerEvidence(assistantTokens) {
  return {
    counts: Object.fromEntries(
      Object.keys(assistantTokens).map((name) => [name, 0]),
    ),
    boundaries: [],
  };
}
function addAssistantMarkerEvidence(evidence, text, assistantTokens) {
  const boundary = {};
  for (const [name, token] of Object.entries(assistantTokens)) {
    const count = literalCount(text, token);
    evidence.counts[name] += count;
    if (count > 0) boundary[name] = count;
  }
  if (Object.keys(boundary).length > 0) evidence.boundaries.push(boundary);
}
function literalCount(text, token) {
  if (!token) return 0;
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(token, index)) !== -1) {
    count += 1;
    index += token.length;
  }
  return count;
}

function messageOf(record) {
  if (!record || typeof record !== "object" || Array.isArray(record))
    return undefined;
  const candidate =
    record.type === "message" &&
    record.message &&
    typeof record.message === "object"
      ? record.message
      : record;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    Array.isArray(candidate) ||
    typeof candidate.role !== "string"
  )
    return undefined;
  return { role: candidate.role, text: textOf(candidate.content) };
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) =>
      part &&
      typeof part === "object" &&
      !Array.isArray(part) &&
      typeof part.text === "string" &&
      (part.type === undefined || part.type === "text")
        ? [part.text]
        : [],
    )
    .join("\n");
}
function isContained(candidate, root) {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
}
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
