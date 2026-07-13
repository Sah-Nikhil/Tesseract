import { getRandomBytes } from 'expo-crypto';

// IMPLEMENTATION_PLAN.md: every Object id is UUIDv7 (sortable by creation time).
// `expo-crypto`'s `randomUUID()` is v4 only, so this hand-rolls v7 per RFC 9562 §5.2:
// 48-bit big-endian unix-ms timestamp, then version/variant bits, then random fill.
export function uuidv7(): string {
  const bytes = getRandomBytes(16);
  const now = Date.now();

  bytes[0] = (now / 2 ** 40) & 0xff;
  bytes[1] = (now / 2 ** 32) & 0xff;
  bytes[2] = (now / 2 ** 24) & 0xff;
  bytes[3] = (now / 2 ** 16) & 0xff;
  bytes[4] = (now / 2 ** 8) & 0xff;
  bytes[5] = now & 0xff;

  bytes[6] = 0x70 | (bytes[6] & 0x0f); // version 7
  bytes[8] = 0x80 | (bytes[8] & 0x3f); // variant 10

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
