import { View, div } from "gpui-kit";
import { spaces, theme, shared, props } from "herdr";

import { AGENTS, agentOfChat, defaultAgent } from "./agents.js";
import { readChats, spaceLinks, lastChange } from "./store.js";
import { startWatch } from "./watch.js";
import { list } from "./ui/list.js";

const ARCHIVED_OPEN = "chats.archived.open";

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
      let next = this.hover;
      if (hovered) next = key;
      else if (this.hover === key) next = null;
      if (next === this.hover) return;

      this.hover = next;
      cx.notify();
    };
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

  context() {
    const byId = new Map(spaces().map((s) => [s.id, s]));
    const links = spaceLinks();
    return {
      t: theme(),
      loaded: Boolean(this.chats),
      chats: (this.chats ?? []).map((chat) => {
        const space = byId.get(links[chat.id]) ?? null;

        return { ...chat, space, active: Boolean(space?.active) };
      }),
      hovered: this.hover,
      onHover: (key) => this.hovering(key),
      keepLabel: keepLabel(),
      archivedOpen: archivedOpen(),
      toggleArchived: () => localStorage.setItem(ARCHIVED_OPEN, archivedOpen() ? "0" : "1"),
    };
  }

  render() {
    if (props()?.watch) return div();
    return list(this.context());
  }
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

function keepLabel() {
  return durationLabel(shared("firehouse.settings")?.archivedDays ?? 7);
}

function archivedOpen() {
  return localStorage.getItem(ARCHIVED_OPEN) === "1";
}
