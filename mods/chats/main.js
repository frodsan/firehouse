import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, run, exec, theme, shared, setShared, nextCommand, props, openOverlay, hc } from "herdr";

import { AGENTS, defaultAgent, isAgentPane, quickAsk } from "./agents.js";
import {
  DAY,
  chatTitle,
  newUuid,
  durationLabel,
  ago,
  cut,
  plainText,
  titleFromAnswer,
  confirmHeight,
} from "./utils.js";
import {
  CHATS_CWD,
  ensureChatsFolder,
  readChats,
  addChat,
  saveNames,
  saveTitle,
  setArchived,
  moveChats,
  forgetChat,
  spaceLinks,
  spaceOf,
  linkSpace,
  isChatSpace,
  pendingOpens,
  queueOpen,
  setPendingOpens,
  queueRemoval,
  takeRemovals,
  announceChange,
  lastChange,
} from "./store.js";
import { conversationsOf, conversationsFor } from "./conversations.js";
import { shellRun } from "./shell.js";

// A chat runs the agent it started with, saved as agent in chats.json. A chat without one is a Claude Code one.
const newChatAgent = () => AGENTS[defaultAgent((shared("firehouse.settings") ?? {}).codingAgent)];

function claudePane(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((t) => t.id));
  return ps.find((p) => tabs.has(p.tab) && p.terminal && isAgentPane(p));
}

const quickFlags = () => {
  const c = { quickModel: "haiku", quickEffort: "low", ...shared("firehouse.settings") };
  return ["--model", c.quickModel, ...(c.quickEffort ? ["--effort", c.quickEffort] : [])];
};
const keepDays = () => (shared("firehouse.settings") ?? {}).archivedDays ?? 7;
const keepLabel = () => durationLabel(keepDays());
const claudeRunning = (p) => isAgentPane(p) || p.status != null;

async function trashChat(id) {
  await conversationsOf((await readChats())[id]).remove(id);
  await forgetChat(id);
}

const TITLE_PROMPT =
  "You name chat conversations. Reply with only a title of 3 to 6 words, in sentence case, that says what this first message asks about. No quotes, no trailing period, nothing else.";

async function firstStartSinceBoot(key) {
  const r = await exec("sysctl", ["-n", "kern.boottime"]).catch(() => null);
  const boot = r?.stdout.match(/sec = (\d+)/)?.[1];
  if (!boot) return false;
  const seen = shared(key);
  if (seen === boot) return false;
  setShared(key, boot);
  return seen != null;
}

export default class Chats extends View {
  init(_props, cx) {
    if (props()?.watch) return this.initWatch(cx);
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

  initWatch(cx) {
    this.ranClaude = new Set();
    cx.timer.every(500, () => this.adoptCreated());
    cx.timer.every(1000, () => this.closeExited());
    cx.timer.every(10000, (cx) => {
      this.nameChatSpaces();
      cx.spawn(async () => {
        await this.titleChats().catch(() => null);
      });
    });
    cx.spawn(async () => this.purgeArchived());
    cx.timer.every(600000, () => {
      this.purgeArchived();
    });
    cx.timer.after(8000, () => {
      this.resumeAfterBoot().catch(() => null);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        try {
          if (command === "new") this.newChat(cx);
          else if (command === "remove") await this.removePending();
        } catch {}
      }
    });
  }

  async resumeAfterBoot() {
    if (!(await firstStartSinceBoot("chats.bootResumed"))) return;
    const ps = panes();
    for (const [chat, spaceId] of Object.entries(spaceLinks())) {
      const space = spaces().find((s) => s.id === spaceId);
      if (!space) continue;
      const tabs = new Set(space.tabs.map((tab) => tab.id));
      const own = ps.filter((p) => tabs.has(p.tab));
      if (own.some(claudeRunning) || own.length !== 1 || !own[0].terminal) continue;
      const conversations = conversationsOf((await readChats())[chat]);
      if (await conversations.exists(chat))
        hc(["send", own[0].terminal, (await conversations.openArgv(chat)).join(" ")]);
    }
  }

