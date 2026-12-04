export const DAY = 86400000;

// Drops the agent's part of a pane title: Claude Code's leading mark, or opencode's "OC | ".
export function chatTitle(title) {
  const t = (title ?? "")
    .replace(/^OC \| /, "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  return t && !/^(claude( code)?|opencode)$/i.test(t) ? t : null;
}

export function newUuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
}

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

export function ago(at, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

export function cut(text, max = 60) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// A line of a Claude Code conversation file. Its content is a string, or a list of parts.
export function userMessageText(line) {
  try {
    const c = JSON.parse(line ?? "").message?.content;
    return typeof c === "string" ? c : (c ?? []).map((x) => x.text ?? "").join(" ");
  } catch {
    return "";
  }
}

// Agents add tagged blocks to a message, such as <command-name>…</command-name>, which are not what the person typed.
export function plainText(text) {
  return text
    .replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function titleFromAnswer(answer) {
  return answer
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^["'“]+|["'”.]+$/g, "")
    .slice(0, 60);
}

// The confirm dialog has a fixed height: 180 px holds 3 lines of about 52 characters.
export function confirmHeight(detail) {
  return 114 + 22 * Math.max(3, Math.ceil(detail.length / 52));
}
