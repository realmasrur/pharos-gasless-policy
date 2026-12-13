// Offline mock of an Atlantic-like node + PolicySponsor, for exercising the CLI scripts end to end
// without a network. It mirrors src/PolicySponsor.sol in JS and enforces the documented 0x53 fee
// rules. It validates the *tooling* (signing, encoding, recovery, evidence logic) - it is NOT a
// substitute for the Foundry tests or for running against the real chain.
import http from 'node:http';
import { hexToBytes, bytesToHex, bytesToBig, concat } from '../sdk/bytes.mjs';
import { keccak256, selector } from '../sdk/keccak.mjs';
import { rlpDecode, rlpEncode } from '../sdk/rlp.mjs';
import { decodeSponsored } from '../sdk/tx.mjs';
import { decodeParams, paymentContextFromTuple, PAYMENT_CONTEXT_TYPE, encodeParams } from '../sdk/abi.mjs';
import { recoverAddress } from '../sdk/secp256k1.mjs';
import { voucherDigest } from '../sdk/voucher.mjs';
import { REASONS, SPONSORED_TOPIC0 } from '../sdk/policy.mjs';

const lc = (s) => s.toLowerCase();
const hexn = (n) => '0x' + BigInt(n).toString(16);
const PING = selector('ping(uint256)');
const PONG = selector('pong(uint256)');
const word = (n) => bytesToHex(hexToBytes('0x' + BigInt(n).toString(16).padStart(64, '0')));

