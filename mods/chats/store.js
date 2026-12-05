import { exec, run, shared, setShared, readTextFile, writeTextFile, appHome } from "herdr";

export const CHATS_DIR = () => `${appHome()}/data/chats`;
export const CHATS_CWD = () => `${CHATS_DIR()}/workspace`;

const SPACES = "chats.space";
const PENDING = "chats.pending";
const REMOVING = "chats.removing";
const CHANGED = "chats.changed";
const REQUESTS = "chats.requests";
const BOOT = "chats.bootResumed";
// Written by other mods: the Firehouse settings, and which agents the sessions mod found installed.
const SETTINGS = "firehouse.settings";
const INSTALLED_AGENTS = "firehouse.agents";
// A view preference, not data both copies need, so it stays in Herdr's local storage, one per app.
const ARCHIVED_OPEN = "chats.archived.open";

export async function ensureChatsFolder() {
  await exec("mkdir", ["-p", CHATS_CWD()]);
}

export async function readChats() {
  const raw = await readTextFile(chatsFile()).catch(() => null);

  return JSON.parse(raw ?? "{}");
}

export async function updateChats(change) {
  const raw = await readTextFile(chatsFile()).catch(() => null);
  const chats = JSON.parse(raw ?? "{}");
  const next = change(chats) ?? chats;
  // Passing the text it read makes the write fail if another copy changed the file in between.
  await writeTextFile(chatsFile(), JSON.stringify(next, null, 2), raw);

  return next;
}

export const addChat = (id, agent) =>
  updateChats((chats) => {
    chats[id] = { name: "New chat", createdAt: Date.now(), agent };
  });

export const saveNames = (names) =>
  updateChats((chats) => {
    for (const [id, name] of Object.entries(names)) chats[id] = { ...chats[id], name };
  });

// A chat with a title from the model is not asked again.
export const saveTitle = (id, title) =>
  updateChats((chats) => {
    chats[id] = { ...chats[id], name: title, titled: true };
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
export const awaitedSpaces = () => shared(PENDING) ?? [];
export const awaitSpace = (name, chatId) =>
  setShared(PENDING, [...awaitedSpaces(), { name, chat: chatId, at: Date.now() }]);
export const setAwaitedSpaces = (list) => setShared(PENDING, list);

// The confirm dialog can only run a command, so the chats to remove wait here until it does.
export const queueRemoval = (ids) => setShared(REMOVING, ids);
export function takeRemovals() {
  const ids = shared(REMOVING);
  if (!ids) return [];
  setShared(REMOVING, null);

  return Array.isArray(ids) ? ids : [ids];
}

export const settings = () => shared(SETTINGS) ?? {};
export const installedAgents = () => shared(INSTALLED_AGENTS) ?? {};
export const keepDays = () => settings().archivedDays ?? 7;

export const archivedOpen = () => localStorage.getItem(ARCHIVED_OPEN) === "1";
export const setArchivedOpen = (open) => localStorage.setItem(ARCHIVED_OPEN, open ? "1" : "0");

export const announceChange = () => setShared(CHANGED, Date.now());
export const lastChange = () => shared(CHANGED);

// A command carries no data, so the list copy queues what it wants done and the watch copy takes it.
export function request(job) {
  setShared(REQUESTS, [...(shared(REQUESTS) ?? []), job]);
  run("chats.requests");
}
export function takeRequests() {
  const jobs = shared(REQUESTS) ?? [];
  if (jobs.length) setShared(REQUESTS, []);

  return jobs;
}

// True once per boot, but not on the first start ever, when nothing ran before to resume.
export async function firstStartSinceBoot() {
  const r = await exec("sysctl", ["-n", "kern.boottime"]).catch(() => null);
  const boot = r?.stdout.match(/sec = (\d+)/)?.[1];
  if (!boot) return false;
  const seen = shared(BOOT);
  if (seen === boot) return false;
  setShared(BOOT, boot);

  return seen != null;
}

function chatsFile() {
  return `${CHATS_DIR()}/chats.json`;
}
