// Pharos sponsored transaction (type 0x53) codec + EIP-1559 signer.
// Implements pharos-proposal/proposals/sponsored_transaction.md (14-field payload).
import { bytesToHex, bigToBytes, bytesToBig, concat, hexToBytes, toBytes, eqBytes } from './bytes.mjs';
import { keccak256 } from './keccak.mjs';
import { rlpEncode, rlpDecode } from './rlp.mjs';
import { sign, recoverAddress, addressOf, N } from './secp256k1.mjs';

export const TX_TYPE = 0x53;
export const PAYER_AUTHORIZATION_MAGIC = 0x00;

const toBig = (v) => (typeof v === 'bigint' ? v : BigInt(v ?? 0));
const addrBytes = (a) => {
  const b = toBytes(a);
  if (b.length !== 20) throw new Error('address must be 20 bytes');
  return b;
};
const toBytesOrEmpty = (v) => (v === null || v === undefined || v === '' ? new Uint8Array(0) : toBytes(v));

function accessListToRlp(al = []) {
  return al.map((e) => [addrBytes(e.address), (e.storageKeys ?? []).map((k) => toBytes(k))]);
}

function normalize(f) {
  return {
    chainId: toBig(f.chainId),
    nonce: toBig(f.nonce),
    maxPriorityFeePerGas: toBig(f.maxPriorityFeePerGas),
    maxFeePerGas: toBig(f.maxFeePerGas),
    gasLimit: toBig(f.gasLimit),
    to: f.to ? addrBytes(f.to) : new Uint8Array(0),
    value: toBig(f.value),
    data: toBytesOrEmpty(f.data),
    accessList: f.accessList ?? [],
    payer: f.payer ? addrBytes(f.payer) : undefined,
    payerData: toBytesOrEmpty(f.payerData),
  };
}

function unsignedSponsoredList(n) {
  return [
    n.chainId,
    n.nonce,
    n.maxPriorityFeePerGas,
    n.maxFeePerGas,
    n.gasLimit,
    n.to,
    n.value,
    n.data,
    accessListToRlp(n.accessList),
    n.payer,
    n.payerData,
  ];
}

/** keccak256(TX_TYPE || rlp([chain_id ... payer, payer_data])) */
export function senderDigest(fields) {
  const n = normalize(fields);
  if (!n.payer) throw new Error('payer required');
  return keccak256(concat(Uint8Array.of(TX_TYPE), rlpEncode(unsignedSponsoredList(n))));
}

/** keccak256(TX_TYPE || 0x00 || rlp([chain_id, sender, nonce, max_priority, max_fee, gas_limit])) */
export function payerDigest(fields, sender) {
  const n = normalize(fields);
  return keccak256(
    concat(
      Uint8Array.of(TX_TYPE, PAYER_AUTHORIZATION_MAGIC),
      rlpEncode([n.chainId, addrBytes(sender), n.nonce, n.maxPriorityFeePerGas, n.maxFeePerGas, n.gasLimit]),
    ),
  );
}

/** payer_data for an empty-code (EOA) payer: r || s || y_parity (65 bytes, parity is 0/1). */
export function eoaPayerData(fields, senderAddress, payerKey) {
  const sig = sign(payerDigest(fields, senderAddress), payerKey);
  return concat(bigToBytes(sig.r, 32), bigToBytes(sig.s, 32), Uint8Array.of(sig.yParity));
}

/**
 * Sign a sponsored tx as `senderKey`.
 * fields.payerData may be given (contract payer: opaque bytes, empty for enrolled-sender policies),
 * or pass opts.payerKey to produce the EOA-payer signature automatically.
 * Returns { raw, hash, sender, payer, senderDigest }.
 */
