// Evidence for YOUR PolicySponsor that needs NO funded vault.
//
//   node scripts/policy-evidence.mjs preview   read-only: reproducible policy decisions (eth_call) -> evidence/policy-preview.*
//   node scripts/policy-evidence.mjs onchain   self-paid direct willPay txs from A/B/C            -> evidence/policy-onchain.*
//
// preview: inputs -> decision -> reason, with the block height, nothing is sent.
// onchain: anyone may call willPay directly (the policy requires msg.sender == ctx.sender). Valid calls consume quota and
//          emit Sponsored; invalid calls revert (included with status 0, the SENDER pays gas) and move no quota.
//          These are real receipts for the same checks the sponsored path applies. `onchain` spends 1 quota each for A and B
//          (re-enroll with: node scripts/admin.mjs enroll --quota 3).
import fs from 'node:fs';
import { loadEnv, makeRpc, keyFor, need, submit, describe, writeJson, defaultFees, jsonSafe, short } from './lib.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { encodeCall, encodeWillPay } from '../sdk/abi.mjs';
import { signVoucher } from '../sdk/voucher.mjs';
import { readAccount, readLimits, readGlobal, preview, sponsoredLogs, selectors } from '../sdk/policy.mjs';

loadEnv();
const mode = process.argv[2];
if (!['preview', 'onchain'].includes(mode)) {
  console.error('usage: node scripts/policy-evidence.mjs preview|onchain');
  process.exit(2);
}
const rpc = makeRpc();
const sponsor = need('SPONSOR');
const target = need('TARGET');
const keys = { A: keyFor('A'), B: keyFor('B'), C: keyFor('C') };
const addr = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, addressOf(v)]));
const chainId = await rpc.chainId();
const official = chainId === 688689n;
const prefix = official ? '' : `chain${chainId}-`;
const OUT = process.env.EVIDENCE_DIR ?? 'evidence';
const GAS = BigInt(process.env.GAS_LIMIT ?? 150000);
const limits = await readLimits(rpc, sponsor);
const fees = await defaultFees(rpc);
const ping = (n) => encodeCall('ping(uint256)', [BigInt(n)]);
const explorer = (h) => `https://atlantic.pharosscan.xyz/tx/${h}`;

// the case table: who calls, whose ctx, what the ctx asks for, what the policy must answer
const ctxFor = (c) => ({
  chainId,
  sender: addr[c.ctxSender ?? c.from],
  nonce: 0n,
  gasLimit: c.gas ?? GAS,
  maxFeePerGas: fees.maxFeePerGas,
  maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  calls: [{ to: c.to ?? target, value: c.value ?? 0n, data: c.data ?? ping(1) }],
  payerData: c.payerData ?? '0x',
});

const nonceA = await rpc.getNonce(addr.A);
const voucherForA = signVoucher({
  sponsor,
  chainId,
  voucher: { sender: addr.A, target, selector: selectors.ping, nonce: nonceA, maxGas: GAS, deadline: BigInt(Math.floor(Date.now() / 1000) + 3600) },
  signerKey: keyFor('SIGNER'),
});

const CASES = [
  { id: 'OK_B_CONTROL', title: 'Account B: allowed target, selector, zero value, gas within cap', from: 'B', expect: 'OK' },
  { id: 'OK_A', title: 'Account A: same clean request', from: 'A', expect: 'OK' },
  { id: 'A1_C_CLAIMS_A_ID', title: "C presents A's voucher through payerData", from: 'C', payerData: voucherForA.payerData, expect: 'VOUCHER_SENDER_MISMATCH' },
  { id: 'A1_C_FORGES_A_CTX', title: 'C calls willPay with ctx.sender = A (identity forgery)', from: 'C', ctxSender: 'A', expect: 'CALLER_NOT_SENDER' },
  { id: 'A1B_C_ZERO_QUOTA', title: 'C has no quota and no voucher', from: 'C', expect: 'SENDER_NOT_ENROLLED' },
  { id: 'A2A_TARGET', title: 'A changes the target contract', from: 'A', to: sponsor, expect: 'TARGET_SELECTOR_NOT_ALLOWED' },
  { id: 'A2B_SELECTOR', title: 'A changes the function selector (pong)', from: 'A', data: encodeCall('pong(uint256)', [1n]), expect: 'TARGET_SELECTOR_NOT_ALLOWED' },
  { id: 'A3A_VALUE', title: 'A sends nonzero value', from: 'A', value: 1n, expect: 'VALUE_NOT_ALLOWED' },
  { id: 'A3B_GAS_CAP', title: 'A sets a gas limit above the policy cap', from: 'A', gas: limits.maxGasLimit + 1n, expect: 'GAS_LIMIT_TOO_HIGH' },
];

