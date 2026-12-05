import { div, svg } from "gpui-kit";

// A click on the button must not also reach the row behind it.
export function iconButton(t, { id, icon, tip, onClick, large = false, hidden = false }) {
  return div()
    .id(id)
    .flex_none()
    .p(large ? 4 : 3)
    .rounded(large ? 6 : 4)
    .text_color(t.dim)
    .cursor_pointer()
    .when(hidden, (el) => el.invisible())
    .hover((st) => st.bg(large ? t.hover : t.raised).text_color(t.foreground))
    .tooltip(tip)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick();
    })
    .child(svg(icon).size(large ? 13 : 11));
}
