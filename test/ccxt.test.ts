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

  it('places and changes a stop-limit order: the trigger is the price, the limit price is stopLimitPrice', async () => {
    const placed = { ...FILLED, status: 'placed', type: 'stop_limit', price: 1.2, stopLimitPrice: 1.19, fillPrice: null, filledVolume: 0 };
    const done = { id: 'x-2', action: 'modify', status: 'done', symbol: 'EURUSD' };
    const pending = { data: [
      { ticket: 55, symbol: 'EURUSD', type: 'buy_stop_limit', volume: 0.01, price: 1.2, stopLimitPrice: 1.19, sl: null, tp: null, createdAt: '2026-12-27T00:36:11.000Z', expiration: null },
      { ticket: 77, symbol: 'EURUSD', type: 'buy_limit', volume: 0.01, price: 1.1, sl: null, tp: null, createdAt: '2026-12-27T00:36:11.000Z', expiration: null }] };
    const { exchange, calls } = make([SYMBOLS, placed, done, pending, done, pending, done]);
    const order = await exchange.createOrder('EUR/USD:USD', 'limit', 'buy', 0.01, 1.19, { triggerPrice: 1.2 });
    expect(calls[1]!.body).toEqual({ symbol: 'EURUSD', side: 'buy', type: 'stop_limit', volume: 0.01, price: 1.2, stopLimitPrice: 1.19 });
    expect(order).toMatchObject({ type: 'limit', price: 1.19, triggerPrice: 1.2, status: 'open' });
    const edited = await exchange.editOrder('123', 'EUR/USD:USD', 'limit', 'buy', undefined, 1.18, { triggerPrice: 1.21 });
    expect(calls[2]!.body).toEqual({ stopLimitPrice: 1.18, price: 1.21 });
    expect(edited).toMatchObject({ type: 'limit', price: 1.18, triggerPrice: 1.21, status: 'open' });
    // the usual CCXT call names no trigger: the order is looked up, and a new limit price never moves the trigger
    await exchange.editOrder('55', 'EUR/USD:USD', 'limit', 'buy', 0.01, 1.185);
    expect(calls[3]!.method).toBe('GET');
    expect(calls[4]!.body).toEqual({ stopLimitPrice: 1.185 });
    await exchange.editOrder('77', 'EUR/USD:USD', 'limit', 'buy', 0.01, 1.15);
    expect(calls[6]!.body).toEqual({ price: 1.15 });
  });

  it('reads finished orders, the server time and the 21 timeframes', async () => {
    const row = (ticket: number, type: string, state: string, extra: object = {}) => ({ ticket, positionId: 0, symbol: 'EURUSD', type, state, volume: 0.01, filledVolume: state === 'filled' ? 0.01 : 0,
      price: null, stopLimitPrice: null, sl: null, tp: null, createdAt: '2027-01-02T09:05:44.000Z', doneAt: '2027-01-02T09:05:44.120Z', ...extra });
    const hist = { data: [row(11, 'buy', 'filled', { createdAt: '2026-12-20T09:05:44.000Z' }), row(10, 'buy', 'filled', { symbol: 'GONE' }), row(12, 'sell_stop_limit', 'canceled', { price: 1.05, stopLimitPrice: 1.06 }), row(13, 'buy_limit', 'expired', { price: 1 })], truncated: false };
    const { exchange, calls } = make([SYMBOLS, hist, hist, hist, { time: '2027-01-02T09:05:36.735Z', brokerTime: '2027-01-02 09:05:36.735', offsetSeconds: 0 }, { data: [] }]);
    const every = await exchange.fetchCanceledAndClosedOrders('EUR/USD:USD', 1798880700000);
    expect(calls[1]!.url).toContain('/history/orders?');
    expect(every.map((o: any) => [o.id, o.status, o.type, o.side])).toEqual([['11', 'closed', 'market', 'buy'], ['12', 'canceled', 'limit', 'sell'], ['13', 'expired', 'limit', 'buy']]);
    expect(every[1]).toMatchObject({ price: 1.06, triggerPrice: 1.05 });
    expect((await exchange.fetchClosedOrders('EUR/USD:USD')).map((o: any) => o.id)).toEqual(['11']);
    expect((await exchange.fetchCanceledOrders('EUR/USD:USD')).map((o: any) => o.id)).toEqual(['12', '13']);
    expect(await exchange.fetchTime()).toBe(1798880736735);
    expect(Object.keys(exchange.timeframes)).toHaveLength(21);
    await exchange.fetchOHLCV('EUR/USD:USD', '12h', undefined, 5);
    expect(calls[5]!.url).toContain('timeframe=H12');
    expect(exchange.has['createStopLimitOrder'] && exchange.has['fetchClosedOrders'] && exchange.has['fetchTime']).toBe(true);
  });

  it('editOrder: the id as a number, an order placed a moment ago, and nothing sent for one never seen', async () => {
    const stopLimit = { ticket: 55, symbol: 'EURUSD', type: 'buy_stop_limit', volume: 0.01, price: 1.2, stopLimitPrice: 1.19, sl: null, tp: null, createdAt: '2026-12-27T00:36:11.000Z', expiration: null };
    const plain = { ticket: 77, symbol: 'EURUSD', type: 'buy_limit', volume: 0.01, price: 1.1, sl: null, tp: null, createdAt: '2026-12-27T00:36:11.000Z', expiration: null };
    const done = { id: 'x-2', action: 'modify', status: 'done', symbol: 'EURUSD' };
    const quick = (replies: unknown[]) => { const made = make(replies); const waits: number[] = []; (made.exchange as any).sleep = async (ms: number) => { waits.push(ms); }; return { ...made, waits }; };

    const a = quick([SYMBOLS, { data: [stopLimit, plain] }, done]);
    await a.exchange.editOrder(55 as any, 'EUR/USD:USD', 'limit', 'buy', 0.01, 1.185);
    expect(a.calls[2]!.url.endsWith('/orders/55')).toBe(true);
    expect(a.calls[2]!.body).toEqual({ stopLimitPrice: 1.185 });

    const b = quick([SYMBOLS, { data: [plain] }, { data: [plain, stopLimit] }, done, { data: [] }, { data: [plain] }, done]);
    await b.exchange.editOrder('55', 'EUR/USD:USD', 'limit', 'buy', 0.01, 1.185);
    expect(b.calls.slice(1, 4).map((c) => c.method)).toEqual(['GET', 'GET', 'PATCH']);
    expect(b.calls[3]!.body).toEqual({ stopLimitPrice: 1.185 });
    expect(b.waits).toEqual([750]);
    await b.exchange.editOrder('77', 'EUR/USD:USD', 'limit', 'buy', 0.01, 1.15);
    expect(b.calls[6]!.body).toEqual({ price: 1.15 });

    const c = quick([SYMBOLS, ...Array(5).fill({ data: [plain] })]);
    await expect(c.exchange.editOrder('55', 'EUR/USD:USD', 'limit', 'buy', 0.01, 1.185)).rejects.toBeInstanceOf(ccxt.OrderNotFound);
    expect(c.calls.map((x) => x.method)).toEqual(Array(6).fill('GET'));
    expect(c.waits).toEqual([750, 750, 750, 750]);
  });

  it('trades that share the second of a page border are all there once', async () => {
    const deal = (ticket: number, time: string, entry = 'in') => ({ ticket, order: ticket, positionId: ticket, symbol: 'EURUSD', type: 'buy', entry, volume: 0.01, price: 1.1, profit: 0, commission: 0, swap: 0, fee: 0, time });
    const border = '2026-12-26T10:00:05.000Z';
    const newest = [deal(3, border), deal(4, border, 'out'), deal(4, '2026-12-26T10:00:09.000Z')];
    const older = [deal(1, '2026-12-26T10:00:01.000Z'), deal(2, border), deal(3, border), deal(4, border, 'out')];
    const { exchange, calls } = make([SYMBOLS, { data: newest, truncated: true }, { data: older, truncated: true }, { data: [deal(1, '2026-12-26T10:00:01.000Z')], truncated: true }]);
    const trades = await exchange.fetchMyTrades('EUR/USD:USD', 1798243200000);
    expect(trades.map((t: any) => [t.info.ticket, t.info.entry])).toEqual([[1, 'in'], [2, 'in'], [3, 'in'], [4, 'out'], [4, 'in']]);
    expect(calls[2]!.url).toContain('to=2026-12-26T10%3A00%3A05.000Z');
    expect(calls).toHaveLength(4);
  });

  it('turns Zeta errors into CCXT errors', async () => {
    const cases: Array<[number, string, any]> = [
      [401, 'unauthorized', ccxt.AuthenticationError], [404, 'symbol_not_found', ccxt.BadSymbol],
      [422, 'insufficient_margin', ccxt.InsufficientFunds], [422, 'something_new', ccxt.InvalidOrder],
      [429, 'rate_limited', ccxt.RateLimitExceeded], [409, 'account_not_connected', ccxt.ExchangeNotAvailable],
      [400, 'not_available_on_mt4', ccxt.NotSupported], [403, 'account_key', ccxt.PermissionDenied],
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