  async titleChats() {
    if (this.titling) return;
    this.titling = true;
    try {
      const meta = await readChats();
      for (const [id, m] of Object.entries(meta)) {
        const conversations = conversationsOf(m);
        if (m.titled || m.archivedAt || conversations.titlesItself) continue;
        const text = plainText(await conversations.firstMessage(id));
        if (!text) continue;
        const answer = await quickAsk(
          AGENTS.claude,
          `${TITLE_PROMPT}\n\n<message>\n${text.slice(0, 2000)}\n</message>`,
          quickFlags(),
          shellRun,
        );
        const title = titleFromAnswer(answer);
        if (!title) continue;
        await saveTitle(id, title);
        const spaceId = spaceOf(id);
        if (spaces().some((sp) => sp.id === spaceId)) run("space.rename", { id: spaceId, name: title });
        announceChange();
      }
    } finally {
      this.titling = false;
    }
  }

  closeExited() {
    const links = Object.entries(spaceLinks());
    const ps = panes();
    for (const [chat, spaceId] of links) {
      const space = spaces().find((s) => s.id === spaceId);
      if (!space) {
        this.ranClaude.delete(spaceId);
        continue;
      }
      const tabs = new Set(space.tabs.map((tab) => tab.id));
      const own = ps.filter((p) => tabs.has(p.tab));
      if (own.some(claudeRunning)) {
        this.ranClaude.add(space.id);
        continue;
      }
      if (!this.ranClaude.has(space.id) || own.length !== 1 || !own[0].terminal) continue;
      this.ranClaude.delete(space.id);
      run("space.close", { id: space.id, confirmed: true });
      setArchived(chat, true).catch(() => null);
    }
  }

  async purgeArchived() {
    const meta = await readChats();
    const cutoff = Date.now() - keepDays() * DAY;
    for (const [id, m] of Object.entries(meta)) {
      if (m.archivedAt && m.archivedAt < cutoff) await trashChat(id);
    }
  }

