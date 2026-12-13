// Boundary verification for PolicySponsor on Pharos Atlantic (or any chain with 0x53 support).
//
//   node scripts/boundary.mjs
//
// Needs .env: RPC_URL, SPONSOR (PolicySponsor), TARGET (ReferenceApp), KEY_A, KEY_B, KEY_C, KEY_SIGNER.
// A and B must be enrolled with quota >= 3 and >= 2, C must NOT be enrolled; SPONSOR's vault funded.
//
// Cases (see README for the mapping to the challenge's required tests):
//   CONTROL_B_1       B: clean sponsored call                              -> success, only B's quota moves
//   A1_C_CLAIMS_A_ID  C presents A's voucher through payerData             -> blocked, nothing consumed
//   A1B_C_ZERO_QUOTA  C with no quota                                      -> blocked
//   A2A_TARGET        A changes the target contract                        -> blocked
//   A2B_SELECTOR      A changes the function selector                      -> blocked
//   A3A_VALUE         A sends nonzero value                                -> blocked
//   A3B_GAS_CAP       A sets gas limit above the cap                       -> blocked
//   B1_APP_REVERT     A calls ping(0): application revert                  -> included, reverted, quota still consumed
//   B2_DIRECT_WILLPAY A calls willPay directly, self-paid (type 0x02)      -> A pays gas, quota consumed
//   B3_A_SPONSORED    A sponsored calls until its quota is spent
//   B4_A_EXHAUSTED    A after exhaustion                                   -> blocked
//   CONTROL_B_2       B again, after A is exhausted                        -> success: B's reserved quota intact
import fs from 'node:fs';
import { loadEnv, makeRpc, keyFor, need, submit, describe, writeJson, defaultFees, short, jsonSafe } from './lib.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { encodeCall, encodeWillPay } from '../sdk/abi.mjs';
import { signVoucher, voucherDigest } from '../sdk/voucher.mjs';
import { readAccount, readLimits, readGlobal, readAllowed, readVoucherUsed, preview, sponsoredLogs, selectors } from '../sdk/policy.mjs';
import { bytesToHex } from '../sdk/bytes.mjs';

loadEnv();
const rpc = makeRpc();
const sponsor = need('SPONSOR');
const target = need('TARGET');
const keys = { A: keyFor('A'), B: keyFor('B'), C: keyFor('C') };
const signerKey = keyFor('SIGNER');
const addr = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, addressOf(v)]));
const GAS = BigInt(process.env.GAS_LIMIT ?? 150000);
const chainId = await rpc.chainId();
const official = chainId === 688689n;
const prefix = official ? '' : `chain${chainId}-`;
const OUT = process.env.EVIDENCE_DIR ?? 'evidence';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

if (!official) console.warn(`WARNING: chain id ${chainId} is not Pharos Atlantic (688689). Evidence files will be prefixed "${prefix}" and are NOT submission evidence.`);

// ---------------------------------------------------------------- state

async function snap() {
  const s = { accounts: {}, balances: {}, globalRemaining: await readGlobal(rpc, sponsor) };
  for (const n of ['A', 'B', 'C']) {
    s.accounts[n] = await readAccount(rpc, sponsor, addr[n]);
    s.balances[n] = await rpc.getBalance(addr[n]);
  }
  return s;
}

function delta(b, a) {
  return {
    quota: Object.fromEntries(['A', 'B', 'C'].map((n) => [n, a.accounts[n].quota - b.accounts[n].quota])),
    balance: Object.fromEntries(['A', 'B', 'C'].map((n) => [n, a.balances[n] - b.balances[n]])),
    global: a.globalRemaining - b.globalRemaining,
  };
}

// ---------------------------------------------------------------- initial snapshot + preconditions

const limits = await readLimits(rpc, sponsor);
const pingData = (n) => encodeCall('ping(uint256)', [BigInt(n)]);
const initial = await snap();
const preconditions = {
  allowedPing: await readAllowed(rpc, sponsor, target, selectors.ping),
  allowedPong: await readAllowed(rpc, sponsor, target, selectors.pong),
};
writeJson(`${OUT}/${prefix}initial-snapshot.json`, {
  takenAt: new Date().toISOString(),
  chainId,
  sponsor,
  target,
  accounts: addr,
  limits,
  preconditions,
  state: initial,
});
console.log(`initial snapshot -> ${OUT}/${prefix}initial-snapshot.json`);
console.log(`A ${addr.A} quota ${initial.accounts.A.quota} | B ${addr.B} quota ${initial.accounts.B.quota} | C ${addr.C} enrolled=${initial.accounts.C.enrolled} | global ${initial.globalRemaining}`);

