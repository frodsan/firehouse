// Where the chats mod keeps its data: chats.json for the chats, and four shared keys, which are how the mod's
// copies talk. This is the only file that reads chats.json or names those keys. Agent conversations live in the
// agents' own places, not here.
import { exec, shared, setShared, readTextFile, writeTextFile, appHome } from "herdr";

/**
 * One chat in chats.json, keyed by its conversation ID.
 * @typedef {object} ChatEntry
 * @property {string} name "New chat" until it gets a title
 * @property {number} [createdAt]
 * @property {string} [agent] the agent it runs, when it is not Claude Code
 * @property {boolean} [titled] the name came from the model
 * @property {number} [archivedAt]
 * @property {number} [updatedAt] the last activity, for agents that report it
 */

export const CHATS_DIR = () => `${appHome()}/data/chats`;
/** The folder every chat runs in. */
export const CHATS_CWD = () => `${CHATS_DIR()}/workspace`;
const CHATS_FILE = () => `${CHATS_DIR()}/chats.json`;

// The shared keys.
const SPACES = "chats.space"; // { [chatId]: spaceId }: which space runs which chat
const PENDING = "chats.pending"; // [{ name, chat, at }]: chats whose space is still opening
const REMOVING = "chats.removing"; // a chat ID or a list: chats to remove once the confirm dialog says yes
const CHANGED = "chats.changed"; // a time: the list reloads when it changes

/** Creates the folder chats run in. */
export async function ensureChatsFolder() {
  await exec("mkdir", ["-p", CHATS_CWD()]);
}

/** @returns {Promise<Record<string, ChatEntry>>} every chat, {} when the file is missing */
export async function readChats() {
  const raw = await readTextFile(CHATS_FILE()).catch(() => null);
  return JSON.parse(raw ?? "{}");
}

/**
 * Changes chats.json. The write fails if the file changed since it was read, so a change from another copy is
 * never lost silently.
 * @param {(chats: Record<string, ChatEntry>) => Record<string, ChatEntry> | void} change
 * @returns {Promise<Record<string, ChatEntry>>} the chats after the change
 */
export async function updateChats(change) {
  const raw = await readTextFile(CHATS_FILE()).catch(() => null);
  const chats = JSON.parse(raw ?? "{}");
  const next = change(chats) ?? chats;
  await writeTextFile(CHATS_FILE(), JSON.stringify(next, null, 2), raw);
  return next;
}

/**
 * A new chat, named "New chat" until it gets a title.
 * @param {string} id
 * @param {string} agent the agent's ID; Claude Code is not saved, as chats from before agents are Claude Code ones
 */
export const addChat = (id, agent) =>
  updateChats((chats) => {
    chats[id] = { name: "New chat", createdAt: Date.now(), ...(agent === "claude" ? {} : { agent }) };
  });

/**
 * Saves names, as { [chatId]: name }.
 * @param {Record<string, string>} names
 * @param {{ titled?: boolean }} [options] titled: the names came from the model, so they are not asked again
 */
export const renameChats = (names, { titled = false } = {}) =>
  updateChats((chats) => {
    for (const [id, name] of Object.entries(names)) chats[id] = { ...chats[id], name, ...(titled ? { titled } : {}) };
  });

/**
 * Archives a chat, or brings it back.
 * @param {string} id
 * @param {boolean} on
 */
export const setArchived = (id, on) =>
  updateChats((chats) => {
    chats[id] = { ...chats[id] };
    if (on) chats[id].archivedAt = Date.now();
    else delete chats[id].archivedAt;
  });

/**
 * Moves chats to new IDs, with their spaces, when the agent gave the conversation another ID.
 * @param {[string, string][]} moves pairs of [from, to]
 */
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

/**
 * Forgets a chat: its entry and its space link. Its conversation is the agent's, and goes elsewhere.
 * @param {string} id
 */
export async function forgetChat(id) {
  await updateChats((chats) => {
    delete chats[id];
  });
  const links = { ...spaceLinks() };
  delete links[id];
  setShared(SPACES, links);
}

// Spaces.

/** @returns {Record<string, string>} { [chatId]: spaceId } */
export const spaceLinks = () => shared(SPACES) ?? {};
/** @param {string} chatId */
export const spaceOf = (chatId) => spaceLinks()[chatId] ?? null;
/**
 * @param {string} chatId
 * @param {string} spaceId
 */
export const linkSpace = (chatId, spaceId) => setShared(SPACES, { ...spaceLinks(), [chatId]: spaceId });
/**
 * Whether a space runs a chat: it is linked, or it runs in the chats folder.
 * @param {{ id: string, folder?: string }} space
 */
export const isChatSpace = (space) => space.folder === CHATS_CWD() || Object.values(spaceLinks()).includes(space.id);

// Chats whose space is still opening. The space has no ID until Herdr creates it, so it is found by name.

/** @returns {{ name: string, chat: string, at: number }[]} */
export const pendingOpens = () => shared(PENDING) ?? [];
/**
 * @param {string} name the space's name
 * @param {string} chatId
 */
export const queueOpen = (name, chatId) =>
  setShared(PENDING, [...pendingOpens(), { name, chat: chatId, at: Date.now() }]);
/** @param {{ name: string, chat: string, at: number }[]} list */
export const setPendingOpens = (list) => setShared(PENDING, list);

// Chats to remove. The confirm dialog runs chats.remove, which takes them.

/** @param {string | string[]} ids */
export const queueRemoval = (ids) => setShared(REMOVING, ids);
/** @returns {string[]} the chats to remove, which it clears */
export function takeRemovals() {
  const ids = shared(REMOVING);
  if (!ids) return [];
  setShared(REMOVING, null);
  return Array.isArray(ids) ? ids : [ids];
}

// The list reloads when another copy changes the chats.

export const announceChange = () => setShared(CHANGED, Date.now());
export const lastChange = () => shared(CHANGED);
