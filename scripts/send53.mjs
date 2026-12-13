// Send ONE native sponsored (0x53) transaction and print/record who paid.
//
//   node scripts/send53.mjs --from A --call "ping(uint256)" --args 1
//   node scripts/send53.mjs --from B --to 0xTarget --data 0x773acdef...01 --payer 0xSponsor
//   node scripts/send53.mjs --from C --call "ping(uint256)" --args 1 --payer-data 0x<voucher>
//   node scripts/send53.mjs --from A ... --type eip1559          (self-paid control: sender pays gas)
//
// Options: --payer (default $SPONSOR)  --to (default $TARGET)  --gas (default 150000)  --value  --label
//          --payer-data  --wait <seconds>  --out <evidence file>  --no-preflight  --dry (sign only)
import { loadEnv, parseArgs, makeRpc, keyFor, need, submit, describe, appendRecord, short } from './lib.mjs';
import { encodeCall } from '../sdk/abi.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { preview } from '../sdk/policy.mjs';
import { signSponsored } from '../sdk/tx.mjs';

loadEnv();
const a = parseArgs();
if (!a.from) {
  console.error('usage: node scripts/send53.mjs --from A|B|C|OWNER --call "ping(uint256)" --args 1 [--payer 0x..] [--payer-data 0x..]');
  process.exit(2);
}

const rpc = makeRpc();
const senderKey = keyFor(a.from);
const sender = addressOf(senderKey);
const payer = a.payer ?? process.env.SPONSOR;
const to = a.to ?? process.env.TARGET;
const gasLimit = BigInt(a.gas ?? process.env.GAS_LIMIT ?? 150000);
const value = BigInt(a.value ?? 0);
const kind = a.type === 'eip1559' ? 'eip1559' : 'sponsored';

let data = a.data ?? '0x';
if (a.call) {
  const args = String(a.args ?? '')
    .split(',')
    .filter((x) => x !== '')
    .map((x) => (/^0x/i.test(x) ? x : BigInt(x)));
  data = encodeCall(a.call, args);
}
if (!to) throw new Error('no --to and no $TARGET');
if (kind === 'sponsored' && !payer) throw new Error('no --payer and no $SPONSOR');

const chainId = await rpc.chainId();
const expected = BigInt(process.env.CHAIN_ID ?? 688689);
if (chainId !== expected) console.warn(`WARNING: RPC chain id ${chainId} != expected ${expected}`);

console.log(`sender ${sender} (${a.from})  chain ${chainId}`);
if (kind === 'sponsored') console.log(`payer  ${payer}\ntarget ${to}\ndata   ${data}`);

if (kind === 'sponsored' && process.env.SPONSOR_KIND !== 'external' && !a['no-preflight'] && payer.toLowerCase() === (process.env.SPONSOR ?? '').toLowerCase()) {
  try {
    const fees = { maxFeePerGas: 0n, maxPriorityFeePerGas: 0n };
    const ctx = {
      chainId,
      sender,
      nonce: await rpc.getNonce(sender),
      gasLimit,
      maxFeePerGas: BigInt(process.env.MAX_FEE_PER_GAS ?? (await rpc.gasPrice())),
      maxPriorityFeePerGas: 1n,
      calls: [{ to, value, data }],
      payerData: a['payer-data'] ?? '0x',
    };
    void fees;
    const verdict = await preview(rpc, payer, ctx);
    console.log(`preflight (PolicySponsor.preview): ${verdict}${verdict === 'OK' ? '' : '  <- the protocol will reject this; sending anyway to record the outcome'}`);
  } catch (e) {
    console.log(`preflight skipped: ${e.message}`);
  }
}

if (a.dry) {
  const fees = { maxFeePerGas: await rpc.gasPrice(), maxPriorityFeePerGas: 1n };
  const s = signSponsored({ chainId, nonce: await rpc.getNonce(sender), ...fees, gasLimit, to, value, data, payer, payerData: a['payer-data'] ?? '0x' }, senderKey);
  console.log('signed (not sent):', s.raw);
  process.exit(0);
}

const rec = await submit(rpc, {
  label: a.label ?? `${a.from} ${a.call ?? 'call'}`,
  kind,
  senderKey,
  payer,
  to,
  value,
  data,
  gasLimit,
  payerData: a['payer-data'] ?? '0x',
  waitMs: a.wait ? Number(a.wait) * 1000 : undefined,
});
console.log('\n' + describe(rec));
if (a.out) {
  appendRecord(a.out, rec);
  console.log(`recorded -> ${a.out}`);
}
process.exit(rec.outcome === 'INCLUDED_SUCCESS' || rec.outcome === 'INCLUDED_REVERTED' ? 0 : 1);