const snap = async () => ({
  A: await readAccount(rpc, sponsor, addr.A),
  B: await readAccount(rpc, sponsor, addr.B),
  C: await readAccount(rpc, sponsor, addr.C),
  global: await readGlobal(rpc, sponsor),
});
const qd = (b, a) => Object.fromEntries(['A', 'B', 'C'].map((n) => [n, a[n].quota - b[n].quota]));

console.log(`PolicySponsor ${sponsor}\nTarget ${target}\nA ${addr.A}\nB ${addr.B}\nC ${addr.C}\n`);
const rows = [];
let failures = 0;

if (mode === 'preview') {
  const block = await rpc.blockNumber();
  const before = await snap();
  for (const c of CASES) {
    const ctx = ctxFor(c);
    const got = await preview(rpc, sponsor, ctx, addr[c.from]);
    const ok = got === c.expect;
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.id}: ${c.title}\n      caller ${short(addr[c.from])}  ->  ${got}${ok ? '' : `  (expected ${c.expect})`}`);
    rows.push({ id: c.id, title: c.title, caller: addr[c.from], ctx, decision: got, expected: c.expect, ok });
  }
  const after = await snap();
  const unchanged = JSON.stringify(jsonSafe(before)) === JSON.stringify(jsonSafe(after));
  console.log(`\nstate unchanged by the previews: ${unchanged ? 'yes' : 'NO'}`);
  if (!unchanged) failures++;
  writeJson(`${OUT}/${prefix}policy-preview.json`, { chainId, sponsor, target, block, accounts: addr, limits, rows, stateUnchanged: unchanged });
  const md = [
    '# Reproducible policy decisions (read-only `eth_call`)',
    '',
    `PolicySponsor \`${sponsor}\`, ReferenceApp \`${target}\`, chain ${chainId}, read at block ${block}. Nothing was sent; quotas before and after are identical.`,
    `Reproduce: \`node scripts/policy-evidence.mjs preview\``,
    '',
    '| Case | Caller | Input (call) | Decision | Expected |',
    '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.id} | ${short(r.caller)} | to ${short(r.ctx.calls[0].to)}, sel ${r.ctx.calls[0].data.slice(0, 10)}, value ${r.ctx.calls[0].value}, gas ${r.ctx.gasLimit}, ctx.sender ${short(r.ctx.sender)}${r.ctx.payerData !== '0x' ? ', payerData voucher(A)' : ''} | **${r.decision}** | ${r.expected} ${r.ok ? '✓' : '✗'} |`),
    '',
  ].join('\n');
  fs.writeFileSync(`${OUT}/${prefix}policy-preview.md`, md);
  console.log(`\n${failures ? failures + ' FAILURE(S)' : 'ALL DECISIONS AS EXPECTED'}\nwrote ${OUT}/${prefix}policy-preview.{json,md}`);
  process.exit(failures ? 1 : 0);
}

// ---------------------------------------------------------------- onchain (direct, self-paid willPay)
const initial = await snap();
writeJson(`${OUT}/${prefix}policy-onchain-initial.json`, { takenAt: new Date().toISOString(), chainId, sponsor, target, accounts: addr, limits, state: initial });
const problems = [];
if (initial.A.quota < 1n) problems.push('A needs quota >= 1');
if (initial.B.quota < 1n) problems.push('B needs quota >= 1');
if (initial.C.enrolled) problems.push('C must not be enrolled');
for (const n of ['A', 'B', 'C']) if ((await rpc.getBalance(addr[n])) < 300000n * fees.maxFeePerGas) problems.push(`${n} needs a little PHRS to pay its own gas`);
if (problems.length) {
  console.error('Not ready:\n - ' + problems.join('\n - '));
  process.exit(2);
}

