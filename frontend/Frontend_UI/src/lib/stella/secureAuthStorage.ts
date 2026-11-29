// Backwards-compatible chunked SecureStore adapter for Supabase auth sessions.
// - Splits payloads by UTF-8 byte budget (<= 1800 bytes) across indexed SecureStore keys
//   so Android/iOS Keystore/Keychain 2048-byte UTF-8 limits are never exceeded even with Korean metadata.
// - Serializes concurrent getItem/setItem/removeItem per key to prevent torn chunk writes during token refresh.
// - On first read after upgrade, transparently migrates any legacy plaintext AsyncStorage session into SecureStore
//   and deletes the AsyncStorage copy, preserving login continuity with zero user disruption.

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const DEFAULT_CHUNK_BYTES = 1800;

export function safeSecureKey(raw: string): string {
  // expo-secure-store only allows [A-Za-z0-9._-]
  return 'atria_auth_' + String(raw).replace(/[^A-Za-z0-9._-]/g, '_');
}

function utf8ByteLengthOfCodePoint(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** Splits a string into chunks each strictly <= maxBytes UTF-8 bytes without splitting UTF-16 surrogate pairs. */
export function splitUtf8Chunks(value: string, maxBytes = DEFAULT_CHUNK_BYTES): string[] {
  const limit = Math.max(4, Math.floor(maxBytes));
  if (!value) return [];
  const chunks: string[] = [];
  let start = 0;
  let bytes = 0;
  let i = 0;
  while (i < value.length) {
    const cp = value.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const cpBytes = utf8ByteLengthOfCodePoint(cp);
    if (bytes + cpBytes > limit && i > start) {
      chunks.push(value.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += cpBytes;
    i += step;
  }
  if (start < value.length) chunks.push(value.slice(start));
  return chunks;
}

export function createChunkedSecureStorage(
  secure: {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<void>;
    deleteItemAsync(key: string): Promise<void>;
  },
  legacyFallback: KeyValueStore,
  chunkBytes = DEFAULT_CHUNK_BYTES,
): KeyValueStore {
  const countKey = (k: string) => `${safeSecureKey(k)}__n`;
  const partKey = (k: string, i: number) => `${safeSecureKey(k)}__${i}`;
  const queues = new Map<string, Promise<unknown>>();

  function serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
    const k = safeSecureKey(key);
    const prev = queues.get(k) ?? Promise.resolve();
    const next = prev.then(task, task);
    const cleanup = () => { if (queues.get(k) === next) queues.delete(k); };
    next.then(cleanup, cleanup);
    queues.set(k, next);
    return next;
  }

  async function readChunks(key: string): Promise<string | null> {
    const rawCount = await secure.getItemAsync(countKey(key));
    if (rawCount === null) return null;
    const count = Number(rawCount);
    if (!Number.isInteger(count) || count < 0 || count > 64) return null;
    if (count === 0) return '';
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const part = await secure.getItemAsync(partKey(key, i));
      if (part === null) return null;
      parts.push(part);
    }
    return parts.join('');
  }

  async function clearChunks(key: string): Promise<void> {
    const rawCount = await secure.getItemAsync(countKey(key)).catch(() => null);
    const prev = Number(rawCount);
    const total = Number.isInteger(prev) && prev > 0 && prev <= 64 ? prev : 0;
    for (let i = 0; i < total; i++) {
      await secure.deleteItemAsync(partKey(key, i)).catch(() => undefined);
    }
    await secure.deleteItemAsync(countKey(key)).catch(() => undefined);
  }

  async function writeChunks(key: string, value: string): Promise<void> {
    const prevRaw = await secure.getItemAsync(countKey(key)).catch(() => null);
    const prevCount = Number.isInteger(Number(prevRaw)) && Number(prevRaw) > 0 && Number(prevRaw) <= 64 ? Number(prevRaw) : 0;
    const chunks = splitUtf8Chunks(value, chunkBytes);
    for (let i = 0; i < chunks.length; i++) {
      await secure.setItemAsync(partKey(key, i), chunks[i]);
    }
    await secure.setItemAsync(countKey(key), String(chunks.length));
    for (let i = chunks.length; i < prevCount; i++) {
      await secure.deleteItemAsync(partKey(key, i)).catch(() => undefined);
    }
  }

  return {
    getItem(key: string): Promise<string | null> {
      return serialize(key, async () => {
        try {
          const stored = await readChunks(key);
          if (stored !== null) return stored;
        } catch {
          // Fall through to legacy check if SecureStore is temporarily unavailable
        }
        const legacy = await legacyFallback.getItem(key);
        if (legacy !== null) {
          try {
            await writeChunks(key, legacy);
            await legacyFallback.removeItem(key).catch(() => undefined);
          } catch {
            // Keep legacy value if Keystore write fails so user is not locked out
          }
        }
        return legacy;
      });
    },
    setItem(key: string, value: string): Promise<void> {
      return serialize(key, async () => {
        try {
          await writeChunks(key, value);
          await legacyFallback.removeItem(key).catch(() => undefined);
        } catch {
          // Fallback only if Keystore is unavailable on an unsupported device
          await legacyFallback.setItem(key, value);
        }
      });
    },
    removeItem(key: string): Promise<void> {
      return serialize(key, async () => {
        await clearChunks(key);
        await legacyFallback.removeItem(key).catch(() => undefined);
      });
    },
  };
}
