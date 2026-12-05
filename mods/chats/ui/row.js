import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { request } from "../store.js";
import { iconButton } from "./icon_button.js";
import { agentStatus } from "./agent_status.js";

export function row(ctx, chat) {
  const { t } = ctx;
  const key = `chat-${chat.id}`;
  const hidden = ctx.hovered !== key;

  return h_flex()
    .id(key)
    .px(8)
    .py(6)
    .gap(8)
    .items_center()
    .rounded(8)
    .cursor_pointer()
    .on_hover(ctx.onHover(key))
    .when(chat.active, (el) => el.bg(t.selected))
    .when(!chat.active, (el) => el.hover((st) => st.bg(t.hover)))
    .on_click(() => request({ do: "open", id: chat.id }))
    .child(agentStatus(t, chat.space))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .child(div().truncate().text_size(13).text_color(t.foreground).child(chat.name))
        .child(div().truncate().text_size(11).text_color(t.dim).child(lastActivity(chat))),
    )
    .when(!chat.archivedAt, (el) =>
      el.child(
        iconButton(t, {
          id: `${key}-archive`,
          icon: "mods/chats/assets/archive.svg",
          tip: `Archive this chat. It is removed after ${ctx.keepLabel}.`,
          hidden,
          onClick: () => request({ do: "archive", id: chat.id }),
        }),
      ),
    )
    .child(
      iconButton(t, {
        id: `${key}-remove`,
        icon: "mods/workspace-chrome/x.svg",
        tip: "Remove this chat",
        hidden,
        onClick: () => request({ do: "askRemove", ids: [chat.id] }),
      }),
    );
}

function ago(at, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);

  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

function lastActivity(chat) {
  if (chat.archivedAt) return `archived ${ago(chat.archivedAt)} ago`;
  if (chat.at) return `${ago(chat.at)} ago`;

  return "not started";
}
