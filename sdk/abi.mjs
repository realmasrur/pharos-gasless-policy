// Minimal ABI encoder/decoder helpers (enough for PaymentContext, vouchers and simple getters).
// Type strings: uint<N>, int not supported, address, bool, bytes, bytes<N>, string, T[], (T1,T2,...).
import { bigToBytes, bytesToBig, concat, hexToBytes, toBytes, bytesToHex } from './bytes.mjs';
import { selector, utf8 } from './keccak.mjs';

function splitTop(s) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

export function parseType(s) {
  if (s.endsWith('[]')) return { k: 'array', e: parseType(s.slice(0, -2)) };
  if (s.startsWith('(')) return { k: 'tuple', c: splitTop(s.slice(1, -1)).map(parseType) };
  if (s === 'bytes') return { k: 'bytes' };
  if (s === 'string') return { k: 'string' };
  if (s === 'address') return { k: 'address' };
  if (s === 'bool') return { k: 'bool' };
  let m = /^uint(\d+)$/.exec(s);
  if (m) return { k: 'uint' };
  m = /^bytes(\d+)$/.exec(s);
  if (m) return { k: 'bytesN', n: Number(m[1]) };
  throw new Error(`unsupported ABI type: ${s}`);
}

const isDyn = (t) =>
  t.k === 'bytes' || t.k === 'string' || t.k === 'array' || (t.k === 'tuple' && t.c.some(isDyn));
const staticSize = (t) => (t.k === 'tuple' ? t.c.reduce((n, c) => n + staticSize(c), 0) : 32);

const word = (n) => bigToBytes(BigInt(n), 32);
const padRight = (b) => concat(b, new Uint8Array((32 - (b.length % 32)) % 32));

function encSeq(types, values) {
  if (types.length !== values.length) throw new Error('ABI: arity mismatch');
  const headLen = types.reduce((n, t) => n + (isDyn(t) ? 32 : staticSize(t)), 0);
  const heads = [];
  const tails = [];
  let tailLen = 0;
  types.forEach((t, i) => {
    if (isDyn(t)) {
      heads.push(word(headLen + tailLen));
      const tail = enc(t, values[i]);
      tails.push(tail);
      tailLen += tail.length;
    } else heads.push(enc(t, values[i]));
  });
  return concat(...heads, ...tails);
}

function enc(t, v) {
  switch (t.k) {
    case 'uint':
      return word(BigInt(v));
    case 'bool':
      return word(v ? 1 : 0);
    case 'address': {
      const b = toBytes(v);
      if (b.length !== 20) throw new Error('ABI: address must be 20 bytes');
      return concat(new Uint8Array(12), b);
    }
    case 'bytesN': {
      const b = toBytes(v);
      if (b.length !== t.n) throw new Error(`ABI: bytes${t.n} length mismatch`);
      return concat(b, new Uint8Array(32 - t.n));
    }
    case 'bytes': {
      const b = toBytes(v);
      return concat(word(b.length), padRight(b));
    }
    case 'string': {
      const b = typeof v === 'string' ? utf8(v) : v;
      return concat(word(b.length), padRight(b));
    }
    case 'array':
      return concat(word(v.length), encSeq(v.map(() => t.e), v));
    case 'tuple':
      return encSeq(t.c, v);
    default:
      throw new Error('ABI: bad type');
  }
}

/** encodeParams(['uint256','address'], [1n, '0x..']) -> Uint8Array */
export function encodeParams(typeStrings, values) {
  return encSeq(typeStrings.map(parseType), values);
}

/** encodeCall('ping(uint256)', [1n]) -> 0x hex calldata */
export function encodeCall(signature, args = []) {
  const inner = signature.slice(signature.indexOf('(') + 1, -1);
  const types = splitTop(inner);
  return bytesToHex(concat(hexToBytes(selector(signature)), encodeParams(types, args)));
}

/** Split return data into 32-byte words as bigint (for simple static getters). */
export function decodeWords(hex) {
  const b = toBytes(hex);
  const out = [];
  for (let i = 0; i + 32 <= b.length; i += 32) out.push(bytesToBig(b.slice(i, i + 32)));
  return out;
}

