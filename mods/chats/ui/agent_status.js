import { div } from "gpui-kit";

export function agentStatus(t, space) {
  return div().flex_none().size(6).rounded(3).bg(statusColor(t, space));
}

function statusColor(t, space) {
  if (!space) return t.chrome;
  if (space.status === "working") return t.working;
  if (space.status === "blocked") return t.blocked;

  return t.done;
}
