import { div } from "gpui-kit";
import { request } from "../store.js";
import { groupHeader } from "./group_header.js";
import { row } from "./row.js";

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

export function archived(ctx, chats) {
  if (!chats.length) return [];
  const { t, archivedOpen } = ctx;
  const head = groupHeader(t, {
    id: "chats-archived",
    title: `Archived · ${chats.length}`,
    open: archivedOpen,
    tip: `Archived chats are removed after ${ctx.keepLabel}, as set in Firehouse settings`,
    onToggle: ctx.toggleArchived,
    action: archivedOpen ? removeAllButton(t, chats) : null,
  });

  return archivedOpen ? [head, ...chats.map((chat) => row(ctx, chat))] : [head];
}
