export const DAY = 86400000;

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
