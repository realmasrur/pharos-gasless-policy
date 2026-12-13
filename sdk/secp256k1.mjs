// Minimal secp256k1 (sign with RFC 6979, recover, address). BigInt affine math: slow but tiny and
// dependency-free, which is fine for signing a handful of transactions. Not constant-time:
// use it for testnet tooling, not for production key custody.
import { createHmac } from 'node:crypto';
import { bigToBytes, bytesToBig, concat, hexToBytes, toBytes, bytesToHex } from './bytes.mjs';
import { keccak256 } from './keccak.mjs';

export const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
export const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;
const HALF_N = N >> 1n;

const mod = (a, m = P) => ((a % m) + m) % m;

function inv(a, m = P) {
  let [lo, hi] = [mod(a, m), m];
  let [x0, x1] = [1n, 0n];
  while (lo > 1n) {
    const q = hi / lo;
    [hi, lo] = [lo, hi - q * lo];
    [x1, x0] = [x0, x1 - q * x0];
  }
  return mod(x0, m);
}

function pow(b, e, m) {
  let r = 1n;
  b = mod(b, m);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}

// Points are [x, y] or null (infinity)
const G = [GX, GY];

function add(p, q) {
  if (!p) return q;
  if (!q) return p;
  const [x1, y1] = p;
  const [x2, y2] = q;
  if (x1 === x2) {
    if (mod(y1 + y2) === 0n) return null;
    const l = mod(3n * x1 * x1 * inv(2n * y1));
    const x3 = mod(l * l - 2n * x1);
    return [x3, mod(l * (x1 - x3) - y1)];
  }
  const l = mod((y2 - y1) * inv(x2 - x1));
  const x3 = mod(l * l - x1 - x2);
  return [x3, mod(l * (x1 - x3) - y1)];
}

function mul(p, k) {
  let r = null;
  let a = p;
  k = mod(k, N);
  while (k > 0n) {
    if (k & 1n) r = add(r, a);
    a = add(a, a);
    k >>= 1n;
  }
  return r;
}

function hmac(key, ...parts) {
  const h = createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

// RFC 6979 deterministic nonce (HMAC-SHA256), q has 256 bits so bits2int is the identity.
function rfc6979(priv, hash) {
  const x = bigToBytes(priv, 32);
  const h1 = bigToBytes(bytesToBig(hash) % N, 32);
  let V = new Uint8Array(32).fill(1);
  let K = new Uint8Array(32);
  K = hmac(K, V, Uint8Array.of(0), x, h1);
  V = hmac(K, V);
  K = hmac(K, V, Uint8Array.of(1), x, h1);
  V = hmac(K, V);
  for (;;) {
    V = hmac(K, V);
    const k = bytesToBig(V);
    if (k >= 1n && k < N) return k;
    K = hmac(K, V, Uint8Array.of(0));
    V = hmac(K, V);
  }
}

export function parsePrivateKey(k) {
  const b = toBytes(k);
  if (b.length !== 32) throw new Error('private key must be 32 bytes');
  const d = bytesToBig(b);
  if (d < 1n || d >= N) throw new Error('private key out of range');
  return d;
}

export function publicKey(priv) {
  const d = typeof priv === 'bigint' ? priv : parsePrivateKey(priv);
  return mul(G, d); // [x, y]
}

export function pubToAddress(pt) {
  const raw = concat(bigToBytes(pt[0], 32), bigToBytes(pt[1], 32));
  return bytesToHex(keccak256(raw).slice(12));
}

export function addressOf(privKey) {
  return pubToAddress(publicKey(privKey));
}

/** Sign a 32-byte digest. Returns { r, s, yParity } (low-s, EIP-2). r/s are bigint. */
export function sign(hash, privKey) {
  const z = bytesToBig(toBytes(hash));
  const d = typeof privKey === 'bigint' ? privKey : parsePrivateKey(privKey);
  const h = toBytes(hash);
  if (h.length !== 32) throw new Error('digest must be 32 bytes');
  const k = rfc6979(d, h);
  const R = mul(G, k);
  const r = mod(R[0], N);
  let s = mod(inv(k, N) * (z + r * d), N);
  let yParity = Number(R[1] & 1n) | (R[0] >= N ? 2 : 0);
  if (s > HALF_N) {
    s = N - s;
    yParity ^= 1;
  }
  if (r === 0n || s === 0n) throw new Error('bad signature, retry');
  return { r, s, yParity: yParity & 1 };
}

/** Recover the public key point from a digest + signature. */
export function recover(hash, r, s, yParity) {
  if (r <= 0n || r >= N || s <= 0n || s >= N) throw new Error('signature out of range');
  if (s > HALF_N) throw new Error('high-s signature (EIP-2)');
  const z = bytesToBig(toBytes(hash));
  const y2 = mod(pow(r, 3n, P) + 7n);
  let y = pow(y2, (P + 1n) / 4n, P);
  if (mod(y * y) !== y2) throw new Error('r is not on the curve');
  if (Number(y & 1n) !== (yParity & 1)) y = P - y;
  const R = [r, y];
  const rInv = inv(r, N);
  const sR = mul(R, s);
  const zG = mul(G, mod(-z, N));
  const Q = mul(add(sR, zG), rInv);
  if (!Q) throw new Error('recovery failed');
  return Q;
}

export function recoverAddress(hash, r, s, yParity) {
  return pubToAddress(recover(hash, r, s, yParity));
}

/** 65-byte r||s||v with v = 27/28, as used by ecrecover / EIP-712 signatures */
export function signatureBytes65(sig, vOffset = 27) {
  return concat(bigToBytes(sig.r, 32), bigToBytes(sig.s, 32), Uint8Array.of(sig.yParity + vOffset));
}
