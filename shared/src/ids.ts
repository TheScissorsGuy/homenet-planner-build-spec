/**
 * Monotonic UUIDv7 generator (RFC 9562, method 1: 12-bit counter in rand_a).
 * Time-ordered IDs sort by creation time, which keeps audit logs and branch change sets in
 * order — even for many rows written in the same millisecond — and makes IDs safe to merge
 * across plan branches, catalog packs and sites.
 */
let lastMs = 0;
let seq = 0;

export function uuidv7(now: number = Date.now()): string {
  let ms = now;
  if (ms <= lastMs) {
    ms = lastMs;
    seq++;
    if (seq > 0xfff) {
      ms++; // counter exhausted: borrow the next millisecond
      seq = 0;
    }
  } else {
    seq = Math.floor(Math.random() * 0x400); // random start, leaves headroom to count up
  }
  lastMs = ms;

  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let ts = ms;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ts % 256;
    ts = Math.floor(ts / 256);
  }
  bytes[6] = 0x70 | ((seq >> 8) & 0x0f); // version 7 + counter high bits
  bytes[7] = seq & 0xff; // counter low bits
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const nowIso = (): string => new Date().toISOString();
