import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

export function groupHeader(t, { id, title, open, tip, onToggle, action = null }) {
  return h_flex()
    .id(id)
    .mt(12)
    .px(6)
    .py(4)
    .gap(6)
    .items_center()
    .rounded(6)
    .text_size(12)
    .text_color(t.dim)
    .cursor_pointer()
    .hover((st) => st.bg(t.hover))
    .tooltip(tip)
    .on_click((_e, cx) => {
      onToggle();
      cx.notify();
    })
    .child(
      svg(`mods/chats/assets/${open ? "chevron-down" : "chevron-right"}.svg`)
        .size(12)
        .flex_none(),
    )
    .child(div().flex_1().font_medium().child(title))
    .when(Boolean(action), (el) => el.child(action));
}
