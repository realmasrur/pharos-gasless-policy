// Tiny JSON-RPC client (fetch, retries on rate limits). Zero dependencies (Node >= 18).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => '0x' + BigInt(n).toString(16);

export class RpcError extends Error {
  constructor(message, code, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export class Rpc {
  /**
   * @param {string} url
   * @param {{minIntervalMs?: number, maxRetries?: number}} opts  minIntervalMs paces requests
   *        (public Atlantic RPC allows ~500 req / 5 min: use >= 650ms there, or a ZAN/Alchemy URL).
   */
  constructor(url, { minIntervalMs = 0, maxRetries = 6 } = {}) {
    this.url = url;
    this.minIntervalMs = minIntervalMs;
    this.maxRetries = maxRetries;
    this._last = 0;
    this._id = 1;
    this.requests = 0;
  }

  async call(method, params = []) {
    for (let attempt = 0; ; attempt++) {
      const wait = this._last + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this._last = Date.now();
      this.requests++;
      let res;
      try {
        res = await fetch(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: this._id++, method, params }),
        });
      } catch (e) {
        if (attempt < this.maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw new RpcError(`network error calling ${method}: ${e.message}`, -1);
      }
      if (res.status === 429 || res.status === 503) {
        if (attempt < this.maxRetries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new RpcError(`rate limited (HTTP ${res.status}) on ${method}`, res.status);
      }
      let body;
      try {
        body = await res.json();
      } catch {
        throw new RpcError(`non-JSON response (HTTP ${res.status}) on ${method}`, res.status);
      }
      if (body.error) {
        const msg = String(body.error.message ?? '');
        if (/rate|too many|limit exceeded/i.test(msg) && attempt < this.maxRetries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new RpcError(msg || 'RPC error', body.error.code, body.error.data);
      }
      return body.result;
    }
  }

  chainId = async () => BigInt(await this.call('eth_chainId'));
  getBalance = async (addr, tag = 'latest') => BigInt(await this.call('eth_getBalance', [addr, typeof tag === 'bigint' ? hex(tag) : tag]));
  getNonce = async (addr, tag = 'latest') => BigInt(await this.call('eth_getTransactionCount', [addr, tag]));
  gasPrice = async () => BigInt(await this.call('eth_gasPrice'));
  blockNumber = async () => BigInt(await this.call('eth_blockNumber'));
  getCode = async (addr) => this.call('eth_getCode', [addr, 'latest']);
  getBlock = async (tag = 'latest', full = false) =>
    this.call('eth_getBlockByNumber', [typeof tag === 'bigint' ? hex(tag) : tag, full]);
  sendRaw = async (raw) => this.call('eth_sendRawTransaction', [raw]);
  getReceipt = async (hash) => this.call('eth_getTransactionReceipt', [hash]);
  getTx = async (hash) => this.call('eth_getTransactionByHash', [hash]);
  ethCall = async (tx, tag = 'latest') => this.call('eth_call', [tx, tag]);

  async waitReceipt(hash, timeoutMs = 45000, pollMs = 1500) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const r = await this.getReceipt(hash);
      if (r) return r;
      await sleep(pollMs);
    }
    return null;
  }
}

export function parseReceipt(r) {
  if (!r) return null;
  return {
    status: Number(BigInt(r.status ?? '0x0')),
    gasUsed: BigInt(r.gasUsed),
    effectiveGasPrice: r.effectiveGasPrice ? BigInt(r.effectiveGasPrice) : null,
    blockNumber: BigInt(r.blockNumber),
    transactionIndex: Number(BigInt(r.transactionIndex ?? '0x0')),
    type: r.type,
    from: r.from,
    to: r.to,
    logs: (r.logs ?? []).map((l) => ({ address: l.address, topics: l.topics, data: l.data, logIndex: Number(BigInt(l.logIndex ?? '0x0')) })),
  };
}

export { sleep };
