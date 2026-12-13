// Read helpers for a deployed PolicySponsor (eth_call based).
import { encodeCall, encodePreview, decodeWords, wordToAddress } from './abi.mjs';
import { selector, keccak256Hex, utf8 } from './keccak.mjs';

// Must match `enum Reason` in src/PolicySponsor.sol (order matters).
export const REASONS = [
  'OK',
  'WRONG_CHAIN',
  'CALLER_NOT_SENDER',
  'BAD_CALL_COUNT',
  'VALUE_NOT_ALLOWED',
  'TARGET_SELECTOR_NOT_ALLOWED',
  'GAS_LIMIT_TOO_HIGH',
  'FEE_TOO_HIGH',
  'GLOBAL_BUDGET_EXHAUSTED',
  'SENDER_NOT_ENROLLED',
  'QUOTA_EXHAUSTED',
  'COOLDOWN_ACTIVE',
  'VOUCHER_MALFORMED',
  'VOUCHER_SENDER_MISMATCH',
  'VOUCHER_CALL_MISMATCH',
  'VOUCHER_GAS_EXCEEDED',
  'VOUCHER_EXPIRED',
  'VOUCHER_USED',
  'VOUCHER_BAD_SIGNATURE',
];

export const SPONSORED_TOPIC0 = keccak256Hex(utf8('Sponsored(address,address,bytes4,uint64,bool,uint64,uint256)'));

async function callWords(rpc, to, data) {
  const out = await rpc.ethCall({ to, data });
  return decodeWords(out);
}

export async function readAccount(rpc, sponsor, who) {
  const [enrolled, quota, lastUsed] = await callWords(rpc, sponsor, encodeCall('accounts(address)', [who]));
  return { enrolled: enrolled === 1n, quota, lastUsed };
}

export async function readLimits(rpc, sponsor) {
  const one = async (sig) => (await callWords(rpc, sponsor, encodeCall(sig)))[0];
  return {
    maxGasLimit: await one('maxGasLimit()'),
    maxFeePerGasCap: await one('maxFeePerGasCap()'),
    maxValue: await one('maxValue()'),
    cooldown: await one('cooldown()'),
    globalRemaining: await one('globalRemaining()'),
    voucherSigner: wordToAddress(await one('voucherSigner()')),
    owner: wordToAddress(await one('owner()')),
  };
}

export async function readGlobal(rpc, sponsor) {
  return (await callWords(rpc, sponsor, encodeCall('globalRemaining()')))[0];
}

export async function readAllowed(rpc, sponsor, target, sel) {
  const [v] = await callWords(rpc, sponsor, encodeCall('allowed(address,bytes4)', [target, sel]));
  return v === 1n;
}

export async function readVoucherUsed(rpc, sponsor, digest) {
  const [v] = await callWords(rpc, sponsor, encodeCall('voucherUsed(bytes32)', [digest]));
  return v === 1n;
}

/** Dry-run willPay as `caller` (defaults to ctx.sender). Returns the reason name. */
export async function preview(rpc, sponsor, ctx, caller = ctx.sender) {
  const out = await rpc.ethCall({ to: sponsor, data: encodePreview(ctx, caller), from: caller });
  const [r] = decodeWords(out);
  return REASONS[Number(r)] ?? `UNKNOWN(${r})`;
}

/** Number of Sponsored(...) events emitted by `sponsor` in a parsed receipt (authorization logs). */
export function sponsoredLogs(receipt, sponsor) {
  return (receipt?.logs ?? []).filter(
    (l) => l.address.toLowerCase() === sponsor.toLowerCase() && l.topics[0]?.toLowerCase() === SPONSORED_TOPIC0.toLowerCase(),
  );
}

export const selectors = {
  ping: selector('ping(uint256)'),
  pong: selector('pong(uint256)'),
};
