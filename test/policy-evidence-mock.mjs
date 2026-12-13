// Runs scripts/policy-evidence.mjs (preview + onchain) against the mock node.  node test/policy-evidence-mock.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMock } from './mock-node.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
const k = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const keys = { A: k(0xa1), B: k(0xb2), C: k(0xc3), SIGNER: k(0x51), OWNER: k(0x0f) };
const addr = Object.fromEntries(Object.entries(keys).map(([n, v]) => [n, addressOf(v)]));
const sponsor = '0x' + 'cd'.repeat(20), target = '0x' + 'ef'.repeat(20);
const mock = createMock({ sponsor, target, owner: addr.OWNER, signer: addr.SIGNER, enroll: { [addr.A]: 3, [addr.B]: 3 }, balances: { [addr.A]: 10n ** 18n, [addr.B]: 10n ** 18n, [addr.C]: 10n ** 18n }, global: 50 });
const url = await mock.listen();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-evidence-'));
const env = { ...process.env, RPC_URL: url, SPONSOR: sponsor, TARGET: target, KEY_A: keys.A, KEY_B: keys.B, KEY_C: keys.C, KEY_SIGNER: keys.SIGNER, EVIDENCE_DIR: dir, WAIT_SECONDS: '5' };
let bad = 0;
for (const m of ['preview', 'onchain']) {
  const status = await new Promise((res) => {
    const c = spawn('node', ['scripts/policy-evidence.mjs', m], { env, cwd: new URL('..', import.meta.url).pathname });
    c.stdout.on('data', (d) => process.stdout.write(d)); c.stderr.on('data', (d) => process.stderr.write(d));
    c.on('close', res);
  });
  console.log(`\n--- policy-evidence ${m}: exit ${status}`);
  if (status !== 0) bad++;
}
await mock.close();
console.log(fs.readdirSync(dir));
process.exit(bad);