const problems = [];
if (!preconditions.allowedPing) problems.push('ping(uint256) on TARGET is not allowlisted');
if (preconditions.allowedPong) problems.push('pong(uint256) must NOT be allowlisted (used as the "changed selector" case)');
if (initial.accounts.A.quota < 3n) problems.push('A needs quota >= 3');
if (initial.accounts.B.quota < 2n) problems.push('B needs quota >= 2');
if (initial.accounts.C.enrolled) problems.push('C must not be enrolled');
if (initial.globalRemaining < 6n) problems.push('global budget needs >= 6');
if (limits.maxValue !== 0n) problems.push('maxValue must be 0 for the value test');
if (problems.length) {
  console.error('\nPreconditions not met:\n - ' + problems.join('\n - '));
  process.exit(2);
}

// ---------------------------------------------------------------- step runner

const results = [];
let failures = 0;

async function step(s) {
  const kind = s.kind ?? 'sponsored';
  const from = s.from;
  const to = s.to ?? target;
  const value = BigInt(s.value ?? 0);
  const gas = BigInt(s.gas ?? GAS);
  const payerData = s.payerData ?? '0x';
  const data = s.data ?? pingData(1);

  console.log(`\n=== ${s.id}: ${s.title}`);
  const before = await snap();
  const fees = await defaultFees(rpc);
  const nonce = await rpc.getNonce(addr[from]);

  // preflight prediction from the policy itself (eth_call, no state change)
  let verdict = null;
  let senderData = data;
  let senderTo = to;
  if (kind === 'sponsored') {
    const ctx = { chainId, sender: addr[from], nonce, gasLimit: gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, calls: [{ to, value, data }], payerData };
    try {
      verdict = await preview(rpc, sponsor, ctx);
    } catch (e) {
      verdict = `preview failed: ${e.message}`;
    }
    console.log(`  policy preview: ${verdict}`);
  } else if (s.directWillPay) {
    const ctx = { chainId, sender: addr[from], nonce, gasLimit: GAS, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, calls: [{ to: target, value: 0n, data: pingData(1) }], payerData: '0x' };
    senderTo = sponsor;
    senderData = encodeWillPay(ctx);
  }

  const rec = await submit(rpc, { label: `${s.id}`, kind, senderKey: keys[from], payer: sponsor, to: senderTo, value, data: senderData, gasLimit: gas, payerData, fees, nonce, chainId });
  console.log(describe(rec));
  const after = await snap();
  const d = delta(before, after);

  const checks = [];
  const add = (name, ok) => {
    checks.push({ name, ok: !!ok });
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
  };
  const rejected = rec.outcome === 'REJECTED_AT_RPC' || rec.outcome === 'NOT_INCLUDED';
  const zeroDeltas = ['A', 'B', 'C'].every((n) => d.quota[n] === 0n) && d.global === 0n;

  if (s.expect === 'rejected') {
    add('not included on-chain', rejected);
    add('no quota consumed (A, B, C, global unchanged)', zeroDeltas);
    add('sender balance unchanged (sender was not charged)', d.balance[from] === 0n);
    if (s.expectReason) add(`policy preview predicted ${s.expectReason}`, verdict === s.expectReason);
  } else if (s.expect === 'success' || s.expect === 'revert') {
    add(s.expect === 'success' ? 'included, status 1' : 'included, status 0 (application revert)', rec.outcome === (s.expect === 'success' ? 'INCLUDED_SUCCESS' : 'INCLUDED_REVERTED'));
    add(`${from}'s quota consumed by exactly 1${s.expect === 'revert' ? ' even though the body reverted' : ''}`, d.quota[from] === -1n);
    add('other accounts\' quotas untouched', ['A', 'B', 'C'].filter((n) => n !== from).every((n) => d.quota[n] === 0n));
    add('global budget decreased by 1', d.global === -1n);
    add('gas NOT paid by sender (sender balance unchanged apart from value)', rec.attribution?.paidBy?.startsWith('payer'));
    add('authorization emitted Sponsored(...) in the receipt', rec.receipt && sponsoredLogs(rec.receipt, sponsor).length === 1);
  } else if (s.expect === 'self-paid') {
    add('included, status 1', rec.outcome === 'INCLUDED_SUCCESS');
    add(`${from} paid the gas itself`, rec.attribution?.paidBy?.startsWith('sender'));
    add(`${from}'s quota consumed by 1 (willPay state persists)`, d.quota[from] === -1n);
    add('other accounts\' quotas untouched', ['A', 'B', 'C'].filter((n) => n !== from).every((n) => d.quota[n] === 0n));
  }
  const ok = checks.every((c) => c.ok);
  if (!ok) failures++;
  results.push({ id: s.id, title: s.title, expect: s.expect, from, policyPreview: verdict, ok, checks, record: rec, before, after, delta: d });
  return { rec, d, ok };
}

