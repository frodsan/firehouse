import { spaces, panes, run, hc, shared, nextCommand, openOverlay } from "herdr";
import { AGENTS, agentOfChat, agentOfPane, defaultAgent, isAgentPane, quickAsk } from "./agents.js";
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
  awaitedSpaces,
  awaitSpace,
  setAwaitedSpaces,
  queueRemoval,
  takeRemovals,
  takeRequests,
  announceChange,
  firstStartSinceBoot,
} from "./store.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

const TITLE_PROMPT =
  "You name chat conversations. Reply with only a title of 3 to 6 words, in sentence case, that says what this first message asks about. No quotes, no trailing period, nothing else.";

const REQUESTS = {
  open: (job) => openChat(job.id),
  archive: (job) => archiveChat(job.id),
  askRemove: (job) => askRemove(job.ids, { archived: job.archived }),
};

const COMMANDS = {
  new: newChat,
  requests: runRequests,
  remove: removeQueued,
};

export function startWatch(cx) {
  const ranAgent = new Set();
  const jobs = [
    [500, adoptSpaces],
    [SECOND, () => closeExited(ranAgent)],
    [10 * SECOND, nameFromPaneTitles],
    [10 * SECOND, syncConversations],
    [10 * SECOND, titleChats],
    [10 * MINUTE, purgeArchived],
  ];
  for (const [ms, job] of jobs) every(cx, ms, job);
  cx.spawn(async () => {
    await ensureChatsFolder();
    await purgeArchived().catch(() => null);
  });
  cx.timer.after(8 * SECOND, () => resumeAfterBoot().catch(() => null));

  cx.spawn(async () => {
    for (;;) {
      const command = await nextCommand();
      await Promise.resolve()
        .then(() => COMMANDS[command]?.())
        .catch(() => null);
    }
  });
}

export async function newChat() {
  await ensureChatsFolder();
  const agent = defaultAgent();
  const id = agent.newId();
  await addChat(id, agent.id);
  announceChange();
  await openChat(id);
}

async function openChat(id) {
  const entry = (await readChats())[id];
  if (entry?.archivedAt) {
    await setArchived(id, false);
    announceChange();
  }
  const space = spaceById(spaceOf(id));
  if (space) return run("space.select", { id: space.id });

  await ensureChatsFolder();
  const name = entry?.name ?? "New chat";
  awaitSpace(name, id);
  run("space.new", { name, folder: CHATS_CWD(), argv: await agentOfChat(entry).openArgv(id) });
}

async function archiveChat(id) {
  closeSpaceOf(id);
  await setArchived(id, true);
  announceChange();
}

// The confirm dialog can only run a command, so the chats wait in the store until it sends chats.remove.
async function askRemove(ids, { archived = false } = {}) {
  const chats = await readChats();
  queueRemoval(ids);
  const trashing = [
    ...new Set(
      ids
        .map((id) => agentOfChat(chats[id]))
        .filter((a) => a.trashes)
        .map((a) => a.name),
    ),
  ];
  const trash = trashing.length ? ` ${trashing.join(" and ")} conversations go to the Trash.` : "";
  const n = ids.length;
  const title = archived ? `Remove ${n} archived ${n === 1 ? "chat" : "chats"}?` : "Remove chat?";
  const detail = archived
    ? `Herdr deletes ${n === 1 ? "its conversation" : "their conversations"}.${trash}`
    : `Herdr closes “${chats[ids[0]]?.name ?? "this chat"}” and deletes its conversation.${trash}`;
  openOverlay({
    mod: "confirm",
    kind: "dialog",
    width: 420,
    height: confirmHeight(detail),
    props: { title, detail, command: { name: "chats.remove", args: {} } },
  });
}

async function removeQueued() {
  const ids = takeRemovals();
  for (const id of ids) {
    closeSpaceOf(id);
    await deleteChat(id);
  }
  if (ids.length) announceChange();
}

async function runRequests() {
  for (const job of takeRequests()) await REQUESTS[job.do]?.(job);
}

async function deleteChat(id) {
  await agentOfChat((await readChats())[id]).remove(id);
  await forgetChat(id);
}

function closeSpaceOf(chatId) {
  const space = spaceById(spaceOf(chatId));
  if (space) run("space.close", { id: space.id, confirmed: true });
}

function adoptSpaces() {
  const waiting = awaitedSpaces();
  if (!waiting.length) return;
  const linked = new Set(Object.values(spaceLinks()));
  const left = waiting.filter((w) => {
    if (Date.now() - w.at > 2 * MINUTE) return false;
    const space = spaces().find((s) => s.named && s.name === w.name && isChatSpace(s) && !linked.has(s.id));
    if (!space) return true;
    linkSpace(w.chat, space.id);
    linked.add(space.id);

    return false;
  });
  if (left.length !== waiting.length) setAwaitedSpaces(left);
}

// A chat is done once its agent exits: its space closes and the chat is archived.
function closeExited(ranAgent) {
  const ps = panes();
  for (const [chat, spaceId] of Object.entries(spaceLinks())) {
    const space = spaceById(spaceId);
    if (!space) {
      ranAgent.delete(spaceId);
      continue;
    }
    const own = panesOf(space, ps);
    if (own.some(agentRunning)) {
      ranAgent.add(space.id);
      continue;
    }
    if (!ranAgent.has(space.id) || own.length !== 1 || !own[0].terminal) continue;
    ranAgent.delete(space.id);
    run("space.close", { id: space.id, confirmed: true });
    setArchived(chat, true).then(announceChange);
  }
}

