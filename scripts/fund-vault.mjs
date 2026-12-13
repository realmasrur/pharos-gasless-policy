// Fund a payer's SponsorRegistry vault with a plain EIP-1559 tx calling lockFor(payer).
//
//   node scripts/fund-vault.mjs --amount 5            (PHRS, decimals allowed)  payer defaults to $SPONSOR
//
// !! The SponsorRegistry address and its ABI are NOT in the challenge page or the public proposal.
// !! This script assumes `lockFor(address payer) payable` as named in the proposal text and takes the
// !! registry address from $REGISTRY. Confirm both in the Pharos Quickstart / Discord before using it.
// !! The registry probes ERC-165 on the payer and reverts the deposit if the probes fail.
import { loadEnv, parseArgs, makeRpc, keyFor, need, defaultFees, jsonSafe } from './lib.mjs';
import { encodeCall } from '../sdk/abi.mjs';
import { signEip1559 } from '../sdk/tx.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { parseReceipt } from '../sdk/rpc.mjs';

loadEnv();
const a = parseArgs();
const rpc = makeRpc();
const registry = need('REGISTRY');
const payer = a.payer ?? need('SPONSOR');
const funderKey = keyFor(a.from ?? 'OWNER');
const amountWei = BigInt(Math.round(Number(a.amount ?? 1) * 1e6)) * 10n ** 12n; // 6-decimal precision
const data = encodeCall('lockFor(address)', [payer]);
const fees = await defaultFees(rpc);
const tx = signEip1559(
  {
    chainId: await rpc.chainId(),
    nonce: await rpc.getNonce(addressOf(funderKey)),
    ...fees,
    gasLimit: BigInt(a.gas ?? 300000),
    to: registry,
    value: amountWei,
    data,
  },
  funderKey,
);
console.log(`lockFor(${payer}) on ${registry} with ${amountWei} wei from ${tx.sender}`);
const hash = await rpc.sendRaw(tx.raw);
const r = parseReceipt(await rpc.waitReceipt(hash, 60000));
console.log(JSON.stringify(jsonSafe({ hash, status: r?.status, block: r?.blockNumber }), null, 2));
if (!r || r.status !== 1) {
  console.error('deposit did not succeed. Common causes: wrong registry address/ABI, or the ERC-165 probe on the payer failed.');
  process.exit(1);
}
