// Pure-JS Keccak-256 (the Ethereum variant: 0x01 padding, NOT NIST SHA3-256). Zero dependencies.
import { toBytes, bytesToHex } from './bytes.mjs';

const MASK = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK);

// Round constants from the LFSR defined in FIPS-202.
function rcBit(t) {
  let R = 1;
  for (let i = 1; i <= t % 255; i++) {
    R <<= 1;
    if (R & 0x100) R ^= 0x171;
  }
  return R & 1;
}
const RC = [];
for (let ir = 0; ir < 24; ir++) {
  let c = 0n;
  for (let j = 0; j <= 6; j++) if (rcBit(j + 7 * ir)) c |= 1n << BigInt((1 << j) - 1);
  RC.push(c);
}

// Rotation offsets r[x][y]
const ROT = Array.from({ length: 5 }, () => new Array(5).fill(0));
{
  let x = 1,
    y = 0;
  for (let t = 0; t < 24; t++) {
    ROT[x][y] = (((t + 1) * (t + 2)) / 2) % 64;
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
}

function keccakF(A) {
  const C = new Array(5);
  const B = new Array(25);
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 5; x++) C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20];
    for (let x = 0; x < 5; x++) {
      const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) A[x + 5 * y] ^= D;
    }
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], ROT[x][y]);
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++)
        A[x + 5 * y] = B[x + 5 * y] ^ (~B[((x + 1) % 5) + 5 * y] & MASK & B[((x + 2) % 5) + 5 * y]);
    A[0] ^= RC[round];
  }
}

const RATE = 136; // bytes, for 256-bit output

export function keccak256(input) {
  const data = toBytes(input);
  const padLen = RATE - (data.length % RATE);
  const msg = new Uint8Array(data.length + padLen);
  msg.set(data);
  msg[data.length] ^= 0x01;
  msg[msg.length - 1] ^= 0x80;

  const A = new Array(25).fill(0n);
  for (let off = 0; off < msg.length; off += RATE) {
    for (let lane = 0; lane < RATE / 8; lane++) {
      let v = 0n;
      for (let b = 7; b >= 0; b--) v = (v << 8n) | BigInt(msg[off + lane * 8 + b]);
      A[lane] ^= v;
    }
    keccakF(A);
  }
  const out = new Uint8Array(32);
  for (let lane = 0; lane < 4; lane++) {
    let v = A[lane];
    for (let b = 0; b < 8; b++) {
      out[lane * 8 + b] = Number(v & 0xffn);
      v >>= 8n;
    }
  }
  return out;
}

export const keccak256Hex = (input) => bytesToHex(keccak256(input));

export function utf8(s) {
  return new TextEncoder().encode(s);
}

export function selector(signature) {
  return bytesToHex(keccak256(utf8(signature)).slice(0, 4));
}
