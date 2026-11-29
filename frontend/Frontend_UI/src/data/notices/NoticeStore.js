import { randomUUID } from 'expo-crypto';
import { maybeRuntime, readPreference, writePreference, useValue } from '../hooks';
export const noticesReady = Promise.resolve();
const NOTICE_KEY = 'notices';
const EMPTY = Object.freeze([]);
let legacyCache = { owner: null, workspaces: null, rows: EMPTY };

function readNotices() {
  const saved = readPreference(NOTICE_KEY, null);
  if (Array.isArray(saved)) return saved;
  const owner = maybeRuntime();
  if (!owner) return EMPTY;
  const workspaces = owner.store.getWorkspaces();
  if (legacyCache.owner === owner && legacyCache.workspaces === workspaces) return legacyCache.rows;
  const legacy = workspaces.flatMap(workspace =>
    readPreference(`${workspace.id}:notices`, EMPTY) ?? EMPTY);
  const seen = new Set();
  const rows = legacy
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .filter(notice => {
      const identity = notice.key ? `key:${notice.key}` : `id:${notice.id}`;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    })
    .slice(0, 300);
  legacyCache = { owner, workspaces, rows };
  return rows;
}

function saveNotices(rows) {
  return writePreference(NOTICE_KEY, rows.slice(0, 300));
}

export const useNotices = () => useValue(readNotices);
export function addNotice(input) {
  const rows = readNotices();
  if (input.key && rows.some(n => n.key === input.key)) return rows.find(n => n.key === input.key);
  const notice = { ...input, id: randomUUID(), read: false, at: input.at ?? Date.now() };
  saveNotices([notice, ...rows]); return notice;
}
export const clearNotices = () => saveNotices([]);
export const removeNotice = id => saveNotices(readNotices().filter(n => n.id !== id));
export const markRead = id => saveNotices(readNotices().map(n => n.id === id ? { ...n, read: true } : n));
export const markAllRead = () => saveNotices(readNotices().map(n => ({ ...n, read: true })));