export const wordToAddress = (w) => '0x' + w.toString(16).padStart(40, '0');

// ---- PaymentContext / Call (the protocol's 8-field willPay argument) ----

export const PAYMENT_CONTEXT_TYPE =
  '(uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes)';
export const WILLPAY_SIGNATURE = `willPay(${PAYMENT_CONTEXT_TYPE})`;

/** ctx: { chainId, sender, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas, calls:[{to,value,data}], payerData } */
export function encodeWillPay(ctx) {
  const tuple = [
    ctx.chainId,
    ctx.sender,
    ctx.nonce,
    ctx.gasLimit,
    ctx.maxFeePerGas,
    ctx.maxPriorityFeePerGas,
    ctx.calls.map((c) => [c.to, c.value, c.data]),
    ctx.payerData ?? '0x',
  ];
  const sel = hexToBytes(selector(WILLPAY_SIGNATURE));
  // one dynamic tuple argument -> head is a single offset word (0x20)
  return bytesToHex(concat(sel, encodeParams([PAYMENT_CONTEXT_TYPE], [tuple])));
}

export function encodePreview(ctx, caller) {
  const tuple = [
    ctx.chainId,
    ctx.sender,
    ctx.nonce,
    ctx.gasLimit,
    ctx.maxFeePerGas,
    ctx.maxPriorityFeePerGas,
    ctx.calls.map((c) => [c.to, c.value, c.data]),
    ctx.payerData ?? '0x',
  ];
  return encodeCallRaw(`preview(${PAYMENT_CONTEXT_TYPE},address)`, [tuple, caller]);
}

function encodeCallRaw(signature, args) {
  const inner = signature.slice(signature.indexOf('(') + 1, -1);
  return bytesToHex(concat(hexToBytes(selector(signature)), encodeParams(splitTop(inner), args)));
}

// ---- decoding (used by tests and the offline mock node) ----

function decSeq(types, b, base) {
  let off = base;
  const out = [];
  for (const t of types) {
    if (isDyn(t)) {
      const rel = Number(bytesToBig(b.slice(off, off + 32)));
      out.push(dec(t, b, base + rel));
      off += 32;
    } else {
      out.push(dec(t, b, off));
      off += staticSize(t);
    }
  }
  return out;
}

function dec(t, b, pos) {
  switch (t.k) {
    case 'uint':
      return bytesToBig(b.slice(pos, pos + 32));
    case 'bool':
      return bytesToBig(b.slice(pos, pos + 32)) !== 0n;
    case 'address':
      return bytesToHex(b.slice(pos + 12, pos + 32));
    case 'bytesN':
      return bytesToHex(b.slice(pos, pos + t.n));
    case 'bytes': {
      const len = Number(bytesToBig(b.slice(pos, pos + 32)));
      return bytesToHex(b.slice(pos + 32, pos + 32 + len));
    }
    case 'string': {
      const len = Number(bytesToBig(b.slice(pos, pos + 32)));
      return new TextDecoder().decode(b.slice(pos + 32, pos + 32 + len));
    }
    case 'array': {
      const len = Number(bytesToBig(b.slice(pos, pos + 32)));
      return decSeq(Array.from({ length: len }, () => t.e), b, pos + 32);
    }
    case 'tuple':
      return decSeq(t.c, b, pos);
    default:
      throw new Error('ABI: bad type');
  }
}

/** decodeParams(['uint256','address'], bytesOrHex) -> [bigint, '0x..'] (tuples as arrays) */
export function decodeParams(typeStrings, data) {
  return decSeq(typeStrings.map(parseType), toBytes(data), 0);
}

/** Decode a PaymentContext tuple (as returned by decodeParams) into the object form used elsewhere. */
export function paymentContextFromTuple(t) {
  return {
    chainId: t[0],
    sender: t[1],
    nonce: t[2],
    gasLimit: t[3],
    maxFeePerGas: t[4],
    maxPriorityFeePerGas: t[5],
    calls: t[6].map((c) => ({ to: c[0], value: c[1], data: c[2] })),
    payerData: t[7],
  };
}
