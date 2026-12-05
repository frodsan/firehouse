import { div } from "gpui-kit";
import { request, archivedOpen, setArchivedOpen, keepDays } from "../store.js";
import { groupHeader } from "./group_header.js";
import { row } from "./row.js";

export function archivedGroup(ctx, chats) {
  if (!chats.length) return [];
  const newestFirst = [...chats].sort((a, b) => b.archivedAt - a.archivedAt);
  const { t } = ctx;
  const open = archivedOpen();
  const head = groupHeader(t, {
    id: "chats-archived",
    title: `Archived · ${chats.length}`,
    open,
    tip: `Archived chats are removed after ${durationLabel(keepDays())}, as set in Firehouse settings`,
    onToggle: () => setArchivedOpen(!open),
    action: open ? removeAllButton(t, chats) : null,
  });

  return open ? [head, ...newestFirst.map((chat) => row(ctx, chat))] : [head];
}

function removeAllButton(t, chats) {
  return div()
    .id("chats-archived-remove-all")
    .flex_none()
    .px(6)
    .py(2)
    .rounded(4)
    .text_size(11.5)
    .text_color(t.dim)
    .hover((st) => st.bg(t.raised).text_color(t.foreground))
    .tooltip("Remove all archived chats now")
    .on_click((_e, cx) => {
      cx.stop_propagation();
      request({ do: "askRemove", ids: chats.map((chat) => chat.id), archived: true });
    })
    .child("Remove all");
}

function durationLabel(days) {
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
