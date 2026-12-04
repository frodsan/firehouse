// Pure helpers for the chats mod: no herdr import, so node:test can load this file. See test/chats/utils.test.js.

export const DAY = 86400000;

/**
 * The chat's name from its pane title, without the agent's own part: Claude Code's leading mark, or opencode's
 * "OC | ". Null when nothing is left but the agent's name.
 * @param {string | null | undefined} title
 * @returns {string | null}
 */
export function chatTitle(title) {
  const t = (title ?? "")
    .replace(/^OC \| /, "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  return t && !/^(claude( code)?|opencode)$/i.test(t) ? t : null;
}

/** A random version 4 UUID, the conversation ID Claude Code takes with --session-id. */
export function newUuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
}

/**
 * A length of time in days, written out to the minute: "7 days", "1 day 12 hours", "30 minutes".
 * @param {number} days
 */
export function durationLabel(days) {
  let left = Math.round(days * 1440);
  const parts = [];
  for (const [unit, size] of [
    ["day", 1440],
    ["hour", 60],
    ["minute", 1],
  ]) {
    const n = Math.floor(left / size);
    if (n) parts.push(`${n} ${unit}${n === 1 ? "" : "s"}`);
    left -= n * size;
  }
  return parts.join(" ") || "1 minute";
}

/**
 * How long ago a moment was, short: "5m", "3h", then "2d" from 48 hours.
 * @param {number} at time in milliseconds
 * @param {number} [now]
 */
export function ago(at, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/**
 * The text, or, when it is longer than max characters, its start and "…" in max characters.
 * @param {string} text
 * @param {number} [max]
 */
export function cut(text, max = 60) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The text of a user message from one line of a Claude Code conversation file. Its content is a string, or a list
 * of parts with text. "" when the line does not parse.
 * @param {string | null | undefined} line
 */
export function userMessageText(line) {
  try {
    const c = JSON.parse(line ?? "").message?.content;
    return typeof c === "string" ? c : (c ?? []).map((x) => x.text ?? "").join(" ");
  } catch {
    return "";
  }
}

/**
 * The text a person typed, without the tagged blocks an agent adds, such as <command-name>…</command-name>, and
 * with its spaces joined.
 * @param {string} text
 */
export function plainText(text) {
  return text
    .replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A chat title from a model's answer: its first line, without quotes or a final period, at most 60 characters.
 * @param {string} answer
 */
export function titleFromAnswer(answer) {
  return answer
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^["'“]+|["'”.]+$/g, "")
    .slice(0, 60);
}

/**
 * The height of the confirm dialog, which has a fixed height and so grows with its text: 180 px holds 3 lines of
 * about 52 characters.
 * @param {string} detail
 */
export function confirmHeight(detail) {
  return 114 + 22 * Math.max(3, Math.ceil(detail.length / 52));
}