// ---------------------------------------------------------------- the cases

await step({ id: 'CONTROL_B_1', title: 'Account B control: clean sponsored call', from: 'B', expect: 'success' });

{
  // voucher issued to A; C tries to spend it
  const nonceA = await rpc.getNonce(addr.A);
  const v = { sender: addr.A, target, selector: selectors.ping, nonce: nonceA, maxGas: GAS, deadline: BigInt(Math.floor(Date.now() / 1000) + 3600) };
  const vo = signVoucher({ sponsor, chainId, voucher: v, signerKey });
  const r = await step({ id: 'A1_C_CLAIMS_A_ID', title: "Account C presents Account A's voucher through payerData", from: 'C', payerData: vo.payerData, expect: 'rejected', expectReason: 'VOUCHER_SENDER_MISMATCH' });
  const used = await readVoucherUsed(rpc, sponsor, vo.digest);
  const last = results[results.length - 1];
  last.checks.push({ name: "A's voucher was not consumed by the attempt", ok: used === false });
  console.log(`  ${used === false ? 'PASS' : 'FAIL'}  A's voucher was not consumed by the attempt`);
  if (used !== false && last.ok) {
    last.ok = false;
    failures++;
  }
}

await step({ id: 'A1B_C_ZERO_QUOTA', title: 'Account C (zero quota, no voucher)', from: 'C', expect: 'rejected', expectReason: 'SENDER_NOT_ENROLLED' });
await step({ id: 'A2A_TARGET', title: 'Account A changes the target contract', from: 'A', to: sponsor, expect: 'rejected', expectReason: 'TARGET_SELECTOR_NOT_ALLOWED' });
await step({ id: 'A2B_SELECTOR', title: 'Account A changes the function selector', from: 'A', data: encodeCall('pong(uint256)', [1n]), expect: 'rejected', expectReason: 'TARGET_SELECTOR_NOT_ALLOWED' });
await step({ id: 'A3A_VALUE', title: 'Account A sends nonzero value', from: 'A', value: 1n, expect: 'rejected', expectReason: 'VALUE_NOT_ALLOWED' });
await step({ id: 'A3B_GAS_CAP', title: 'Account A sets a gas limit above the cap', from: 'A', gas: limits.maxGasLimit + 1n, expect: 'rejected', expectReason: 'GAS_LIMIT_TOO_HIGH' });

await step({ id: 'B1_APP_REVERT', title: 'Application revert (ping(0)) still consumes quota and charges the payer', from: 'A', data: pingData(0), expect: 'revert' });

{
  const bal = await rpc.getBalance(addr.A);
  const fees = await defaultFees(rpc);
  const needWei = 200000n * fees.maxFeePerGas;
  if (bal < needWei) {
    console.log(`\n=== B2_DIRECT_WILLPAY: SKIPPED (A balance ${bal} < ${needWei} needed to self-pay gas; fund A with a little PHRS to run this case)`);
    results.push({ id: 'B2_DIRECT_WILLPAY', title: 'Self-paid direct willPay', skipped: true, ok: true, reason: 'insufficient PHRS in A' });
  } else {
    await step({ id: 'B2_DIRECT_WILLPAY', title: 'Account A calls willPay directly, self-paid (type 0x02)', from: 'A', kind: 'eip1559', directWillPay: true, gas: 250000n, expect: 'self-paid' });
  }
}

// spend A's remaining quota with sponsored calls
for (let i = 0; i < 10; i++) {
  const q = (await readAccount(rpc, sponsor, addr.A)).quota;
  if (q === 0n) break;
  await step({ id: `B3_A_SPONSORED_${i + 1}`, title: `Account A sponsored call (quota left before: ${q})`, from: 'A', expect: 'success' });
}
await step({ id: 'B4_A_EXHAUSTED', title: 'Account A after quota exhaustion', from: 'A', expect: 'rejected', expectReason: 'QUOTA_EXHAUSTED' });
await step({ id: 'CONTROL_B_2', title: "Account B control again: B's reserved quota is intact after A is exhausted", from: 'B', expect: 'success' });