for (const c of CASES.filter((x) => x.id !== 'A1_C_CLAIMS_A_ID')) {
  console.log(`\n=== ${c.id}: ${c.title}`);
  const before = await snap();
  const ctx = ctxFor(c);
  const verdict = await preview(rpc, sponsor, ctx, addr[c.from]);
  console.log(`  policy preview: ${verdict}`);
  const rec = await submit(rpc, { label: c.id, kind: 'eip1559', senderKey: keys[c.from], to: sponsor, value: 0n, data: encodeWillPay(ctx), gasLimit: 250000n, fees, chainId });
  console.log(describe(rec));
  const after = await snap();
  const d = qd(before, after);
  const checks = [];
  const add = (name, ok) => {
    checks.push({ name, ok: !!ok });
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
  };
  const noMove = ['A', 'B', 'C'].every((n) => d[n] === 0n) && after.global === before.global;
  if (c.expect === 'OK') {
    add('included, status 1', rec.outcome === 'INCLUDED_SUCCESS');
    add(`${c.from}'s quota consumed by exactly 1`, d[c.from] === -1n);
    add("other accounts' quotas untouched", ['A', 'B', 'C'].filter((n) => n !== c.from).every((n) => d[n] === 0n));
    add('Sponsored event emitted by the policy', rec.receipt && sponsoredLogs(rec.receipt, sponsor).length === 1);
    add('sender paid its own gas (self-paid direct call)', rec.attribution?.paidBy?.startsWith('sender'));
  } else {
    add(`policy preview predicted ${c.expect}`, verdict === c.expect);
    add('call did not succeed (reverted on-chain or refused at RPC)', rec.outcome === 'INCLUDED_REVERTED' || rec.outcome === 'REJECTED_AT_RPC');
    add('no quota consumed (A, B, C, global unchanged)', noMove);
    if (rec.outcome === 'INCLUDED_REVERTED') {
      add('no Sponsored event', sponsoredLogs(rec.receipt, sponsor).length === 0);
      add('sender paid its own gas for the reverted call', rec.attribution?.paidBy?.startsWith('sender'));
    }
  }
  const ok = checks.every((x) => x.ok);
  if (!ok) failures++;
  rows.push({ id: c.id, title: c.title, from: c.from, preview: verdict, ok, checks, record: rec, quotaDelta: d });
}

const final = await snap();
writeJson(`${OUT}/${prefix}policy-onchain.json`, { chainId, sponsor, target, accounts: addr, limits, initial, final, rows, failures });
const md = [
  '# On-chain evidence: direct self-paid `willPay` calls',
  '',
  `PolicySponsor \`${sponsor}\`, ReferenceApp \`${target}\`, chain ${chainId}. Accounts: A \`${addr.A}\`, B \`${addr.B}\`, C \`${addr.C}\`.`,
  'Each row is a real transaction sent by the named account straight to `willPay`. The policy requires `msg.sender == ctx.sender`, so a state-changing',
  'approval is only possible for the caller itself. Valid calls consume quota and emit `Sponsored`. Invalid calls revert (included with status 0; the',
  'SENDER pays gas on a self-paid call) and move **no** quota. Reproduce: `node scripts/policy-evidence.mjs onchain`.',
  '',
  '| Case | Tx | Outcome | Policy reason | Quota delta A/B/C | Gas paid by |',
  '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.id} | [${short(r.record.hash)}](${explorer(r.record.hash)}) | ${r.record.outcome}${r.record.receipt ? ` (status ${r.record.receipt.status})` : ''} | ${r.preview} | ${r.quotaDelta.A}/${r.quotaDelta.B}/${r.quotaDelta.C} | ${r.record.attribution?.paidBy ?? 'n/a'} |`),
  '',
  `Result: ${failures ? failures + ' case(s) failed' : 'all cases behaved as expected'}.`,
  '',
].join('\n');
fs.writeFileSync(`${OUT}/${prefix}policy-onchain.md`, md);
console.log(`\n${failures ? failures + ' CASE(S) FAILED' : 'ALL CASES PASSED'}\nwrote ${OUT}/${prefix}policy-onchain.{json,md}`);
process.exit(failures ? 1 : 0);
