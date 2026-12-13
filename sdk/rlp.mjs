// Minimal RLP. Items are Uint8Array | bigint | number | hex string | nested arrays.
// Integers are encoded as minimal big-endian scalars (0 -> empty string), strings must be 0x-hex.
import { bigToMinBytes, concat, hexToBytes } from './bytes.mjs';

function lenPrefix(len, offset) {
  if (len < 56) return Uint8Array.of(offset + len);
  const lb = bigToMinBytes(BigInt(len));
  return concat(Uint8Array.of(offset + 55 + lb.length), lb);
}

function norm(item) {
  if (item instanceof Uint8Array) return item;
  if (typeof item === 'bigint') return bigToMinBytes(item);
  if (typeof item === 'number') return bigToMinBytes(BigInt(item));
  if (typeof item === 'string') return hexToBytes(item);
  throw new Error('unsupported RLP item');
}

export function rlpEncode(item) {
  if (Array.isArray(item)) {
    const body = concat(...item.map(rlpEncode));
    return concat(lenPrefix(body.length, 0xc0), body);
  }
  const b = norm(item);
  if (b.length === 1 && b[0] < 0x80) return b;
  return concat(lenPrefix(b.length, 0x80), b);
}

/** Decode into nested arrays of Uint8Array. Throws on trailing bytes / truncation. */
export function rlpDecode(input) {
  const [item, used] = decodeAt(input, 0);
  if (used !== input.length) throw new Error('RLP: trailing bytes');
  return item;
}

function readLen(b, pos, n) {
  if (pos + n > b.length) throw new Error('RLP: truncated length');
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 256 + b[pos + i];
  return v;
}

function decodeAt(b, pos) {
  if (pos >= b.length) throw new Error('RLP: out of range');
  const p = b[pos];
  if (p < 0x80) return [b.slice(pos, pos + 1), pos + 1];
  if (p <= 0xb7) {
    const len = p - 0x80;
    if (pos + 1 + len > b.length) throw new Error('RLP: truncated string');
    return [b.slice(pos + 1, pos + 1 + len), pos + 1 + len];
  }
  if (p <= 0xbf) {
    const ll = p - 0xb7;
    const len = readLen(b, pos + 1, ll);
    const start = pos + 1 + ll;
    if (start + len > b.length) throw new Error('RLP: truncated string');
    return [b.slice(start, start + len), start + len];
  }
  let len;
  let start;
  if (p <= 0xf7) {
    len = p - 0xc0;
    start = pos + 1;
  } else {
    const ll = p - 0xf7;
    len = readLen(b, pos + 1, ll);
    start = pos + 1 + ll;
  }
  const end = start + len;
  if (end > b.length) throw new Error('RLP: truncated list');
  const items = [];
  let cur = start;
  while (cur < end) {
    const [it, next] = decodeAt(b, cur);
    items.push(it);
    cur = next;
  }
  if (cur !== end) throw new Error('RLP: list overrun');
  return [items, end];
}
