import { exec, shared, setShared, readTextFile, writeTextFile, appHome } from "herdr";

export const CHATS_DIR = () => `${appHome()}/data/chats`;
export const CHATS_CWD = () => `${CHATS_DIR()}/workspace`;
const CHATS_FILE = () => `${CHATS_DIR()}/chats.json`;

const SPACES = "chats.space";
const PENDING = "chats.pending";
const REMOVING = "chats.removing";
const CHANGED = "chats.changed";

export async function ensureChatsFolder() {
  await exec("mkdir", ["-p", CHATS_CWD()]);
}

export async function readChats() {
  const raw = await readTextFile(CHATS_FILE()).catch(() => null);
  return JSON.parse(raw ?? "{}");
}

export async function updateChats(change) {
  const raw = await readTextFile(CHATS_FILE()).catch(() => null);
  const chats = JSON.parse(raw ?? "{}");
  const next = change(chats) ?? chats;
  // Passing the text it read makes the write fail if another copy changed the file in between.
  await writeTextFile(CHATS_FILE(), JSON.stringify(next, null, 2), raw);
  return next;
}

// A chat without an agent is a Claude Code one, as all chats were before agents.
export const addChat = (id, agent) =>
  updateChats((chats) => {
    chats[id] = { name: "New chat", createdAt: Date.now(), ...(agent === "claude" ? {} : { agent }) };
  });

export const renameChats = (names, { titled = false } = {}) =>
  updateChats((chats) => {
    for (const [id, name] of Object.entries(names)) chats[id] = { ...chats[id], name, ...(titled ? { titled } : {}) };
  });

export const setArchived = (id, on) =>
  updateChats((chats) => {
    chats[id] = { ...chats[id] };
    if (on) chats[id].archivedAt = Date.now();
    else delete chats[id].archivedAt;
  });

export async function moveChats(moves) {
  const chats = await updateChats((all) => {
    for (const [from, to] of moves) {
      all[to] = all[from];
      delete all[from];
    }
  });
  const links = { ...spaceLinks() };
  for (const [from, to] of moves) {
    links[to] = links[from];
    delete links[from];
  }
  setShared(SPACES, links);
  return chats;
}

export async function forgetChat(id) {
  await updateChats((chats) => {
    delete chats[id];
  });
  const links = { ...spaceLinks() };
  delete links[id];
  setShared(SPACES, links);
}

export const spaceLinks = () => shared(SPACES) ?? {};
export const spaceOf = (chatId) => spaceLinks()[chatId] ?? null;
export const linkSpace = (chatId, spaceId) => setShared(SPACES, { ...spaceLinks(), [chatId]: spaceId });
export const isChatSpace = (space) => space.folder === CHATS_CWD() || Object.values(spaceLinks()).includes(space.id);

// A space has no ID until Herdr creates it, so a chat waits here until a space with its name appears.
export const pendingOpens = () => shared(PENDING) ?? [];
export const queueOpen = (name, chatId) =>
  setShared(PENDING, [...pendingOpens(), { name, chat: chatId, at: Date.now() }]);
export const setPendingOpens = (list) => setShared(PENDING, list);

// The confirm dialog can only run a command, so the chats to remove wait here until it does.
export const queueRemoval = (ids) => setShared(REMOVING, ids);
export function takeRemovals() {
  const ids = shared(REMOVING);
  if (!ids) return [];
  setShared(REMOVING, null);
  return Array.isArray(ids) ? ids : [ids];
}

export const announceChange = () => setShared(CHANGED, Date.now());
export const lastChange = () => shared(CHANGED);
