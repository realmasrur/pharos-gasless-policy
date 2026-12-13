// Runs the real boundary script against the offline mock node.   node test/e2e-mock.mjs
// Proves the tooling (0x53 signing, vouchers, preflight, evidence logic) works end to end.
// It does NOT prove the Solidity: that is what `forge test` and the on-chain run are for.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMock } from './mock-node.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';

const k = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const keys = { A: k(0xa1), B: k(0xb2), C: k(0xc3), SIGNER: k(0x51), OWNER: k(0x0f) };
const addr = Object.fromEntries(Object.entries(keys).map(([n, v]) => [n, addressOf(v)]));
const sponsor = '0x' + 'cd'.repeat(20);
const target = '0x' + 'ef'.repeat(20);

const mock = createMock({
  sponsor,
  target,
  owner: addr.OWNER,
  signer: addr.SIGNER,
  enroll: { [addr.A]: 3, [addr.B]: 3 },
  balances: { [addr.A]: 10n ** 18n, [addr.B]: 10n ** 18n, [addr.C]: 10n ** 18n },
  global: 50,
});
const url = await mock.listen();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-e2e-'));

const env = {
  ...process.env,
  RPC_URL: url,
  SPONSOR: sponsor,
  TARGET: target,
  KEY_A: keys.A,
  KEY_B: keys.B,
  KEY_C: keys.C,
  KEY_SIGNER: keys.SIGNER,
  EVIDENCE_DIR: dir,
  WAIT_SECONDS: '5',
};
// async spawn: the mock server lives in THIS process, so the event loop must stay free.
const r = await new Promise((resolve) => {
  const child = spawn('node', ['scripts/boundary.mjs'], { env, cwd: new URL('..', import.meta.url).pathname });
  child.stdout.on('data', (d) => process.stdout.write(d));
  child.stderr.on('data', (d) => process.stderr.write(d));
  child.on('close', (status) => resolve({ status }));
});
await mock.close();

const res = JSON.parse(fs.readFileSync(path.join(dir, 'boundary-results.json'), 'utf8'));
const ids = res.results.map((x) => `${x.id}:${x.ok ? 'ok' : 'FAIL'}`).join('  ');
console.log('\n--- e2e summary ---\n' + ids);
const expectedIds = ['CONTROL_B_1', 'A1_C_CLAIMS_A_ID', 'A1B_C_ZERO_QUOTA', 'A2A_TARGET', 'A2B_SELECTOR', 'A3A_VALUE', 'A3B_GAS_CAP', 'B1_APP_REVERT', 'B2_DIRECT_WILLPAY', 'B4_A_EXHAUSTED', 'CONTROL_B_2'];
const have = new Set(res.results.map((x) => x.id));
const missing = expectedIds.filter((i) => !have.has(i));
const bad = res.results.filter((x) => !x.ok).map((x) => x.id);
console.log(`exit=${r.status} requirementMet=${res.requirementMet} failures=${res.failures} missing=[${missing}] failing=[${bad}]`);
console.log(`evidence written to ${dir}`);
process.exit(r.status === 0 && res.requirementMet && !missing.length && !bad.length ? 0 : 1);
