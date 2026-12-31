import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import ccxt from 'ccxt';
import { describe, expect, it } from 'vitest';

import { register, zeta } from '../src/ccxt/index.js';
import { SDK_VERSION } from '../src/http.js';

const ACC = '11111111-1111-4111-8111-111111111111';
const SYMBOLS = { data: [
  { symbol: 'EURUSD', brokerSymbol: 'EURUSDm', digits: 5, point: 0.00001, contractSize: 100000, volumeMin: 0.01, volumeMax: 200, volumeStep: 0.01, tradable: true, currencyBase: 'EUR', currencyProfit: 'USD' },
  { symbol: 'US30', brokerSymbol: 'US30m', digits: 1, point: 0.1, contractSize: 1, volumeMin: 0.05, volumeMax: 500, volumeStep: 0.01, tradable: true, currencyBase: 'USD', currencyProfit: 'USD' },
] };
const FILLED = { id: '0b6f5f0e-6d0f-4d0c-a4c5-3f3a5f0f7a11', action: 'place', status: 'filled', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, position: 123, order: 123, fillPrice: 1.10566, filledVolume: 0.01, sl: 1.095, tp: null, clientRef: 'sig-1', createdAt: '2026-12-27T00:32:20.120Z' };

type Call = { url: string; method: string; headers: Record<string, string>; body: any };

function make(replies: unknown[], config: Record<string, unknown> = {}) {
  const exchange = new zeta({ apiKey: 'zk_test', uid: ACC, enableRateLimit: false, ...config });
  const calls: Call[] = [];
  (exchange as any).fetch = async (url: string, method = 'GET', headers: Record<string, string> = {}, body?: string) => {
    calls.push({ url, method, headers, body: body ? JSON.parse(body) : undefined });
    const reply = replies.shift() as any;
    if (Array.isArray(reply)) exchange.handleErrors(reply[0], '', url, method, {}, JSON.stringify(reply[1]), reply[1], headers, body);
    return reply;
  };
  return { exchange, calls };
}

describe('zetaapi-sdk/ccxt', () => {
  it('lists MetaTrader symbols as swap markets in lots', async () => {
    const { exchange } = make([SYMBOLS]);
    const markets = await exchange.loadMarkets();
    expect(markets['EUR/USD:USD']).toMatchObject({ id: 'EURUSD', swap: true, contractSize: 100000 });
    expect(markets['US30/USD:USD']).toBeDefined();
    expect(exchange.market('EURUSD').symbol).toBe('EUR/USD:USD');
  });

  it('sends an order with lots, stops and an idempotency key', async () => {
    const { exchange, calls } = make([SYMBOLS, FILLED]);
    const order = await exchange.createOrder('EUR/USD:USD', 'market', 'buy', 0.01, undefined, { stopLoss: { triggerPrice: 1.095 }, clientOrderId: 'sig-1' });
    expect(calls[1]).toMatchObject({ method: 'POST', url: `https://zetaapi.cloud/v1/accounts/${ACC}/orders` });
    expect(calls[1]!.body).toEqual({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, sl: 1.095, clientRef: 'sig-1' });
    expect(calls[1]!.headers['Authorization']).toBe('Bearer zk_test');
    expect(calls[1]!.headers['Idempotency-Key']!.length).toBeGreaterThanOrEqual(8);
    expect(order).toMatchObject({ id: '123', status: 'closed', filled: 0.01, average: 1.10566, clientOrderId: 'sig-1' });
  });

  it('turns Zeta errors into CCXT errors', async () => {
    const cases: Array<[number, string, any]> = [
      [401, 'unauthorized', ccxt.AuthenticationError], [404, 'symbol_not_found', ccxt.BadSymbol],
      [422, 'insufficient_margin', ccxt.InsufficientFunds], [422, 'something_new', ccxt.InvalidOrder],
      [429, 'rate_limited', ccxt.RateLimitExceeded], [409, 'account_not_connected', ccxt.ExchangeNotAvailable],
    ];
    for (const [status, code, error] of cases) {
      const { exchange } = make([SYMBOLS, [status, { error: { code, message: 'm', requestId: 'r' } }]]);
      await expect(exchange.fetchTicker('EUR/USD:USD')).rejects.toBeInstanceOf(error);
    }
  });

  it('changes the stops of a position', async () => {
    const { exchange, calls } = make([SYMBOLS, { id: 'm-1', action: 'modify', status: 'done', symbol: 'EURUSD', position: 55, sl: 1.09 }]);
    await exchange.loadMarkets();
    await exchange.setPositionStops(55, 1.09);
    expect(calls[1]).toMatchObject({ method: 'PATCH', body: { sl: 1.09 } });
    expect(calls[1]!.url.endsWith('/positions/55')).toBe(true);
  });

  it('names itself in the User-Agent, unless the caller sets one', async () => {
    const seen: unknown[] = [];
    const server = createServer((req, res) => {
      seen.push(req.headers['user-agent']);
      res.setHeader('content-type', 'application/json').end('{"data":[]}');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const urls = { api: { private: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } };
    try {
      for (const own of [{}, { userAgent: 'my-bot/1' }]) await (new zeta({ apiKey: 'zk_test', urls, ...own }) as any).privateGetV1Accounts();
    } finally {
      server.close();
    }
    expect(seen).toEqual([`zetaapi-js/${SDK_VERSION} (ccxt)`, 'my-bot/1']);
  });

  it('register() puts zeta into ccxt', () => {
    register();
    expect(ccxt.exchanges).toContain('zeta');
    expect(new (ccxt as any).zeta({ apiKey: 'k' }).id).toBe('zeta');
  });
});
