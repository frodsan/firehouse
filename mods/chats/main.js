import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, run, theme, shared, props } from "herdr";

import { AGENTS, agentOfChat, defaultAgent } from "./agents.js";
import { durationLabel, ago } from "./utils.js";
import { readChats, spaceLinks, request, lastChange } from "./store.js";
import { startWatch } from "./watch.js";

const keepLabel = () => durationLabel(shared("firehouse.settings")?.archivedDays ?? 7);

export default class Chats extends View {
  init(_props, cx) {
    if (props()?.watch) return startWatch(cx);
    this.hover = null;
    cx.spawn(async (cx) => this.loadChats(cx));
    cx.timer.every(10000, (cx) => this.loadChats(cx));
    this.changed = lastChange();
    cx.timer.every(500, (cx) => {
      if (lastChange() === this.changed) return;
      this.changed = lastChange();
      this.loadChats(cx);
    });
  }

  hovering(key) {
    return (hovered, cx) => {
      const next = hovered ? key : this.hover === key ? null : this.hover;
      if (next !== this.hover) {
        this.hover = next;
        cx.notify();
      }
    };
  }

  reveal(key) {
    return (el) => (this.hover !== key ? el.invisible() : el);
  }

  async loadChats(cx) {
    if (this.chatsLoading) return;
    this.chatsLoading = true;
    try {
      const chats = await readChats();
      const lastUsed = {};
      for (const id of new Set([defaultAgent().id, ...Object.values(chats).map((c) => agentOfChat(c).id)])) {
        for (const c of await AGENTS[id].list()) if (AGENTS[id].showsUntracked || chats[c.id]) lastUsed[c.id] = c.at;
      }
      this.chats = [...new Set([...Object.keys(lastUsed), ...Object.keys(chats)])]
        .map((id) => ({
          id,
          at: lastUsed[id] ?? chats[id]?.updatedAt ?? chats[id]?.createdAt ?? 0,
          name: chats[id]?.name ?? "New chat",
          archivedAt: chats[id]?.archivedAt ?? null,
        }))
        .sort((a, b) => b.at - a.at);
    } finally {
      this.chatsLoading = false;
      cx.notify();
    }
  }

  chatsList(t, cx) {
    if (!this.chats && !this.chatsLoading) cx.spawn(async (cx) => this.loadChats(cx));
    const chats = this.chats ?? [];
    const active = chats.filter((c) => !c.archivedAt);
    const archived = chats.filter((c) => c.archivedAt).sort((a, b) => b.archivedAt - a.archivedAt);
    const live = spaceLinks();
    const activeId = spaces().find((sp) => sp.active)?.id;
    const row = (chat) => {
      const spaceId = live[chat.id];
      const space = spaces().find((sp) => sp.id === spaceId);
      const on = Boolean(space) && space.id === activeId;
      const key = `chat-${chat.id}`;
      return h_flex()
        .id(key)
        .px(8)
        .py(6)
        .gap(8)
        .items_center()
        .rounded(8)
        .cursor_pointer()
        .on_hover(this.hovering(key))
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((st) => st.bg(t.hover)))
        .on_click((_e, cx) => {
          request({ do: "open", id: chat.id });
          cx.notify();
        })
        .child(
          div()
            .flex_none()
            .size(6)
            .rounded(3)
            .bg(
              space?.status === "working"
                ? t.working
                : space?.status === "blocked"
                  ? t.blocked
                  : space
                    ? t.done
                    : t.chrome,
            ),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_size(13).text_color(t.foreground).child(chat.name))
            .child(
              div()
                .truncate()
                .text_size(11)
                .text_color(t.dim)
                .child(
                  chat.archivedAt
                    ? `archived ${ago(chat.archivedAt)} ago`
                    : chat.at
                      ? `${ago(chat.at)} ago`
                      : "not started",
                ),
            ),
        )
        .when(!chat.archivedAt, (el) =>
          el.child(
            div()
              .id(`${key}-archive`)
              .flex_none()
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .map(this.reveal(key))
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .tooltip(`Archive this chat. It is removed after ${keepLabel()}.`)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                request({ do: "archive", id: chat.id });
              })
              .child(svg("mods/chats/assets/archive.svg").size(11)),
          ),
        )
        .child(
          div()
            .id(`${key}-remove`)
            .flex_none()
            .p(3)
            .rounded(4)
            .text_color(t.dim)
            .map(this.reveal(key))
            .hover((st) => st.bg(t.raised).text_color(t.foreground))
            .tooltip("Remove this chat")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              request({ do: "askRemove", ids: [chat.id] });
            })
            .child(svg("mods/workspace-chrome/x.svg").size(11)),
        );
    };
    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        h_flex()
          .flex_none()
          .px(14)
          .pt(4)
          .pb(8)
          .gap(8)
          .items_center()
          .child(div().flex_1().text_size(12.5).font_medium().child("Chats"))
          .child(
            div()
              .id("chat-new")
              .p(4)
              .rounded(6)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover).text_color(t.foreground))
              .tooltip("New chat")
              .on_click(() => run("chats.new"))
              .child(svg("mods/chats/assets/plus.svg").size(13)),
          ),
      )
      .child(
        v_flex()
          .id("chats-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(14)
          .gap(2)
          .overflow_y_scrollbar()
          .when(Boolean(this.chats) && active.length === 0, (el) =>
            el.child(div().px(8).py(8).text_size(12.5).text_color(t.dim).child("No chats yet. Press + to start one.")),
          )
          .children(active.map(row))
          .children(this.archivedList(archived, row, t)),
      );
  }

  archivedList(archived, row, t) {
    if (!archived.length) return [];
    const open = localStorage.getItem("chats.archived.open") === "1";
    const head = h_flex()
      .id("chats-archived")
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
      .tooltip(`Archived chats are removed after ${keepLabel()}, as set in Firehouse settings`)
      .on_click((_e, cx) => {
        localStorage.setItem("chats.archived.open", open ? "0" : "1");
        cx.notify();
      })
      .child(
        svg(`mods/chats/assets/${open ? "chevron-down" : "chevron-right"}.svg`)
          .size(12)
          .flex_none(),
      )
      .child(div().flex_1().font_medium().child(`Archived · ${archived.length}`))
      .when(open, (el) =>
        el.child(
          div()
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
              request({ do: "askRemove", ids: archived.map((chat) => chat.id), archived: true });
            })
            .child("Remove all"),
        ),
      );
    return open ? [head, ...archived.map(row)] : [head];
  }

  render(cx) {
    if (props()?.watch) return div();
    const t = theme();
    return v_flex().size_full().min_h(0).bg(t.chrome).child(this.chatsList(t, cx));
  }
}