export function createMock(cfg) {
  const chainId = cfg.chainId ?? 688689n;
  const gasPrice = 1_000_000_000n;
  const S = {
    owner: lc(cfg.owner),
    signer: lc(cfg.signer),
    maxGas: cfg.maxGas ?? 200000n,
    maxFee: cfg.maxFee ?? 100n * 10n ** 9n,
    maxValue: 0n,
    cooldown: 0n,
    global: BigInt(cfg.global ?? 50),
    allowed: new Set([`${lc(cfg.target)}:${PING}`]),
    accounts: new Map(Object.entries(cfg.enroll ?? {}).map(([a, q]) => [lc(a), { enrolled: true, quota: BigInt(q), lastUsed: 0n }])),
    used: new Set(),
  };
  const sponsor = lc(cfg.sponsor);
  const target = lc(cfg.target);
  const balances = new Map(Object.entries(cfg.balances ?? {}).map(([a, b]) => [lc(a), BigInt(b)]));
  const nonces = new Map();
  let head = 100n;
  const snaps = new Map([[head, new Map(balances)]]);
  const receipts = new Map();
  const txs = new Map();
  const log = [];
  const bal = (a) => balances.get(lc(a)) ?? 0n;

  function evaluate(ctx, caller, now) {
    if (ctx.chainId !== chainId) return 'WRONG_CHAIN';
    if (lc(caller) !== lc(ctx.sender)) return 'CALLER_NOT_SENDER';
    if (ctx.calls.length !== 1) return 'BAD_CALL_COUNT';
    const c = ctx.calls[0];
    if (c.value > S.maxValue) return 'VALUE_NOT_ALLOWED';
    const data = hexToBytes(c.data);
    if (data.length < 4) return 'TARGET_SELECTOR_NOT_ALLOWED';
    const sel = bytesToHex(data.slice(0, 4));
    if (!S.allowed.has(`${lc(c.to)}:${sel}`)) return 'TARGET_SELECTOR_NOT_ALLOWED';
    if (ctx.gasLimit > S.maxGas) return 'GAS_LIMIT_TOO_HIGH';
    if (ctx.maxFeePerGas > S.maxFee) return 'FEE_TOO_HIGH';
    if (S.global === 0n) return 'GLOBAL_BUDGET_EXHAUSTED';
    const pd = hexToBytes(ctx.payerData);
    if (pd.length === 0) {
      const a = S.accounts.get(lc(ctx.sender));
      if (!a?.enrolled) return 'SENDER_NOT_ENROLLED';
      if (a.quota === 0n) return 'QUOTA_EXHAUSTED';
      if (S.cooldown !== 0n && a.lastUsed !== 0n && now < a.lastUsed + S.cooldown) return 'COOLDOWN_ACTIVE';
      return 'OK';
    }
    if (pd.length < 256) return 'VOUCHER_MALFORMED';
    const [v, sig] = decodeParams(['(address,address,bytes4,uint64,uint64,uint64)', 'bytes'], pd);
    const [vs, vt, vsel, vn, vmax, vdl] = v;
    if (lc(vs) !== lc(ctx.sender)) return 'VOUCHER_SENDER_MISMATCH';
    if (lc(vt) !== lc(c.to) || vsel !== sel || vn !== ctx.nonce) return 'VOUCHER_CALL_MISMATCH';
    if (ctx.gasLimit > vmax) return 'VOUCHER_GAS_EXCEEDED';
    if (now > vdl) return 'VOUCHER_EXPIRED';
    const dg = voucherDigest({ sponsor, chainId, voucher: { sender: vs, target: vt, selector: vsel, nonce: vn, maxGas: vmax, deadline: vdl } });
    if (S.used.has(bytesToHex(dg))) return 'VOUCHER_USED';
    const sb = hexToBytes(sig);
    let who = null;
    try {
      who = recoverAddress(dg, bytesToBig(sb.slice(0, 32)), bytesToBig(sb.slice(32, 64)), sb[64] - 27);
    } catch {
      /* bad sig */
    }
    if (!who || lc(who) !== S.signer) return 'VOUCHER_BAD_SIGNATURE';
    ctx._voucherKey = bytesToHex(dg);
    return 'OK';
  }

  // state change of an accepted willPay
  function applyWillPay(ctx, now) {
    S.global -= 1n;
    if (ctx._voucherKey) S.used.add(ctx._voucherKey);
    else {
      const a = S.accounts.get(lc(ctx.sender));
      a.quota -= 1n;
      a.lastUsed = now;
    }
  }

  function newBlock() {
    head += 1n;
    snaps.set(head, new Map(balances));
    return head;
  }

  function include({ hash, from, to, type, status, gasUsed, price, logs }) {
    const n = newBlock();
    receipts.set(hash, { transactionHash: hash, status: status ? '0x1' : '0x0', gasUsed: hexn(gasUsed), effectiveGasPrice: hexn(price), blockNumber: hexn(n), transactionIndex: '0x0', type, from, to, logs: logs ?? [] });
  }

  function sponsoredLog(ctx) {
    const c = ctx.calls[0];
    return { address: sponsor, topics: [SPONSORED_TOPIC0], data: '0x', logIndex: '0x0' };
  }

  function runApp(c) {
    const data = hexToBytes(c.data);
    const arg = bytesToBig(data.slice(4, 36));
    return !(bytesToHex(data.slice(0, 4)) === PING && arg === 0n);
  }

  function sendRaw(rawHex) {
    const raw = hexToBytes(rawHex);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (raw[0] === 0x53) {
      const d = decodeSponsored(rawHex);
      const f = d.fields;
      if (f.chainId !== chainId) throw rpcErr('invalid chain id');
      if (nonces.get(lc(d.sender)) ?? 0n !== f.nonce) {
        if ((nonces.get(lc(d.sender)) ?? 0n) !== f.nonce) throw rpcErr('nonce mismatch');
      }
      if (lc(f.payer) !== sponsor) throw rpcErr('payer is not a registered sponsor');
      const ctx = { chainId: f.chainId, sender: d.sender, nonce: f.nonce, gasLimit: f.gasLimit, maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.maxPriorityFeePerGas, calls: [{ to: f.to ?? '0x', value: f.value, data: f.data }], payerData: f.payerData };
      const verdict = evaluate(ctx, d.sender, now);
      if (verdict !== 'OK') throw rpcErr(`sponsor rejected: willPay reverted (PolicyRejected ${verdict})`);
      applyWillPay(ctx, now);
      nonces.set(lc(d.sender), f.nonce + 1n);
      const ok = runApp(ctx.calls[0]);
      include({ hash: d.hash, from: d.sender, to: f.to, type: '0x53', status: ok, gasUsed: ok ? 50000n : 45000n, price: gasPrice, logs: [sponsoredLog(ctx)] });
      log.push({ hash: d.hash, kind: '0x53', verdict, ok });
      return d.hash;
    }
    if (raw[0] === 0x02) {
      const list = rlpDecode(raw.slice(1));
      const [cid, nonce, , , gas, to, value, data, , yp, r, s] = list;
      const digest = keccak256(concat(Uint8Array.of(2), rlpEncode(list.slice(0, 9))));
      const from = recoverAddress(digest, bytesToBig(r), bytesToBig(s), Number(bytesToBig(yp)));
      const hash = bytesToHex(keccak256(raw));
      if ((nonces.get(lc(from)) ?? 0n) !== bytesToBig(nonce)) throw rpcErr('nonce mismatch');
      nonces.set(lc(from), bytesToBig(nonce) + 1n);
      const cd = bytesToHex(data);
      let status = true;
      let logs = [];
      if (lc(bytesToHex(to)) === sponsor && cd.startsWith(selector(`willPay(${PAYMENT_CONTEXT_TYPE})`))) {
        const ctx = paymentContextFromTuple(decodeParams([PAYMENT_CONTEXT_TYPE], data.slice(4))[0]);
        const v = evaluate(ctx, from, now);
        if (v === 'OK') {
          applyWillPay(ctx, now);
          logs = [sponsoredLog(ctx)];
        } else status = false;
      }
      const gasUsed = 70000n;
      balances.set(lc(from), bal(from) - gasUsed * gasPrice - bytesToBig(value));
      include({ hash, from, to: bytesToHex(to), type: '0x2', status, gasUsed, price: gasPrice, logs });
      return hash;
    }
    throw rpcErr('unsupported tx type');
  }

  const rpcErr = (m) => Object.assign(new Error(m), { rpc: true });

  function ethCall(tx) {
    const data = hexToBytes(tx.data);
    const sel = bytesToHex(data.slice(0, 4));
    const args = data.slice(4);
    const is = (sig) => sel === selector(sig);
    if (is('accounts(address)')) {
      const a = S.accounts.get(lc(bytesToHex(args.slice(12, 32)))) ?? { enrolled: false, quota: 0n, lastUsed: 0n };
      return '0x' + [a.enrolled ? 1n : 0n, a.quota, a.lastUsed].map((x) => word(x).slice(2)).join('');
    }
    if (is('globalRemaining()')) return word(S.global);
    if (is('maxGasLimit()')) return word(S.maxGas);
    if (is('maxFeePerGasCap()')) return word(S.maxFee);
    if (is('maxValue()')) return word(S.maxValue);
    if (is('cooldown()')) return word(S.cooldown);
    if (is('voucherSigner()')) return word(BigInt(S.signer));
    if (is('owner()')) return word(BigInt(S.owner));
    if (is('allowed(address,bytes4)')) return word(S.allowed.has(`${lc(bytesToHex(args.slice(12, 32)))}:${bytesToHex(args.slice(32, 36))}`) ? 1 : 0);
    if (is('voucherUsed(bytes32)')) return word(S.used.has(bytesToHex(args.slice(0, 32))) ? 1 : 0);
    if (is(`preview(${PAYMENT_CONTEXT_TYPE},address)`)) {
      const [t, caller] = decodeParams([PAYMENT_CONTEXT_TYPE, 'address'], args);
      return word(REASONS.indexOf(evaluate(paymentContextFromTuple(t), caller, BigInt(Math.floor(Date.now() / 1000)))));
    }
    throw rpcErr(`mock: unsupported eth_call ${sel}`);
  }

  function handle(method, params) {
    switch (method) {
      case 'eth_chainId': return hexn(chainId);
      case 'eth_gasPrice': return hexn(gasPrice);
      case 'eth_blockNumber': return hexn(head);
      case 'eth_getCode': return [lc(sponsor), lc(target)].includes(lc(params[0])) ? '0x6001' : '0x';
      case 'eth_getBalance': {
        const tag = params[1];
        if (tag && tag !== 'latest' && tag !== 'pending') {
          const m = snaps.get(BigInt(tag));
          if (!m) throw rpcErr('missing trie node');
          return hexn(m.get(lc(params[0])) ?? 0n);
        }
        return hexn(bal(params[0]));
      }
      case 'eth_getTransactionCount': return hexn(nonces.get(lc(params[0])) ?? 0n);
      case 'eth_sendRawTransaction': return sendRaw(params[0]);
      case 'eth_getTransactionReceipt': return receipts.get(params[0]) ?? null;
      case 'eth_getTransactionByHash': return receipts.has(params[0]) ? { hash: params[0], gasPrice: hexn(gasPrice) } : null;
      case 'eth_call': return ethCall(params[0]);
      default: throw rpcErr(`mock: method not supported ${method}`);
    }
  }

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const q = JSON.parse(body);
      let out;
      try {
        out = { jsonrpc: '2.0', id: q.id, result: handle(q.method, q.params ?? []) };
      } catch (e) {
        out = { jsonrpc: '2.0', id: q.id, error: { code: -32000, message: e.message } };
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    });
  });

  return {
    state: S,
    log,
    balances,
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((r) => server.close(r)),
  };
}
