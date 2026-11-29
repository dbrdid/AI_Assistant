// Backwards-compatible chunked SecureStore adapter for Supabase auth sessions.
// - Splits payloads > 1800 chars across indexed SecureStore keys (Android/iOS Keystore/Keychain limit ~2048B).
// - On first read after upgrade, transparently migrates any legacy plaintext AsyncStorage session into SecureStore
//   and deletes the AsyncStorage copy, preserving login continuity with zero user disruption.

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const DEFAULT_CHUNK_SIZE = 1800;

export function safeSecureKey(raw: string): string {
  // expo-secure-store only allows [A-Za-z0-9._-]
  return 'atria_auth_' + String(raw).replace(/[^A-Za-z0-9._-]/g, '_');
}

export function createChunkedSecureStorage(
  secure: {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<void>;
    deleteItemAsync(key: string): Promise<void>;
  },
  legacyFallback: KeyValueStore,
  chunkSize = DEFAULT_CHUNK_SIZE,
): KeyValueStore {
  const countKey = (k: string) => `${safeSecureKey(k)}__n`;
  const partKey = (k: string, i: number) => `${safeSecureKey(k)}__${i}`;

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
    const chunks: string[] = [];
    for (let offset = 0; offset < value.length; offset += chunkSize) {
      chunks.push(value.slice(offset, offset + chunkSize));
    }
    for (let i = 0; i < chunks.length; i++) {
      await secure.setItemAsync(partKey(key, i), chunks[i]);
    }
    await secure.setItemAsync(countKey(key), String(chunks.length));
    for (let i = chunks.length; i < prevCount; i++) {
      await secure.deleteItemAsync(partKey(key, i)).catch(() => undefined);
    }
  }

  return {
    async getItem(key: string): Promise<string | null> {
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
    },
    async setItem(key: string, value: string): Promise<void> {
      try {
        await writeChunks(key, value);
        await legacyFallback.removeItem(key).catch(() => undefined);
      } catch {
        // Fallback only if Keystore is unavailable on an unsupported device
        await legacyFallback.setItem(key, value);
      }
    },
    async removeItem(key: string): Promise<void> {
      await clearChunks(key);
      await legacyFallback.removeItem(key).catch(() => undefined);
    },
  };
}
