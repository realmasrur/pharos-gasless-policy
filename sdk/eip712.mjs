// Generic EIP-712 hashing (atomic types, string/bytes, nested structs, arrays). Zero dependencies.
import { bigToBytes, concat, hexToBytes, toBytes, bytesToHex } from './bytes.mjs';
import { keccak256, utf8 } from './keccak.mjs';

const baseName = (t) => t.replace(/\[\d*\]$/, '');

function deps(primary, types, found = new Set()) {
  const name = baseName(primary);
  if (found.has(name) || !types[name]) return found;
  found.add(name);
  for (const f of types[name]) deps(f.type, types, found);
  return found;
}

export function encodeType(primary, types) {
  const all = [...deps(primary, types)].filter((n) => n !== primary).sort();
  return [primary, ...all].map((n) => `${n}(${types[n].map((f) => `${f.type} ${f.name}`).join(',')})`).join('');
}

export const typeHash = (primary, types) => keccak256(utf8(encodeType(primary, types)));

function encodeValue(type, value, types) {
  if (type.endsWith(']')) {
    const inner = type.replace(/\[\d*\]$/, '');
    return keccak256(concat(...value.map((v) => encodeValue(inner, v, types))));
  }
  if (types[type]) return hashStruct(type, value, types);
  if (type === 'string') return keccak256(typeof value === 'string' ? utf8(value) : value);
  if (type === 'bytes') return keccak256(toBytes(value));
  if (type === 'address') return concat(new Uint8Array(12), toBytes(value));
  if (type === 'bool') return bigToBytes(value ? 1n : 0n, 32);
  let m = /^uint(\d+)$/.exec(type);
  if (m) return bigToBytes(BigInt(value), 32);
  m = /^bytes(\d+)$/.exec(type);
  if (m) {
    const b = toBytes(value);
    if (b.length !== Number(m[1])) throw new Error(`${type} length mismatch`);
    return concat(b, new Uint8Array(32 - b.length));
  }
  throw new Error(`unsupported EIP-712 type ${type}`);
}

export function hashStruct(primary, message, types) {
  const parts = [typeHash(primary, types)];
  for (const f of types[primary]) parts.push(encodeValue(f.type, message[f.name], types));
  return keccak256(concat(...parts));
}

const DOMAIN_FIELDS = {
  name: 'string',
  version: 'string',
  chainId: 'uint256',
  verifyingContract: 'address',
  salt: 'bytes32',
};

export function domainSeparator(domain) {
  const fields = Object.keys(DOMAIN_FIELDS)
    .filter((k) => domain[k] !== undefined)
    .map((k) => ({ name: k, type: DOMAIN_FIELDS[k] }));
  return hashStruct('EIP712Domain', domain, { EIP712Domain: fields });
}

/** @returns Uint8Array digest = keccak256(0x1901 || domainSeparator || hashStruct(message)) */
export function typedDataDigest({ domain, types, primaryType, message }) {
  return keccak256(concat(Uint8Array.of(0x19, 0x01), domainSeparator(domain), hashStruct(primaryType, message, types)));
}
