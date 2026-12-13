// Shared helpers for the CLI scripts. Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { Rpc, parseReceipt, sleep } from '../sdk/rpc.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { signSponsored, signEip1559 } from '../sdk/tx.mjs';

export const DEFAULT_CHAIN_ID = 688689n; // Pharos Atlantic Testnet
export const OFFICIAL_RPC = 'https://atlantic.dplabs-internal.com';

// ------------------------------------------------------------------ env / args

export function loadEnv(file = '.env') {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`missing env var ${name} (see .env.example)`);
  return v;
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

export function makeRpc() {
  const url = process.env.RPC_URL || OFFICIAL_RPC;
  // public RPC: ~500 req / 5 min  => pace at ~0.7s unless the user brought their own endpoint
  const minIntervalMs = Number(process.env.RPC_MIN_INTERVAL_MS ?? (url === OFFICIAL_RPC ? 700 : 0));
  return new Rpc(url, { minIntervalMs });
}

export function keyFor(name) {
  const k = process.env[`KEY_${name.toUpperCase()}`];
  if (!k) throw new Error(`missing KEY_${name.toUpperCase()} in env/.env`);
  return k.startsWith('0x') ? k : '0x' + k;
}

export const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-4)}` : String(a));
export const fmtGwei = (w) => (w === null || w === undefined ? 'n/a' : `${Number(w) / 1e9} gwei`);
export const fmtPhrs = (w) => `${(Number(w) / 1e18).toFixed(8)} PHRS`;

// ------------------------------------------------------------------ evidence

export function jsonSafe(x) {
  return JSON.parse(JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(jsonSafe(obj), null, 2) + '\n');
}

export function appendRecord(file, rec) {
  let arr = [];
  if (fs.existsSync(file)) arr = JSON.parse(fs.readFileSync(file, 'utf8'));
  arr.push(jsonSafe(rec));
  writeJson(file, arr);
}

// ------------------------------------------------------------------ fees

export async function defaultFees(rpc) {
  if (process.env.MAX_FEE_PER_GAS) {
    const maxFee = BigInt(process.env.MAX_FEE_PER_GAS);
    const prio = process.env.PRIORITY_FEE_PER_GAS ? BigInt(process.env.PRIORITY_FEE_PER_GAS) : maxFee < 1_000_000_000n ? maxFee : 1_000_000_000n;
    return { maxFeePerGas: maxFee, maxPriorityFeePerGas: prio };
  }
  const gp = await rpc.gasPrice();
  const prio = process.env.PRIORITY_FEE_PER_GAS ? BigInt(process.env.PRIORITY_FEE_PER_GAS) : gp < 1_000_000_000n ? gp : 1_000_000_000n;
  // NOTE: the payer's vault `max_gasprice` caps max_fee_per_gas at admission. Keep this tight;
  // override with MAX_FEE_PER_GAS if the base fee moves.
  return { maxFeePerGas: gp, maxPriorityFeePerGas: prio };
}

// ------------------------------------------------------------------ attribution

/**
 * Decide who paid for gas from balances.
 * senderDelta = balanceBefore - balanceAfter for the tx sender, measured around the tx's block.
 */
export function attribute({ status, value, gasUsed, effectiveGasPrice, senderBefore, senderAfter }) {
  const valueMoved = status === 1 ? value : 0n;
  const senderDelta = senderBefore - senderAfter;
  const fee = effectiveGasPrice === null || effectiveGasPrice === undefined ? null : gasUsed * effectiveGasPrice;
  let payer = 'unclear';
  if (senderDelta === valueMoved) payer = 'payer (sponsor vault)';
  else if (fee !== null && senderDelta === valueMoved + fee) payer = 'sender';
  else if (senderDelta > valueMoved) payer = 'sender (charged, amount differs from gasUsed*price)';
  return { senderDelta, valueMoved, fee, gasPaidBySender: payer.startsWith('sender'), paidBy: payer };
}

async function balancePair(rpc, addr, receipt) {
  // Prefer block N-1 vs N so unrelated activity in other blocks cannot pollute the comparison.
  if (receipt) {
    try {
      const n = receipt.blockNumber;
      const before = await rpc.getBalance(addr, n - 1n);
      const after = await rpc.getBalance(addr, n);
      return { before, after, mode: `block ${n - 1n} -> ${n}` };
    } catch {
      /* node without historical state: fall through */
    }
  }
  return null;
}

// ------------------------------------------------------------------ submit

/**
 * Sign + broadcast one tx and collect everything needed as evidence.
 * kind: 'sponsored' (0x53, payer = params.payer, payerData = params.payerData) | 'eip1559'
 */
export async function submit(rpc, p) {
  const sender = addressOf(p.senderKey);
  const chainId = p.chainId ?? (await rpc.chainId());
  const fees = p.fees ?? (await defaultFees(rpc));
  const nonce = p.nonce ?? (await rpc.getNonce(sender, 'latest'));
  const value = BigInt(p.value ?? 0);
  const fields = {
    chainId,
    nonce,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    maxFeePerGas: fees.maxFeePerGas,
    gasLimit: BigInt(p.gasLimit),
    to: p.to,
    value,
    data: p.data ?? '0x',
    accessList: [],
  };
  const kind = p.kind ?? 'sponsored';
  const signed =
    kind === 'sponsored'
      ? signSponsored({ ...fields, payer: p.payer, payerData: p.payerData ?? '0x' }, p.senderKey)
      : signEip1559(fields, p.senderKey);

  const rec = {
    label: p.label,
    kind,
    sender,
    payer: kind === 'sponsored' ? p.payer : sender,
    to: p.to,
    value,
    nonce,
    gasLimit: fields.gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    hash: signed.hash,
    payerDataBytes: kind === 'sponsored' ? ((p.payerData ?? '0x').length - 2) / 2 : 0,
    sentAt: new Date().toISOString(),
  };
  rec.senderBalanceBeforeSend = await rpc.getBalance(sender, 'latest');

  try {
    const returned = await rpc.sendRaw(signed.raw);
    rec.accepted = true;
    rec.rpcReturnedHash = returned;
  } catch (e) {
    rec.accepted = false;
    rec.rejection = { stage: 'eth_sendRawTransaction', code: e.code, message: e.message };
    rec.outcome = 'REJECTED_AT_RPC';
    return rec;
  }

  const raw = await rpc.waitReceipt(signed.hash, p.waitMs ?? Number(process.env.WAIT_SECONDS ?? 45) * 1000);
  const receipt = parseReceipt(raw);
  if (!receipt) {
    rec.outcome = 'NOT_INCLUDED';
    rec.note = `no receipt within wait window; if the node accepted it, it may still be pending - recheck: ${signed.hash}`;
    return rec;
  }
  rec.receipt = receipt;
  rec.outcome = receipt.status === 1 ? 'INCLUDED_SUCCESS' : 'INCLUDED_REVERTED';

  const pair = await balancePair(rpc, sender, receipt);
  const senderBefore = pair ? pair.before : rec.senderBalanceBeforeSend;
  const senderAfter = pair ? pair.after : await rpc.getBalance(sender, 'latest');
  rec.balances = { sender: { before: senderBefore, after: senderAfter, measuredAs: pair ? pair.mode : 'latest before send -> latest after (approximate)' } };

  let eff = receipt.effectiveGasPrice;
  if (eff === null || eff === undefined) {
    const t = await rpc.getTx(signed.hash).catch(() => null);
    if (t?.gasPrice) eff = BigInt(t.gasPrice); // receipts on some nodes omit effectiveGasPrice
  }
  rec.effectiveGasPriceUsed = eff;
  rec.attribution = attribute({ status: receipt.status, value, gasUsed: receipt.gasUsed, effectiveGasPrice: eff, senderBefore, senderAfter });
  return rec;
}

export function describe(rec) {
  const lines = [`${rec.label ?? rec.hash}`, `  tx      ${rec.hash}`, `  kind    ${rec.kind}  sender ${short(rec.sender)}  payer ${short(rec.payer)}`, `  outcome ${rec.outcome}`];
  if (rec.rejection) lines.push(`  reason  ${rec.rejection.message} (code ${rec.rejection.code})`);
  if (rec.receipt) {
    lines.push(`  block   ${rec.receipt.blockNumber} idx ${rec.receipt.transactionIndex}  status ${rec.receipt.status}  gasUsed ${rec.receipt.gasUsed}  effGasPrice ${fmtGwei(rec.receipt.effectiveGasPrice)}`);
    const a = rec.attribution;
    lines.push(`  sender balance delta ${a.senderDelta} wei (value moved ${a.valueMoved}, fee ${a.fee})  =>  gas paid by: ${a.paidBy}`);
  }
  if (rec.note) lines.push(`  note    ${rec.note}`);
  return lines.join('\n');
}

export { sleep };