function nameFromPaneTitles() {
  const ps = panes();
  const links = Object.entries(spaceLinks());
  const names = {};
  for (const space of spaces().filter((s) => isChatSpace(s) && s.name === "New chat")) {
    const pane = panesOf(space, ps).find((p) => p.terminal && isAgentPane(p));
    const name = pane ? agentOfPane(pane)?.nameFromPaneTitle(pane.title) : null;
    if (!name) continue;
    run("space.rename", { id: space.id, name });
    const chat = links.find(([, spaceId]) => spaceId === space.id)?.[0];
    if (chat) names[chat] = name;
  }
  if (Object.keys(names).length) saveNames(names).then(announceChange);
}

async function syncConversations() {
  let chats = await readChats();
  const conversationsByAgent = {};
  for (const id of new Set([defaultAgent().id, ...Object.values(chats).map((c) => agentOfChat(c).id)])) {
    conversationsByAgent[id] = await AGENTS[id].list();
  }

  const moves = movedChats(chats, conversationsByAgent);
  if (moves.length) chats = await moveChats(moves);

  const names = {};
  for (const [agentId, conversations] of Object.entries(conversationsByAgent)) {
    for (const c of conversations) {
      if (!AGENTS[agentId].showsUntracked && !chats[c.id]) continue;
      if (chats[c.id]?.name && chats[c.id].name !== "New chat") continue;
      const text = plainText(c.title ?? (await AGENTS[agentId].title(c.id)));
      if (text) names[c.id] = cut(text);
    }
  }
  if (Object.keys(names).length) chats = await saveNames(names);

  for (const [id, spaceId] of Object.entries(spaceLinks())) {
    const name = chats[id]?.name;
    if (spaceById(spaceId)?.name === "New chat" && name && name !== "New chat")
      run("space.rename", { id: spaceId, name });
  }
  if (moves.length || Object.keys(names).length) announceChange();
}

// An agent can give a running chat's conversation a new ID. A chat whose space is open but whose conversation is gone
// takes the newest one started after it that no chat has. Newer chats choose first, so close ones each get their own.
function movedChats(chats, conversationsByAgent) {
  const open = new Set(spaces().map((s) => s.id));
  const claimed = new Set(Object.keys(chats));
  const moves = [];
  for (const [agentId, conversations] of Object.entries(conversationsByAgent)) {
    if (!AGENTS[agentId].idsMove) continue;
    const known = new Set(conversations.map((c) => c.id));
    const lost = Object.entries(chats)
      .filter(([id, c]) => agentOfChat(c).id === agentId && !known.has(id) && c.createdAt && open.has(spaceOf(id)))
      .sort(([, a], [, b]) => b.createdAt - a.createdAt);
    for (const [id, chat] of lost) {
      const next = conversations
        .filter((c) => !claimed.has(c.id) && c.at >= chat.createdAt)
        .sort((a, b) => b.at - a.at)[0];
      if (!next) continue;
      claimed.add(next.id);
      moves.push([id, next.id]);
    }
  }

  return moves;
}

async function titleChats() {
  for (const [id, chat] of Object.entries(await readChats())) {
    const agent = agentOfChat(chat);
    if (chat.titled || chat.archivedAt || agent.titlesItself) continue;
    const text = plainText(await agent.firstMessage(id));
    if (!text) continue;
    const title = titleFromAnswer(
      await quickAsk(agent, `${TITLE_PROMPT}\n\n<message>\n${text.slice(0, 2000)}\n</message>`),
    );
    if (!title) continue;
    await saveTitle(id, title);
    const space = spaceById(spaceOf(id));
    if (space) run("space.rename", { id: space.id, name: title });
    announceChange();
  }
}

async function purgeArchived() {
  const cutoff = Date.now() - keepDays() * DAY;
  let removed = false;
  for (const [id, chat] of Object.entries(await readChats())) {
    if (!chat.archivedAt || chat.archivedAt >= cutoff) continue;
    await deleteChat(id);
    removed = true;
  }
  if (removed) announceChange();
}

async function resumeAfterBoot() {
  if (!(await firstStartSinceBoot())) return;
  const ps = panes();
  const chats = await readChats();
  for (const [chat, spaceId] of Object.entries(spaceLinks())) {
    const space = spaceById(spaceId);
    if (!space) continue;
    const own = panesOf(space, ps);
    if (own.some(agentRunning) || own.length !== 1 || !own[0].terminal) continue;
    const agent = agentOfChat(chats[chat]);
    if (await agent.exists(chat)) hc(["send", own[0].terminal, (await agent.openArgv(chat)).join(" ")]);
  }
}

// A job that is still running skips its next turn, so a slow one never runs twice at once.
function every(cx, ms, job) {
  let busy = false;
  cx.timer.every(ms, () => {
    if (busy) return;
    busy = true;
    Promise.resolve()
      .then(job)
      .catch(() => null)
      .finally(() => {
        busy = false;
      });
  });
}

function keepDays() {
  return shared("firehouse.settings")?.archivedDays ?? 7;
}

function spaceById(id) {
  return spaces().find((s) => s.id === id) ?? null;
}

function panesOf(space, ps) {
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));

  return ps.filter((p) => tabs.has(p.tab));
}

// A pane with a status runs an agent that has not reported itself by name yet.
function agentRunning(pane) {
  return isAgentPane(pane) || pane.status != null;
}

function cut(text, max = 60) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Agents add tagged blocks to a message, such as <command-name>…</command-name>, which are not what the person typed.
function plainText(text) {
  return text
    .replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function titleFromAnswer(answer) {
  return answer
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^["'“]+|["'”.]+$/g, "")
    .slice(0, 60);
}

// The confirm dialog has a fixed height: 180 px holds 3 lines of about 52 characters.
function confirmHeight(detail) {
  return 114 + 22 * Math.max(3, Math.ceil(detail.length / 52));
}
