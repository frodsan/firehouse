import { div } from "gpui-kit";

export function agentStatus(t, space) {
  const color =
    space?.status === "working" ? t.working : space?.status === "blocked" ? t.blocked : space ? t.done : t.chrome;
  return div().flex_none().size(6).rounded(3).bg(color);
}