  adoptCreated() {
    const pending = pendingOpens();
    if (!pending.length) return;
    const linked = new Set(Object.values(spaceLinks()));
    const left = pending.filter((p) => {
      if (Date.now() - p.at > 120000) return false;
      const space = spaces().find((s) => s.named && s.name === p.name && isChatSpace(s) && !linked.has(s.id));
      if (!space) return true;
      linkSpace(p.chat, space.id);
      linked.add(space.id);
      return false;
    });
    if (left.length !== pending.length) setPendingOpens(left);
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

  nameChatSpaces() {
    const ps = panes();
    const links = Object.entries(spaceLinks());
    const names = {};
    for (const sp of spaces().filter((s) => isChatSpace(s) && s.name === "New chat")) {
      const name = chatTitle(claudePane(sp, ps)?.title);
      if (!name) continue;
      run("space.rename", { id: sp.id, name });
      const chat = links.find(([, spaceId]) => spaceId === sp.id)?.[0];
      if (chat) names[chat] = name;
    }
    if (Object.keys(names).length) saveNames(names).catch(() => null);
  }

  async loadChats(cx) {
    if (this.chatsLoading) return;
    this.chatsLoading = true;
    try {
      await ensureChatsFolder();
      let meta = await readChats();
      const found = {};
      for (const agentId of new Set(["claude", ...Object.values(meta).map((m) => m.agent ?? "claude")])) {
        found[agentId] = await conversationsFor(agentId).list();
      }

      // A chat whose space is open but whose file is gone takes the newest file made after it that no chat has.
      const files = found.claude;
      const live = new Set(spaces().map((sp) => sp.id));
      const stored = new Set(files.map((x) => x.id));
      const claimed = new Set(Object.keys(meta));
      const moves = [];
      const orphans = Object.entries(meta)
        .filter(([id, m]) => conversationsOf(m).idsMove && !stored.has(id) && m.createdAt && live.has(spaceOf(id)))
        .sort((a, b) => b[1].createdAt - a[1].createdAt);
      for (const [id, m] of orphans) {
        const file = files.filter((f) => !claimed.has(f.id) && f.at >= m.createdAt).sort((a, b) => b.at - a.at)[0];
        if (!file) continue;
        claimed.add(file.id);
        moves.push([id, file.id]);
      }
      if (moves.length) meta = await moveChats(moves);

      // Claude Code's conversations show even without an entry. Other agents' only for chats Firehouse made.
      const shown = Object.entries(found).flatMap(([agentId, list]) =>
        list.filter((c) => agentId === "claude" || meta[c.id]).map((c) => ({ ...c, agentId })),
      );

      const names = {};
      for (const c of shown) {
        if (meta[c.id]?.name && meta[c.id].name !== "New chat") continue;
        const text = plainText(c.title ?? (await conversationsFor(c.agentId).title(c.id)));
        if (text) names[c.id] = cut(text);
      }
      if (Object.keys(names).length) meta = await saveNames(names);
      for (const [id, spaceId] of Object.entries(spaceLinks())) {
        const name = meta[id]?.name;
        const space = spaces().find((sp) => sp.id === spaceId);
        if (space?.name === "New chat" && name && name !== "New chat") run("space.rename", { id: spaceId, name });
      }

      const lastUsed = Object.fromEntries(shown.map((c) => [c.id, c.at]));
      this.chats = [...new Set([...Object.keys(lastUsed), ...Object.keys(meta)])]
        .map((id) => ({
          id,
          at: lastUsed[id] ?? meta[id]?.updatedAt ?? meta[id]?.createdAt ?? 0,
          name: meta[id]?.name ?? "New chat",
          archivedAt: meta[id]?.archivedAt ?? null,
        }))
        .sort((a, b) => b.at - a.at);
    } finally {
      this.chatsLoading = false;
      cx.notify();
    }
  }

  async openChat(chat) {
    if (chat.archivedAt) {
      chat.archivedAt = null;
      await setArchived(chat.id, false);
    }
    const spaceId = spaceOf(chat.id);
    const existing = spaces().find((sp) => sp.id === spaceId);
    if (existing) return run("space.select", { id: existing.id });
    await ensureChatsFolder();
    queueOpen(chat.name, chat.id);
    const conversations = conversationsOf((await readChats())[chat.id]);
    run("space.new", { name: chat.name, folder: CHATS_CWD(), argv: await conversations.openArgv(chat.id) });
  }

  confirmRemove(chat) {
    queueRemoval(chat.id);
    const detail = `Herdr closes “${chat.name}” and deletes its conversation. A Claude Code conversation goes to the Trash.`;
    openOverlay({
      mod: "confirm",
      kind: "dialog",
      width: 420,
      height: confirmHeight(detail),
      props: {
        title: "Remove chat?",
        detail,
        command: { name: "chats.remove", args: {} },
      },
    });
  }

  // chats.removing holds one chat id, or a list from Remove all in Archived.
  async removePending() {
    const ids = takeRemovals();
    if (!ids.length) return;
    for (const id of ids) {
      const spaceId = spaceOf(id);
      if (spaces().some((sp) => sp.id === spaceId)) run("space.close", { id: spaceId, confirmed: true });
      await trashChat(id);
    }
    announceChange();
  }

  archiveChat(chat, cx) {
    cx.spawn(async (cx) => {
      const spaceId = spaceOf(chat.id);
      if (spaces().some((sp) => sp.id === spaceId)) run("space.close", { id: spaceId, confirmed: true });
      await setArchived(chat.id, true);
      await this.loadChats(cx);
    });
  }

  newChat(cx) {
    cx.spawn(async (cx) => {
      await ensureChatsFolder();
      const agent = newChatAgent();
      const id = agent.newSessionId() ?? newUuid();
      await addChat(id, agent.id);
      // chats.new runs in the background copy, so tell the list copy to reload now, not on its 10s timer.
      announceChange();
      await this.openChat({ id, name: "New chat" });
      await this.loadChats(cx);
    });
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
          this.openChat(chat).catch(() => null);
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
              .tooltip(`Archive this chat. It moves to the Trash after ${keepLabel()}.`)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.archiveChat(chat, cx);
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
              this.confirmRemove(chat);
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
              .on_click((_e, cx) => this.newChat(cx))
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
      .tooltip(`Archived chats move to the Trash after ${keepLabel()}, as set in Firehouse settings`)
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
              queueRemoval(archived.map((chat) => chat.id));
              const n = archived.length;
              const detail = `Herdr deletes ${n === 1 ? "its conversation" : "their conversations"}. Claude Code conversations go to the Trash.`;
              openOverlay({
                mod: "confirm",
                kind: "dialog",
                width: 420,
                height: confirmHeight(detail),
                props: {
                  title: `Remove ${n} archived ${n === 1 ? "chat" : "chats"}?`,
                  detail,
                  command: { name: "chats.remove", args: {} },
                },
              });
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
