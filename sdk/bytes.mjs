// Small byte/hex helpers. Zero dependencies.

export function hexToBytes(hex) {
  let h = String(hex).trim();
  if (h.startsWith('0x') || h.startsWith('0X')) h = h.slice(2);
  if (h.length % 2) h = '0' + h;
  if (!/^[0-9a-fA-F]*$/.test(h)) throw new Error(`invalid hex: ${hex}`);
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(b) {
  let s = '0x';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

export function concat(...arrs) {
  const len = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

export function bigToBytes(n, len) {
  if (n < 0n) throw new Error('negative');
  let h = n.toString(16);
  if (h.length % 2) h = '0' + h;
  let b = hexToBytes(h);
  if (len !== undefined) {
    if (b.length > len) throw new Error('integer too large');
    b = concat(new Uint8Array(len - b.length), b);
  }
  return b;
}

/** minimal big-endian bytes (empty for 0) – the RLP scalar encoding */
export function bigToMinBytes(n) {
  if (n === 0n) return new Uint8Array(0);
  return bigToBytes(n);
}

export function bytesToBig(b) {
  if (b.length === 0) return 0n;
  return BigInt(bytesToHex(b));
}

export function eqBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function toBytes(x) {
  if (x instanceof Uint8Array) return x;
  if (typeof x === 'string') return hexToBytes(x);
  throw new Error('expected bytes or hex string');
}
