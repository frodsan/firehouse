import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run } from "herdr";
import { iconButton } from "./icon_button.js";
import { row } from "./row.js";
import { archived } from "./archived.js";

export function list(ctx) {
  const { t } = ctx;
  const active = ctx.chats.filter((c) => !c.archivedAt);
  const old = ctx.chats.filter((c) => c.archivedAt).sort((a, b) => b.archivedAt - a.archivedAt);

  return v_flex()
    .size_full()
    .min_h(0)
    .bg(t.chrome)
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .child(header(t))
        .child(
          v_flex()
            .id("chats-list")
            .flex_1()
            .min_h(0)
            .px(8)
            .pb(14)
            .gap(2)
            .overflow_y_scrollbar()
            .when(ctx.loaded && active.length === 0, (el) =>
              el.child(
                div().px(8).py(8).text_size(12.5).text_color(t.dim).child("No chats yet. Press + to start one."),
              ),
            )
            .children(active.map((chat) => row(ctx, chat)))
            .children(archived(ctx, old)),
        ),
    );
}

function header(t) {
  return h_flex()
    .flex_none()
    .px(14)
    .pt(4)
    .pb(8)
    .gap(8)
    .items_center()
    .child(div().flex_1().text_size(12.5).font_medium().child("Chats"))
    .child(
      iconButton(t, {
        id: "chat-new",
        icon: "mods/chats/assets/plus.svg",
        tip: "New chat",
        large: true,
        onClick: () => run("chats.new"),
      }),
    );
}