export function signSponsored(fields, senderKey, opts = {}) {
  const senderAddress = addressOf(senderKey);
  let f = { ...fields };
  if (opts.payerKey) {
    f.payer = f.payer ?? addressOf(opts.payerKey);
    f.payerData = eoaPayerData(f, senderAddress, opts.payerKey);
  }
  const n = normalize(f);
  if (!n.payer) throw new Error('payer required');
  if (n.payer.every((x) => x === 0)) throw new Error('payer must be non-zero');
  const digest = keccak256(concat(Uint8Array.of(TX_TYPE), rlpEncode(unsignedSponsoredList(n))));
  const sig = sign(digest, senderKey);
  const raw = concat(Uint8Array.of(TX_TYPE), rlpEncode([...unsignedSponsoredList(n), sig.yParity, sig.r, sig.s]));
  return {
    raw: bytesToHex(raw),
    hash: bytesToHex(keccak256(raw)),
    sender: senderAddress,
    payer: bytesToHex(n.payer),
    senderDigest: bytesToHex(digest),
  };
}

/** Decode + verify a raw 0x53 transaction. Returns fields, recovered sender, digests, re-encoding check. */
export function decodeSponsored(rawHex) {
  const raw = toBytes(rawHex);
  if (raw[0] !== TX_TYPE) throw new Error(`not a 0x53 tx (type byte 0x${raw[0].toString(16)})`);
  const list = rlpDecode(raw.slice(1));
  if (!Array.isArray(list) || list.length !== 14) throw new Error(`payload must have exactly 14 fields, got ${list.length}`);
  const [chainId, nonce, mpf, mf, gas, to, value, data, accessList, payer, payerData, yp, r, s] = list;
  if (payer.length !== 20) throw new Error('payer must be 20 bytes');
  const fields = {
    chainId: bytesToBig(chainId),
    nonce: bytesToBig(nonce),
    maxPriorityFeePerGas: bytesToBig(mpf),
    maxFeePerGas: bytesToBig(mf),
    gasLimit: bytesToBig(gas),
    to: to.length ? bytesToHex(to) : null,
    value: bytesToBig(value),
    data: bytesToHex(data),
    accessList: accessList.map((e) => ({ address: bytesToHex(e[0]), storageKeys: e[1].map(bytesToHex) })),
    payer: bytesToHex(payer),
    payerData: bytesToHex(payerData),
  };
  const digest = senderDigest(fields);
  const sig = { yParity: Number(bytesToBig(yp)), r: bytesToBig(r), s: bytesToBig(s) };
  const sender = recoverAddress(digest, sig.r, sig.s, sig.yParity);
  const out = {
    fields,
    sender,
    senderDigest: bytesToHex(digest),
    signature: sig,
    hash: bytesToHex(keccak256(raw)),
    payerDigest: bytesToHex(payerDigest(fields, sender)),
  };
  if (payerData.length === 65) {
    // EOA-payer layout r || s || y_parity
    try {
      out.recoveredPayer = recoverAddress(
        hexToBytes(out.payerDigest),
        bytesToBig(payerData.slice(0, 32)),
        bytesToBig(payerData.slice(32, 64)),
        payerData[64],
      );
    } catch {
      /* contract-style payerData that merely happens to be 65 bytes */
    }
  }
  // canonical re-encoding must reproduce the input
  const again = signSponsoredFromParts(fields, sig);
  out.canonical = eqBytes(again, raw);
  return out;
}

function signSponsoredFromParts(fields, sig) {
  const n = normalize(fields);
  return concat(Uint8Array.of(TX_TYPE), rlpEncode([...unsignedSponsoredList(n), sig.yParity, sig.r, sig.s]));
}

// ---- plain EIP-1559 (type 0x02), used for self-paid direct calls (e.g. direct willPay) ----

export function signEip1559(fields, privKey) {
  const n = normalize(fields);
  const list = [
    n.chainId,
    n.nonce,
    n.maxPriorityFeePerGas,
    n.maxFeePerGas,
    n.gasLimit,
    n.to,
    n.value,
    n.data,
    accessListToRlp(n.accessList),
  ];
  const digest = keccak256(concat(Uint8Array.of(2), rlpEncode(list)));
  const sig = sign(digest, privKey);
  const raw = concat(Uint8Array.of(2), rlpEncode([...list, sig.yParity, sig.r, sig.s]));
  return { raw: bytesToHex(raw), hash: bytesToHex(keccak256(raw)), sender: addressOf(privKey) };
}

export { N as SECP256K1_N };