// ---------------------------------------------------------------- report

const gate = {
  controlB: results.filter((r) => r.id.startsWith('CONTROL_B') && r.ok).length >= 1,
  boundaryA: results.filter((r) => r.id.startsWith('A') && r.ok).length,
  boundaryB: results.filter((r) => (r.id.startsWith('B1') || r.id.startsWith('B2') || r.id.startsWith('B4')) && r.ok && !r.skipped).length,
};
const requirementMet = gate.controlB && gate.boundaryA + gate.boundaryB >= 2;

const row = (r) => {
  if (r.skipped) return `| ${r.id} | - | SKIPPED | - | - | - | - | - | - |`;
  const rec = r.record;
  const rc = rec.receipt;
  const a = rec.attribution;
  const q = r.delta.quota;
  return `| ${r.id} | ${rec.kind === 'sponsored' ? '0x53' : '0x02'} | ${rec.outcome} | ${rc ? `${rc.blockNumber}/${rc.transactionIndex}` : '-'} | ${rc ? rc.gasUsed : '-'} | ${a?.fee ?? '-'} | ${a ? a.senderDelta : '-'} | ${a ? a.paidBy : '-'} | A${q.A} B${q.B} C${q.C} g${r.delta.global} | ${r.ok ? 'PASS' : 'FAIL'} |`;
};

const md = [
  `# Boundary verification results`,
  ``,
  `- network: chain id ${chainId}${official ? ' (Pharos Atlantic Testnet)' : ' (NOT Atlantic - not submission evidence)'}`,
  `- run: ${new Date().toISOString()}`,
  `- PolicySponsor: \`${sponsor}\`  ReferenceApp: \`${target}\``,
  `- accounts: A \`${addr.A}\`  B \`${addr.B}\`  C \`${addr.C}\``,
  `- limits: maxGas ${limits.maxGasLimit}, maxFee ${limits.maxFeePerGasCap}, maxValue ${limits.maxValue}, cooldown ${limits.cooldown}`,
  `- **overall: ${failures === 0 ? 'ALL CASES PASSED' : `${failures} CASE(S) FAILED`}; challenge minimum (Account B control + >= 2 boundary cases): ${requirementMet ? 'MET' : 'NOT MET'}**`,
  ``,
  `| case | type | outcome | block/idx | gasUsed | fee (wei) | sender balance delta (wei) | gas paid by | quota delta | result |`,
  `|---|---|---|---|---|---|---|---|---|---|`,
  ...results.map(row),
  ``,
  `## Transaction hashes`,
  ``,
  ...results.filter((r) => !r.skipped).map((r) => `- **${r.id}** \`${r.record.hash}\` - ${r.record.outcome}${official && r.record.receipt ? ` - https://atlantic.pharosscan.xyz/tx/${r.record.hash}` : ''}${r.record.rejection ? ` - RPC said: ${r.record.rejection.message}` : ''}`),
  ``,
  `## Checks`,
  ``,
  ...results.filter((r) => !r.skipped).flatMap((r) => [`**${r.id}** - ${r.title}`, ...r.checks.map((c) => `- [${c.ok ? 'x' : ' '}] ${c.name}`), ``]),
  `Notes: "sender balance delta" is measured at block N-1 -> N of the tx when the node serves historical state, otherwise latest-before -> latest-after (approximate). Rejected cases show REJECTED_AT_RPC (error from eth_sendRawTransaction, quoted above) or NOT_INCLUDED (accepted into the pool but never mined within the wait window).`,
].join('\n');

writeJson(`${OUT}/${prefix}boundary-results.json`, { chainId, sponsor, target, accounts: addr, limits, gate, requirementMet, failures, results });
fs.writeFileSync(`${OUT}/${prefix}RESULTS.md`, md + '\n');
console.log(`\n${failures === 0 ? 'ALL CASES PASSED' : failures + ' CASE(S) FAILED'}; requirement ${requirementMet ? 'MET' : 'NOT MET'}`);
console.log(`wrote ${OUT}/${prefix}boundary-results.json and ${OUT}/${prefix}RESULTS.md  (${rpc.requests} RPC requests)`);
process.exit(failures === 0 ? 0 : 1);
