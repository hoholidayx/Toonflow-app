export function installRandomUuid(cryptoApi: Crypto | undefined = globalThis.crypto) {
  if (!cryptoApi || typeof cryptoApi.randomUUID === "function"
    || typeof cryptoApi.getRandomValues !== "function") return;

  // Private LAN HTTP exposes getRandomValues, but not the secure-context UUID API.
  // Install before the app loads so lazy plugins use the same implementation.
  Object.defineProperty(cryptoApi, "randomUUID", {
    configurable: true,
    writable: true,
    value: (): ReturnType<Crypto["randomUUID"]> => {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },
  });
}

installRandomUuid();
