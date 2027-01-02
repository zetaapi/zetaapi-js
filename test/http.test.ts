import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { SDK_VERSION, Zeta, ZetaError } from '../src/index.js';
import { closeBody, placeBody } from '../src/bodies.js';
import type { Timeframe } from '../src/index.js';

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A fetch that answers from a script and records every call. */
function mockFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = replies.shift();
    if (!r) throw new Error('no more replies');
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  };
  return { fetch, calls };
}

const client = (replies: Reply[], extra: Partial<ConstructorParameters<typeof Zeta>[0]> = {}) => {
  const m = mockFetch(replies);
  const zeta = new Zeta({ apiKey: 'zk_test', baseUrl: 'https://api.test/', fetch: m.fetch, retryBaseMs: 1, retryMaxMs: 5, ...extra });
  return { zeta, calls: m.calls };
};

const ACC = '11111111-1111-4111-8111-111111111111';
const order = (o: Record<string, unknown> = {}) => ({ id: 'o1', action: 'place', status: 'filled', position: 123, ...o });
const apiError = (code: string, extra: Record<string, unknown> = {}) => ({ error: { code, message: `msg ${code}`, requestId: 'req-1', ...extra } });

describe('requests', () => {
  it('sends the key, JSON and the right URL', async () => {
    const { zeta, calls } = client([{ status: 200, body: { asOf: 't', stale: false, data: { balance: 1 } } }]);
    const info = await zeta.account(ACC).info();
    expect(info.data.balance).toBe(1);
    expect(calls[0]!.url).toBe(`https://api.test/v1/accounts/${ACC}/info`);
    expect(calls[0]!.headers.authorization).toBe('Bearer zk_test');
  });

  it('builds query strings (arrays, Dates, omitted values)', async () => {
    const { zeta, calls } = client([
      { status: 200, body: { data: [{ symbol: 'EURUSD' }] } },
      { status: 200, body: { symbol: 'EURUSD', data: [] } },
      { status: 200, body: { data: [], truncated: false } },
      { status: 200, body: { from: 'a', to: 'b', data: [], totals: {} } },
      { status: 200, body: { trades: 3, netProfit: 18 } },
      { status: 200, body: { symbol: 'EURUSD', truncated: true, nextFrom: '2026-12-30T09:00:04.512Z', data: [] } },
    ]);
    const acc = zeta.account(ACC);
    const q = await acc.quotes(['EURUSD', 'XAUUSD']);
    expect(q[0]!.symbol).toBe('EURUSD');
    await acc.candles({ symbol: 'EURUSD', timeframe: 'M5', limit: 10, from: new Date('2026-01-01T00:00:00Z') });
    await acc.history.deals({ limit: 5 });
    await zeta.usage({ from: new Date('2026-11-01T10:00:00Z'), to: '2026-11-16' });
    expect(calls[0]!.url).toContain('/quotes?symbols=EURUSD%2CXAUUSD');
    expect(calls[1]!.url).toContain('/candles?symbol=EURUSD&timeframe=M5&limit=10&from=2026-01-01T00%3A00%3A00.000Z');
    expect(calls[2]!.url).toMatch(/\/history\/deals\?limit=5$/);
    expect(calls[3]!.url).toMatch(/\/v1\/usage\?from=2026-11-01&to=2026-11-16$/);
    expect((await acc.stats({ from: new Date('2026-12-01T00:00:00Z') })).trades).toBe(3);
    expect(calls[4]!.url).toMatch(/\/stats\?from=2026-12-01T00%3A00%3A00.000Z$/);
    expect((await acc.ticks({ symbol: 'EURUSD', from: new Date('2026-12-30T09:00:00Z'), limit: 10 })).nextFrom).toBe('2026-12-30T09:00:04.512Z');
    expect(calls[5]!.url).toMatch(/\/ticks\?symbol=EURUSD&from=2026-12-30T09%3A00%3A00.000Z&limit=10$/);
  });

  it('history orders, and the deals or orders of one position or order', async () => {
    const finished = {
      ticket: 900, positionId: 800, positionById: null, symbol: 'EURUSD', brokerSymbol: 'EURUSDm', type: 'buy_limit', state: 'filled',
      volume: 0.02, filledVolume: 0.02, price: 1.1, stopLimitPrice: null, sl: null, tp: 1.12, createdAt: '2026-12-30T09:00:00Z',
      doneAt: '2026-12-30T09:05:00Z', expiration: null, reason: 'expert', comment: '', magic: '7',
    };
    const empty = { status: 200, body: { data: [], truncated: false } };
    const { zeta, calls } = client([
      { status: 200, body: { data: [finished], truncated: false } }, empty, empty, empty, { status: 200, body: { data: [], truncated: true } },
      { status: 400, body: apiError('not_supported') },
    ]);
    const acc = zeta.account(ACC);
    const got = await acc.history.orders({ from: new Date('2026-12-30T00:00:00Z'), to: '2026-12-31T00:00:00Z', limit: 50 });
    expect([got.data[0]!.state, got.data[0]!.positionId, got.truncated]).toEqual(['filled', 800, false]);
    await acc.history.orders({ position: 800 });
    await acc.history.orders({ order: 900 });
    await acc.history.deals({ position: 800 });
    expect((await acc.history.deals({ order: 900, limit: 1000 })).truncated).toBe(true);
    await expect(acc.history.orders({ order: 900 })).rejects.toMatchObject({ status: 400, code: 'not_supported' });
    expect(calls.map((c) => `${c.method} ${c.url.split(`/v1/accounts/${ACC}`)[1]}`)).toEqual([
      'GET /history/orders?from=2026-12-30T00%3A00%3A00.000Z&to=2026-12-31T00%3A00%3A00Z&limit=50',
      'GET /history/orders?position=800',
      'GET /history/orders?order=900',
      'GET /history/deals?position=800',
      'GET /history/deals?limit=1000&order=900',
      'GET /history/orders?order=900',
    ]);
  });

  it('sends each of the 21 timeframes as given', async () => {
    const frames: Timeframe[] = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30', 'H1', 'H2', 'H3', 'H4', 'H6', 'H8', 'H12', 'D1', 'W1', 'MN1'];
    const { zeta, calls } = client(frames.map(() => ({ status: 200, body: { symbol: 'EURUSD', data: [] } })));
    const acc = zeta.account(ACC);
    for (const timeframe of frames) await acc.candles({ symbol: 'EURUSD', timeframe });
    expect(calls.map((c) => new URL(c.url).searchParams.get('timeframe'))).toEqual(frames);
  });

  it('margin for an order, and the server time', async () => {
    const margin = {
      symbol: 'EURUSD', brokerSymbol: 'EURUSDm', side: 'buy', volume: 0.1, price: 1.1002, margin: 22, currency: 'USD', freeMargin: 100,
      freeMarginAfter: 78, enough: true,
    };
    const clock = { time: '2026-11-03T17:00:00.250Z', brokerTime: '2026-11-03 19:00:00.250', offsetSeconds: 7200 };
    const { zeta, calls } = client([
      { status: 200, body: margin },
      { status: 200, body: { ...margin, side: 'sell', volume: 5, price: 1.25, margin: 625, freeMarginAfter: -525, enough: false } },
      { status: 200, body: clock },
      { status: 422, body: apiError('invalid_volume') },
      { status: 409, body: apiError('no_price') },
      { status: 400, body: apiError('not_supported') },
    ]);
    const acc = zeta.account(ACC);
    const got = await acc.margin({ symbol: 'EURUSD', side: 'buy', volume: 0.1 });
    expect([got.margin, got.price, got.freeMarginAfter, got.enough, got.brokerSymbol]).toEqual([22, 1.1002, 78, true, 'EURUSDm']);
    const short = await acc.margin({ symbol: 'EURUSD', side: 'sell', volume: 5, price: 1.25 });
    expect([short.price, short.enough]).toEqual([1.25, false]);
    expect(await acc.serverTime()).toEqual(clock);
    await expect(acc.margin({ symbol: 'EURUSD', side: 'buy', volume: 0.015 })).rejects.toMatchObject({ status: 422, code: 'invalid_volume' });
    await expect(acc.margin({ symbol: 'XAUUSD', side: 'buy', volume: 1 })).rejects.toMatchObject({ status: 409, code: 'no_price' });
    await expect(acc.serverTime()).rejects.toMatchObject({ status: 400, code: 'not_supported' });
    expect(calls.map((c) => `${c.method} ${c.url.split(`/v1/accounts/${ACC}`)[1]}`)).toEqual([
      'GET /margin?symbol=EURUSD&side=buy&volume=0.1',
      'GET /margin?symbol=EURUSD&side=sell&volume=5&price=1.25',
      'GET /server-time',
      'GET /margin?symbol=EURUSD&side=buy&volume=0.015',
      'GET /margin?symbol=XAUUSD&side=buy&volume=1',
      'GET /server-time',
    ]);
  });

  it('copy links: create, list, read, change, events, delete', async () => {
    const link = { id: 'L1', sourceAccountId: 'A', targetAccountId: 'B', status: 'active' };
    const { zeta, calls } = client([
      { status: 201, body: link }, { status: 200, body: { data: [link] } }, { status: 200, body: { ...link, positions: [] } },
      { status: 200, body: { ...link, status: 'paused' } }, { status: 200, body: { data: [{ id: 'E1', type: 'opened' }] } }, { status: 204 },
    ]);
    const params = { sourceAccountId: 'A', targetAccountId: 'B', sizing: { mode: 'multiplier' as const, value: 0.5 }, symbolMap: { XAUUSD: 'GOLD' } };
    expect((await zeta.copy.create(params)).id).toBe('L1');
    expect([calls[0]!.method, calls[0]!.url, calls[0]!.body]).toEqual(['POST', 'https://api.test/v1/copy/links', params]);
    expect(await zeta.copy.list()).toHaveLength(1);
    expect((await zeta.copy.get('L1')).positions).toEqual([]);
    expect((await zeta.copy.update('L1', { status: 'paused' })).status).toBe('paused');
    expect([calls[3]!.method, calls[3]!.url, calls[3]!.body]).toEqual(['PATCH', 'https://api.test/v1/copy/links/L1', { status: 'paused' }]);
    expect((await zeta.copy.events('L1', { limit: 5 }))[0]!.type).toBe('opened');
    expect(calls[4]!.url).toBe('https://api.test/v1/copy/links/L1/events?limit=5');
    await zeta.copy.delete('L1');
    expect([calls[5]!.method, calls[5]!.url]).toEqual(['DELETE', 'https://api.test/v1/copy/links/L1']);
  });

  it('keys limited to accounts: create, list, revoke', async () => {
    const view = { id: 'K1', name: 'customer 42', prefix: 'zk_Ab12Cd34E', scope: 'full', accountIds: [ACC], expiresAt: '2027-01-02T11:00:00.000Z', createdAt: '2027-01-02T10:00:00.000Z', lastUsedAt: null, revokedAt: null };
    const { zeta, calls } = client([
      { status: 201, body: { ...view, key: 'zk_full_key' } }, { status: 201, body: { ...view, scope: 'read_only', key: 'zk_other' } },
      { status: 200, body: { data: [view] } }, { status: 200, body: { data: [] } }, { status: 204 },
    ]);
    const made = await zeta.keys.create({ name: 'customer 42', accountIds: [ACC], expiresInMinutes: 60 });
    expect(made).toEqual({ ...view, key: 'zk_full_key' });
    expect([calls[0]!.method, calls[0]!.url, calls[0]!.body]).toEqual(['POST', 'https://api.test/v1/keys', { name: 'customer 42', accountIds: [ACC], expiresInMinutes: 60 }]);
    const ro = await zeta.keys.create({ name: 'viewer', accountIds: [ACC], scope: 'read_only', expiresAt: new Date('2027-01-03T00:00:00Z') });
    expect(ro.scope).toBe('read_only');
    expect(calls[1]!.body).toEqual({ name: 'viewer', accountIds: [ACC], scope: 'read_only', expiresAt: '2027-01-03T00:00:00.000Z' });
    const listed = await zeta.keys.list({ accountId: ACC });
    expect(listed).toEqual([view]);
    expect(listed[0]!.accountIds).toEqual([ACC]);
    expect([calls[2]!.method, calls[2]!.url]).toEqual(['GET', `https://api.test/v1/keys?accountId=${ACC}`]);
    expect(await zeta.keys.list()).toEqual([]);
    expect(calls[3]!.url).toBe('https://api.test/v1/keys');
    expect(await zeta.keys.revoke('K1')).toBeUndefined();
    expect([calls[4]!.method, calls[4]!.url, calls[4]!.body]).toEqual(['DELETE', 'https://api.test/v1/keys/K1', undefined]);
  });

  it('keys.create is not sent twice, and me() shows what the key is limited to', async () => {
    const c1 = client([{ status: 503, body: apiError('unavailable') }, { status: 201, body: { id: 'K1', key: 'zk_x' } }]);
    await expect(c1.zeta.keys.create({ name: 'n', accountIds: [ACC] })).rejects.toMatchObject({ status: 503 });
    expect(c1.calls).toHaveLength(1);
    const apiKey = { id: 'K1', prefix: 'zk_Ab12Cd34E', scope: 'full', accountIds: [ACC], expiresAt: '2027-01-02T11:00:00.000Z' };
    const c2 = client([{ status: 200, body: { tenant: { id: 'T1', name: 'Acme' }, apiKey } }]);
    const me = await c2.zeta.me();
    expect(me.apiKey?.accountIds).toEqual([ACC]);
    expect(me.apiKey?.expiresAt).toBe('2027-01-02T11:00:00.000Z');
  });

  it('trailing stop: set, read, list, remove', async () => {
    const trail = { accountId: ACC, ticket: 77, symbol: 'EURUSD', side: 'buy', distance: 200, units: 'points', activateAfter: 0, step: 20, active: true, bestPrice: 1.1, stopLoss: null, moves: 0 };
    const { zeta, calls } = client([{ status: 200, body: trail }, { status: 200, body: trail }, { status: 200, body: trail }, { status: 200, body: { data: [trail] } }, { status: 204 }]);
    const acc = zeta.account(ACC);
    const url = `https://api.test/v1/accounts/${ACC}/positions/77/trailing-stop`;
    expect((await acc.setTrailingStop(77, { distance: 200 })).step).toBe(20);
    // Only what was given is sent, and no Idempotency-Key: it is not a trade.
    expect([calls[0]!.method, calls[0]!.url, calls[0]!.body]).toEqual(['PUT', url, { distance: 200 }]);
    expect(calls[0]!.headers['idempotency-key']).toBeUndefined();
    // 0 is a value; a field the API does not know is left out (it would be refused).
    await acc.setTrailingStop(77, { distance: 20, units: 'pips', activateAfter: 0, step: 2.5, extra: 1 } as never);
    expect(calls[1]!.body).toEqual({ distance: 20, units: 'pips', activateAfter: 0, step: 2.5 });
    expect((await acc.trailingStop(77)).bestPrice).toBe(1.1);
    expect([calls[2]!.method, calls[2]!.url]).toEqual(['GET', url]);
    expect((await acc.trailingStops()).map((t) => t.ticket)).toEqual([77]);
    expect([calls[3]!.method, calls[3]!.url]).toEqual(['GET', `https://api.test/v1/accounts/${ACC}/trailing-stops`]);
    expect(await acc.removeTrailingStop(77)).toBeUndefined();
    expect([calls[4]!.method, calls[4]!.url, calls[4]!.body]).toEqual(['DELETE', url, undefined]);
  });

  it('trailing stop: setting is sent again after a lost answer, removing is not; errors keep their code', async () => {
    const c = client([{ status: 503, body: apiError('unavailable') }, { status: 200, body: { ticket: 77 } }, { status: 503, body: apiError('unavailable') },
      { status: 404, body: apiError('not_found') }, { status: 409, body: apiError('too_many_trailing_stops') }]);
    const acc = c.zeta.account(ACC);
    expect((await acc.setTrailingStop(77, { distance: 200 })).ticket).toBe(77);
    expect(c.calls).toHaveLength(2);
    await expect(acc.removeTrailingStop(77)).rejects.toMatchObject({ status: 503 });
    expect(c.calls).toHaveLength(3);
    await expect(acc.trailingStop(77)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(acc.setTrailingStop(78, { distance: 200 })).rejects.toMatchObject({ status: 409, code: 'too_many_trailing_stops' });
    // A ticket that is not a positive whole number never reaches the network.
    await expect(acc.setTrailingStop(0, { distance: 200 })).rejects.toMatchObject({ code: 'validation_failed' });
    expect(c.calls).toHaveLength(5);
  });

  it('connect links: create, list, get, revoke', async () => {
    const view = {
      id: 'L1', status: 'open', purpose: 'add', accountId: null, platform: 'mt5', server: null, login: null, readOnly: false,
      externalRef: 'customer-8812', tags: [], returnUrl: 'https://app.example.com/connected', attempts: 0, lastError: null,
      createdAt: '2027-01-02T10:00:00.000Z', expiresAt: '2027-01-09T10:00:00.000Z', connectedAt: null,
    };
    const { zeta, calls } = client([
      { status: 201, body: { ...view, url: 'https://zetaapi.cloud/connect#t=zl_x' } }, { status: 201, body: { ...view, url: 'https://zetaapi.cloud/connect#t=zl_y' } },
      { status: 200, body: { data: [view], nextCursor: 'L0' } }, { status: 200, body: { data: [], nextCursor: null } },
      { status: 200, body: { ...view, status: 'connected', accountId: ACC } }, { status: 204 },
    ]);
    const made = await zeta.connectLinks.create({ externalRef: 'customer-8812', returnUrl: 'https://app.example.com/connected', server: undefined });
    expect(made).toEqual({ ...view, url: 'https://zetaapi.cloud/connect#t=zl_x' });
    expect([calls[0]!.method, calls[0]!.url, calls[0]!.body]).toEqual(['POST', 'https://api.test/v1/connect-links', { externalRef: 'customer-8812', returnUrl: 'https://app.example.com/connected' }]);
    expect((await zeta.connectLinks.create()).url).toBe('https://zetaapi.cloud/connect#t=zl_y');
    expect(calls[1]!.body).toEqual({});
    const page = await zeta.connectLinks.list({ limit: 1, cursor: 'L2' });
    expect([page.data, page.nextCursor]).toEqual([[view], 'L0']);
    expect([calls[2]!.method, calls[2]!.url]).toEqual(['GET', 'https://api.test/v1/connect-links?limit=1&cursor=L2']);
    expect(await zeta.connectLinks.list()).toEqual({ data: [], nextCursor: null });
    expect(calls[3]!.url).toBe('https://api.test/v1/connect-links');
    const got = await zeta.connectLinks.get('L1');
    expect([got.status, got.accountId]).toEqual(['connected', ACC]);
    expect([calls[4]!.method, calls[4]!.url]).toEqual(['GET', 'https://api.test/v1/connect-links/L1']);
    expect(await zeta.connectLinks.revoke('L1')).toBeUndefined();
    expect([calls[5]!.method, calls[5]!.url, calls[5]!.body]).toEqual(['DELETE', 'https://api.test/v1/connect-links/L1', undefined]);
  });

  it('connectLinks.create is not sent twice; waitUntilDone polls to the outcome and times out', async () => {
    const c1 = client([{ status: 503, body: apiError('unavailable') }, { status: 201, body: { id: 'L1', url: 'u' } }]);
    await expect(c1.zeta.connectLinks.create({ login: 12345, server: 'Exness-MT5Real8', readOnly: true })).rejects.toMatchObject({ status: 503 });
    expect(c1.calls).toHaveLength(1);
    expect(c1.calls[0]!.body).toEqual({ login: 12345, server: 'Exness-MT5Real8', readOnly: true });
    const c2 = client([
      { status: 200, body: { id: 'L1', status: 'open', accountId: null } }, { status: 200, body: { id: 'L1', status: 'connecting', accountId: ACC } },
      { status: 200, body: { id: 'L1', status: 'connected', accountId: ACC } },
    ]);
    const done = await c2.zeta.connectLinks.waitUntilDone('L1', { intervalMs: 1 });
    expect([done.status, done.accountId]).toEqual(['connected', ACC]);
    expect(c2.calls).toHaveLength(3);
    for (const status of ['refused', 'used_up', 'expired', 'revoked']) {
      const c = client([{ status: 200, body: { id: 'L1', status, lastError: 'account_exists' } }]);
      expect((await c.zeta.connectLinks.waitUntilDone('L1')).status).toBe(status);
    }
    const c3 = client(Array.from({ length: 50 }, () => ({ status: 200, body: { id: 'L1', status: 'open' } })));
    const e = (await c3.zeta.connectLinks.waitUntilDone('L1', { timeoutMs: 20, intervalMs: 5 }).catch((x) => x)) as ZetaError;
    expect(e).toBeInstanceOf(ZetaError);
    expect([e.code, (e.details as { link: { status: string } }).link.status]).toEqual(['timeout', 'open']);
    const c4 = client([{ status: 403, body: apiError('account_key') }]);
    await expect(c4.zeta.connectLinks.list()).rejects.toMatchObject({ status: 403, code: 'account_key' });
  });

  it('risk rules: read, set, reset, remove', async () => {
    const risk = { accountId: ACC, rules: { action: 'close_all' }, state: { breached: false, dailyLoss: { remaining: 3750 } } };
    const { zeta, calls } = client([{ status: 200, body: risk }, { status: 200, body: risk }, { status: 200, body: risk }, { status: 204 }]);
    const acc = zeta.account(ACC);
    expect((await acc.risk()).state?.dailyLoss?.remaining).toBe(3750);
    expect([calls[0]!.method, calls[0]!.url]).toEqual(['GET', `https://api.test/v1/accounts/${ACC}/risk`]);
    await acc.setRisk({ dailyLoss: { percent: 5 }, maxDrawdown: { amount: 4000, mode: 'trailing' }, action: 'close_all' });
    expect([calls[1]!.method, calls[1]!.url]).toEqual(['PUT', `https://api.test/v1/accounts/${ACC}/risk`]);
    expect(calls[1]!.body).toEqual({ dailyLoss: { percent: 5 }, maxDrawdown: { amount: 4000, mode: 'trailing' }, action: 'close_all' });
    expect((await acc.resetRisk()).accountId).toBe(ACC);
    expect([calls[2]!.method, calls[2]!.url]).toEqual(['POST', `https://api.test/v1/accounts/${ACC}/risk/reset`]);
    expect(await acc.deleteRisk()).toBeUndefined();
    expect([calls[3]!.method, calls[3]!.url]).toEqual(['DELETE', `https://api.test/v1/accounts/${ACC}/risk`]);
  });

  it('sleep, the account\'s idle timeout and workspace settings', async () => {
    const { zeta, calls } = client([
      { status: 200, body: { id: ACC, status: 'sleeping', statusReason: 'manual' } }, { status: 200, body: { id: ACC, sleepAfterMinutes: 5 } }, { status: 200, body: { id: ACC, sleepAfterMinutes: null } },
      { status: 200, body: { sleepAfterMinutes: 120 } }, { status: 200, body: { sleepAfterMinutes: 10 } }, { status: 200, body: { id: ACC, status: 'sleeping' } },
    ]);
    expect((await zeta.accounts.sleep(ACC)).status).toBe('sleeping');
    expect([calls[0]!.method, calls[0]!.url]).toEqual(['POST', expect.stringMatching(new RegExp(`/v1/accounts/${ACC}/sleep$`))]);
    await zeta.accounts.update(ACC, { sleepAfterMinutes: 5 });
    expect(calls[1]!.method).toBe('PATCH');
    expect(calls[1]!.url).toMatch(new RegExp(`/v1/accounts/${ACC}$`));
    await zeta.accounts.update(ACC, { sleepAfterMinutes: null });
    expect((await zeta.settings()).sleepAfterMinutes).toBe(120);
    expect(calls[3]!.url).toMatch(/\/v1\/settings$/);
    await zeta.updateSettings({ sleepAfterMinutes: 10 });
    expect(calls[4]!.method).toBe('PATCH');
    expect((await zeta.account(ACC).sleep()).status).toBe('sleeping');
    expect(calls[5]!.url).toMatch(/\/sleep$/);
  });

  it('returns undefined for 204', async () => {
    const { zeta, calls } = client([{ status: 204 }]);
    await expect(zeta.accounts.delete(ACC)).resolves.toBeUndefined();
    expect(calls[0]!.method).toBe('DELETE');
  });
});

describe('errors', () => {
  it('maps the error body to ZetaError', async () => {
    const { zeta } = client([{ status: 409, body: apiError('account_not_connected', { details: { status: 'waking' } }) }]);
    const err = (await zeta.account(ACC).positions().catch((e) => e)) as ZetaError;
    expect(err).toBeInstanceOf(ZetaError);
    expect(err).toMatchObject({ status: 409, code: 'account_not_connected', message: 'msg account_not_connected', requestId: 'req-1' });
    expect(err.details).toEqual({ status: 'waking' });
  });

  it('a key limited to accounts gets 403 account_key outside its accounts', async () => {
    const { zeta, calls } = client([{ status: 403, body: apiError('account_key') }, { status: 403, body: apiError('account_key') }]);
    const e = (await zeta.keys.create({ name: 'n', accountIds: [ACC] }).catch((x) => x)) as ZetaError;
    expect(e).toBeInstanceOf(ZetaError);
    expect([e.status, e.code, e.retryable]).toEqual([403, 'account_key', false]);
    await expect(zeta.usage()).rejects.toMatchObject({ status: 403, code: 'account_key' });
    expect(calls).toHaveLength(2); // a refusal is never retried
  });

  it('copes with a non-JSON error answer', async () => {
    const zeta = new Zeta({ apiKey: 'k', fetch: async () => new Response('<html>not here</html>', { status: 404 }) });
    const err = (await zeta.accounts.get(ACC).catch((e) => e)) as ZetaError;
    expect(err).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('exposes the rejected order record', async () => {
    const rec = order({ status: 'rejected', error: { code: 'invalid_stops', message: 'Invalid stops' } });
    const { zeta, calls } = client([{ status: 422, body: apiError('invalid_stops', { details: { order: rec } }) }]);
    const err = (await zeta.account(ACC).placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: 2 }).catch((e) => e)) as ZetaError;
    expect(err.code).toBe('invalid_stops');
    expect(err.order?.status).toBe('rejected');
    expect(err.idempotencyKey).toBe(calls[0]!.headers['idempotency-key']);
    expect(calls).toHaveLength(1);
  });
});

describe('retries', () => {
  it('retries a GET on 503, 429 and network errors', async () => {
    const { zeta, calls } = client([
      { status: 503, body: apiError('snapshot_pending') },
      new TypeError('fetch failed'),
      { status: 429, body: apiError('busy'), headers: { 'Retry-After': '0' } },
      { status: 200, body: { id: ACC, status: 'connected' } },
    ]);
    const a = await zeta.accounts.get(ACC);
    expect(a.status).toBe('connected');
    expect(calls).toHaveLength(4);
  });

  it('gives up after maxRetries', async () => {
    const { zeta, calls } = client([503, 503, 503].map((s) => ({ status: s, body: apiError('unavailable') })), { maxRetries: 2 });
    const err = (await zeta.accounts.get(ACC).catch((e) => e)) as ZetaError;
    expect(err.code).toBe('unavailable');
    expect(calls).toHaveLength(3);
  });

  it('does not retry 4xx answers', async () => {
    const { zeta, calls } = client([{ status: 404, body: apiError('not_found') }]);
    await expect(zeta.accounts.get(ACC)).rejects.toMatchObject({ code: 'not_found' });
    expect(calls).toHaveLength(1);
  });

  it('never retries non-idempotent writes (create account)', async () => {
    const { zeta, calls } = client([{ status: 503, body: apiError('unavailable') }]);
    await expect(zeta.accounts.create({ login: 1, password: 'p', server: 'S' })).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
  });

  it('never retries a network error on create either', async () => {
    const { zeta, calls } = client([new TypeError('socket hang up')]);
    await expect(zeta.accounts.create({ login: 1, password: 'p', server: 'S' })).rejects.toMatchObject({ status: 0, code: 'network_error' });
    expect(calls).toHaveLength(1);
  });

  it('times out an attempt and retries a GET', async () => {
    let n = 0;
    const zeta = new Zeta({
      apiKey: 'k', timeoutMs: 20, retryBaseMs: 1, retryMaxMs: 2,
      fetch: (_u, init) => new Promise((resolve, reject) => {
        if (++n === 2) return resolve(new Response(JSON.stringify({ id: 'x' }), { status: 200 }));
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    });
    await expect(zeta.accounts.get(ACC)).resolves.toEqual({ id: 'x' });
    expect(n).toBe(2);
  });

  it('stops at once when the caller aborts', async () => {
    const ctl = new AbortController();
    const zeta = new Zeta({
      apiKey: 'k',
      fetch: (_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    const p = zeta.accounts.get(ACC, { signal: ctl.signal });
    ctl.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted', status: 0 });
  });
});

describe('trading and idempotency', () => {
  it('generates a key, defaults type to market and reuses the key on every retry', async () => {
    const { zeta, calls } = client([
      new TypeError('network down'),
      { status: 502, body: apiError('broker_error') },
      { status: 429, body: apiError('rate_limited') },
      { status: 201, body: order() },
    ]);
    const o = await zeta.account(ACC).placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 });
    expect(o.position).toBe(123);
    expect(calls).toHaveLength(4);
    const keys = new Set(calls.map((c) => c.headers['idempotency-key']));
    expect(keys.size).toBe(1);
    expect([...keys][0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0]!.body).toEqual({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 });
    expect(calls[0]!.headers['content-type']).toBe('application/json');
  });

  it('uses a new key for each new trade', async () => {
    const { zeta, calls } = client([{ status: 201, body: order() }, { status: 201, body: order() }]);
    const acc = zeta.account(ACC);
    await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 });
    await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 });
    expect(calls[0]!.headers['idempotency-key']).not.toBe(calls[1]!.headers['idempotency-key']);
  });

  it('uses the caller key and checks it locally', async () => {
    const { zeta, calls } = client([{ status: 201, body: order() }]);
    const acc = zeta.account(ACC);
    await acc.closePosition(123, {}, { idempotencyKey: 'my-key-0001' });
    expect(calls[0]!.headers['idempotency-key']).toBe('my-key-0001');
    expect(calls[0]!.url).toMatch(/\/positions\/123\/close$/);
    expect(calls[0]!.body).toEqual({});
    await expect(acc.closePosition(123, {}, { idempotencyKey: 'bad key' })).rejects.toMatchObject({ code: 'invalid_idempotency_key' });
    await expect(acc.closePosition(-1)).rejects.toMatchObject({ code: 'validation_failed' });
    expect(calls).toHaveLength(1);
  });

  it('does not retry a recorded rejection (same key would only replay it)', async () => {
    const rec = order({ status: 'rejected', error: { code: 'busy', message: 'busy' } });
    const { zeta, calls } = client([{ status: 429, body: apiError('busy', { details: { order: rec } }) }]);
    await expect(zeta.account(ACC).placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 })).rejects.toMatchObject({ code: 'busy' });
    expect(calls).toHaveLength(1);
  });

  it('does not retry idempotency_key_reused', async () => {
    const { zeta, calls } = client([{ status: 409, body: apiError('idempotency_key_reused') }]);
    await expect(zeta.account(ACC).placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 }, { idempotencyKey: 'k-12345678' }))
      .rejects.toMatchObject({ code: 'idempotency_key_reused', idempotencyKey: 'k-12345678' });
    expect(calls).toHaveLength(1);
  });

  it('returns a 202 order (outcome unknown) without retrying', async () => {
    const { zeta, calls } = client([{ status: 202, body: order({ status: 'unknown' }) }]);
    const o = await zeta.account(ACC).placeOrder({ symbol: 'EURUSD', side: 'sell', type: 'limit', price: 1.2, volume: 0.02, expiration: new Date('2027-01-01T00:00:00Z') });
    expect(o.status).toBe('unknown');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({ type: 'limit', price: 1.2, expiration: '2027-01-01T00:00:00.000Z' });
  });

  it('sends adjustStops when asked', async () => {
    const { zeta, calls } = client([1, 2, 3].map(() => ({ status: 200, body: order({ status: 'done' }) })));
    const acc = zeta.account(ACC);
    await acc.modifyPosition(5, { sl: 1.1, adjustStops: true });
    await acc.modifyOrder(6, { tp: 1.3, adjustStops: true });
    await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: 1.1, adjustStops: true });
    expect(calls[0]!.body).toEqual({ sl: 1.1, adjustStops: true });
    expect(calls[1]!.body).toEqual({ tp: 1.3, adjustStops: true });
    expect(calls[2]!.body).toMatchObject({ sl: 1.1, adjustStops: true });
  });

  it('places and changes stop-limit orders, and sends stops as a distance', async () => {
    const { zeta, calls } = client([
      { status: 201, body: order({ status: 'placed', stopLimitPrice: 1.099, sl: 1.094 }) },
      { status: 200, body: order({ status: 'done' }) }, { status: 200, body: order({ status: 'done' }) }, { status: 201, body: order() },
    ]);
    const acc = zeta.account(ACC);
    const o = await acc.placeOrder({
      symbol: 'EURUSD', side: 'buy', type: 'stop_limit', volume: 0.01, price: 1.1, stopLimitPrice: 1.099, sl: 50, slUnits: 'pips', tp: 100, tpUnits: 'points',
    });
    expect([o.stopLimitPrice, o.sl]).toEqual([1.099, 1.094]);
    await acc.modifyOrder(6, { stopLimitPrice: 1.0985, sl: 25, slUnits: 'money' });
    await acc.modifyPosition(5, { sl: 1, slUnits: 'balance_percent', tp: null });
    await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: 1.09 });
    expect(calls[0]!.body).toEqual({
      symbol: 'EURUSD', side: 'buy', type: 'stop_limit', volume: 0.01, price: 1.1, stopLimitPrice: 1.099, sl: 50, slUnits: 'pips', tp: 100, tpUnits: 'points',
    });
    expect(calls[1]!.body).toEqual({ stopLimitPrice: 1.0985, sl: 25, slUnits: 'money' });
    expect(calls[2]!.body).toEqual({ sl: 1, tp: null, slUnits: 'balance_percent' });
    // Nothing new is sent unless asked for.
    expect(calls[3]!.body).toEqual({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, sl: 1.09 });
  });

  it('closes a position by an opposite one, with one key across retries', async () => {
    const { zeta, calls } = client([
      new TypeError('fetch failed'),
      { status: 201, body: order({ action: 'close_by', filledVolume: 0.01, remainingVolume: 0.02 }) },
    ]);
    const acc = zeta.account(ACC);
    const o = await acc.closePositionBy(123, 456);
    expect([o.action, o.remainingVolume]).toEqual(['close_by', 0.02]);
    expect(`${calls[1]!.method} ${new URL(calls[1]!.url).pathname}`).toBe(`POST /v1/accounts/${ACC}/positions/123/close-by`);
    expect(calls[1]!.body).toEqual({ by: 456 });
    expect(calls[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0]!.headers['idempotency-key']).toBe(calls[1]!.headers['idempotency-key']);
    for (const bad of [0, -5, 1.5, Number.NaN]) {
      await expect(acc.closePositionBy(123, bad)).rejects.toMatchObject({ code: 'validation_failed' });
    }
    expect(calls).toHaveLength(2);
  });

  it('closes all positions, or those of a symbol and side', async () => {
    const rejected = order({ id: 'o2', action: 'close', status: 'rejected', error: { code: 'market_closed', message: 'Market closed' } });
    const { zeta, calls } = client([
      { status: 503, body: apiError('snapshot_pending') },
      { status: 200, body: { data: [order({ action: 'close' }), rejected], closed: 1, failed: 1 } },
      { status: 200, body: { data: [], closed: 0, failed: 0 } },
    ]);
    const acc = zeta.account(ACC);
    const r = await acc.closeAllPositions();
    expect([r.closed, r.failed, r.data.map((o) => o.status)]).toEqual([1, 1, ['filled', 'rejected']]);
    expect(`${calls[0]!.method} ${new URL(calls[0]!.url).pathname}`).toBe(`POST /v1/accounts/${ACC}/positions/close`);
    expect(calls[0]!.body).toEqual({});
    // The retry after the 503 carries the same key.
    expect(calls[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0]!.headers['idempotency-key']).toBe(calls[1]!.headers['idempotency-key']);
    expect((await acc.closeAllPositions({ symbol: 'EURUSD', side: 'buy', comment: 'flat' }, { idempotencyKey: 'flat-0001' })).closed).toBe(0);
    expect(calls[2]!.body).toEqual({ symbol: 'EURUSD', side: 'buy', comment: 'flat' });
    expect(calls[2]!.headers['idempotency-key']).toBe('flat-0001');
    await expect(acc.closeAllPositions({}, { idempotencyKey: 'bad key' })).rejects.toMatchObject({ code: 'invalid_idempotency_key' });
    expect(calls).toHaveLength(3);
  });

  it('sends the other trading calls with a key', async () => {
    const { zeta, calls } = client([1, 2, 3, 4].map(() => ({ status: 200, body: order({ status: 'done' }) })));
    const acc = zeta.account(ACC);
    await acc.modifyPosition(5, { sl: 1.1, tp: null });
    await acc.modifyOrder(6, { price: 1.3 });
    await acc.cancelOrder(7);
    await acc.getOrder('o1');
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      `PATCH /v1/accounts/${ACC}/positions/5`,
      `PATCH /v1/accounts/${ACC}/orders/6`,
      `DELETE /v1/accounts/${ACC}/orders/7`,
      `GET /v1/accounts/${ACC}/orders/o1`,
    ]);
    expect(calls[0]!.body).toEqual({ sl: 1.1, tp: null });
    expect(calls[2]!.body).toBeUndefined();
    expect(calls.slice(0, 3).every((c) => !!c.headers['idempotency-key'])).toBe(true);
    expect(calls[3]!.headers['idempotency-key']).toBeUndefined();
  });

  it('a trade that never got an answer reports its key', async () => {
    const { zeta } = client([new TypeError('x'), new TypeError('x')], { maxRetries: 1 });
    const err = (await zeta.account(ACC).placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 }).catch((e) => e)) as ZetaError;
    expect(err.code).toBe('network_error');
    expect(err.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('accounts', () => {
  it('waitUntilConnected polls until connected', async () => {
    const { zeta, calls } = client([
      { status: 200, body: { id: ACC, status: 'provisioning', statusReason: 'host_starting' } },
      { status: 200, body: { id: ACC, status: 'connecting', statusReason: null } },
      { status: 200, body: { id: ACC, status: 'connected', statusReason: null } },
    ]);
    const seen: string[] = [];
    const a = await zeta.accounts.waitUntilConnected(ACC, { intervalMs: 1, onStatus: (x) => seen.push(x.status) });
    expect(a.status).toBe('connected');
    expect(seen).toEqual(['provisioning', 'connecting', 'connected']);
    expect(calls).toHaveLength(3);
  });

  it('waitUntilConnected fails fast on auth_failed and stopped, and times out', async () => {
    const c1 = client([{ status: 200, body: { id: ACC, status: 'auth_failed' } }]);
    await expect(c1.zeta.accounts.waitUntilConnected(ACC)).rejects.toMatchObject({ code: 'auth_failed' });
    const c2 = client([{ status: 200, body: { id: ACC, status: 'stopped', statusReason: 'broker_not_supported' } }]);
    await expect(c2.zeta.account(ACC).waitUntilConnected()).rejects.toMatchObject({ code: 'account_stopped' });
    const c3 = client(Array.from({ length: 50 }, () => ({ status: 200, body: { id: ACC, status: 'provisioning' } })));
    await expect(c3.zeta.accounts.waitUntilConnected(ACC, { timeoutMs: 20, intervalMs: 5 })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('listAll follows nextCursor', async () => {
    const { zeta, calls } = client([
      { status: 200, body: { data: [{ id: 'a' }], nextCursor: 'c1' } },
      { status: 200, body: { data: [{ id: 'b' }], nextCursor: null } },
    ]);
    const ids: string[] = [];
    for await (const a of zeta.accounts.listAll({ limit: 1 })) ids.push(a.id);
    expect(ids).toEqual(['a', 'b']);
    expect(calls[1]!.url).toContain('cursor=c1');
  });

  it('create / updateCredentials send the body', async () => {
    const { zeta, calls } = client([{ status: 201, body: { id: ACC } }, { status: 200, body: { id: ACC } }]);
    await zeta.accounts.create({ login: 123, password: 'pw', server: 'Exness-MT5Trial9', platform: 'mt4' });
    await zeta.accounts.updateCredentials(ACC, { password: 'pw2' });
    expect(calls[0]!.body).toEqual({ login: 123, password: 'pw', server: 'Exness-MT5Trial9', platform: 'mt4' });
    expect(calls[1]!.method).toBe('PATCH');
    expect(calls[1]!.url).toMatch(/\/credentials$/);
  });

  it('read-only accounts: readOnly goes in the body', async () => {
    const { zeta, calls } = client([{ status: 201, body: { id: ACC } }, { status: 200, body: { id: ACC } }]);
    await zeta.accounts.create({ login: 123, password: 'investor-pw', server: 'Exness-MT5Trial9', readOnly: true });
    await zeta.accounts.updateCredentials(ACC, { password: 'master-pw', readOnly: false });
    expect(calls[0]!.body).toEqual({ login: 123, password: 'investor-pw', server: 'Exness-MT5Trial9', readOnly: true });
    expect(calls[1]!.body).toEqual({ password: 'master-pw', readOnly: false });
  });

  it('tags: create, update, setTags, list by tag and status', async () => {
    const { zeta, calls } = client([
      { status: 201, body: { id: ACC, tags: ['vip', 'cohort:2027-01'] } }, { status: 200, body: { id: ACC, tags: ['vip'] } }, { status: 200, body: { id: ACC, tags: [] } },
      { status: 200, body: { id: ACC, tags: ['a'], sleepAfterMinutes: 5 } }, { status: 200, body: { data: [{ id: ACC, tags: ['vip'] }], nextCursor: null } },
      { status: 200, body: { data: [], nextCursor: null } }, { status: 200, body: { data: [], nextCursor: null } },
    ]);
    const made = await zeta.accounts.create({ login: 123, password: 'pw', server: 'Exness-MT5Trial9', tags: ['vip', 'cohort:2027-01'] });
    expect(made.tags).toEqual(['vip', 'cohort:2027-01']);
    expect(calls[0]!.body).toEqual({ login: 123, password: 'pw', server: 'Exness-MT5Trial9', tags: ['vip', 'cohort:2027-01'] });
    expect((await zeta.accounts.update(ACC, { tags: ['vip'] })).tags).toEqual(['vip']);
    expect([calls[1]!.method, calls[1]!.url, calls[1]!.body]).toEqual(['PATCH', `https://api.test/v1/accounts/${ACC}`, { tags: ['vip'] }]);
    expect((await zeta.accounts.setTags(ACC, [])).tags).toEqual([]);
    expect([calls[2]!.method, calls[2]!.url, calls[2]!.body]).toEqual(['PATCH', `https://api.test/v1/accounts/${ACC}`, { tags: [] }]);
    await zeta.accounts.update(ACC, { sleepAfterMinutes: 5, tags: ['a'] });
    expect(calls[3]!.body).toEqual({ sleepAfterMinutes: 5, tags: ['a'] });
    expect((await zeta.accounts.list({ tag: 'vip', status: 'sleeping', limit: 10 })).data[0]!.tags).toEqual(['vip']);
    expect(calls[4]!.url).toBe('https://api.test/v1/accounts?limit=10&tag=vip&status=sleeping');
    await zeta.accounts.list({ tag: ['vip', 'cohort:2027-01'] });
    expect(calls[5]!.url).toBe('https://api.test/v1/accounts?tag=vip%2Ccohort%3A2027-01');
    for await (const _ of zeta.accounts.listAll({ tag: ['a', 'b'], status: 'connected' })) void _;
    expect(calls[6]!.url).toBe('https://api.test/v1/accounts?tag=a%2Cb&status=connected');
  });

  it('wake: one account, retried like sleep', async () => {
    const waking = { id: ACC, status: 'provisioning', statusReason: 'waking' };
    const { zeta, calls } = client([{ status: 503, body: apiError('unavailable') }, { status: 200, body: waking }, { status: 200, body: { id: ACC, status: 'connected' } }]);
    expect(await zeta.accounts.wake(ACC)).toEqual(waking);
    expect(calls).toHaveLength(2);
    expect([calls[1]!.method, calls[1]!.url, calls[1]!.body]).toEqual(['POST', `https://api.test/v1/accounts/${ACC}/wake`, {}]);
    expect((await zeta.account(ACC).wake()).status).toBe('connected');
    expect(calls[2]!.url).toBe(`https://api.test/v1/accounts/${ACC}/wake`);
  });

  it('bulkAdd: one call, failures are data, never sent twice', async () => {
    const answer = {
      data: [
        { index: 0, id: ACC, ok: true, account: { id: ACC, status: 'provisioning', tags: ['cohort:2027-01'] } },
        { index: 1, id: null, ok: false, error: { code: 'account_exists', message: 'msg', details: { accountId: 'x' } } },
      ],
      succeeded: 1, failed: 1,
    };
    const { zeta, calls } = client([{ status: 200, body: answer }]);
    const list = [
      { login: 1, password: 'a', server: 'S-1', tags: ['cohort:2027-01'] },
      { login: 2, password: 'b', server: 'S-1', platform: 'mt4' as const, tags: ['cohort:2027-01'] },
    ];
    const res = await zeta.accounts.bulkAdd(list);
    expect(res).toEqual(answer);
    expect([res.succeeded, res.failed, res.data[0]!.account?.tags, res.data[1]!.error?.code]).toEqual([1, 1, ['cohort:2027-01'], 'account_exists']);
    expect([calls[0]!.method, calls[0]!.url, calls[0]!.body]).toEqual(['POST', 'https://api.test/v1/bulk/accounts', { accounts: list }]);
    const c2 = client([{ status: 503, body: apiError('unavailable') }, { status: 200, body: answer }]);
    await expect(c2.zeta.accounts.bulkAdd(list)).rejects.toMatchObject({ status: 503 });
    expect(c2.calls).toHaveLength(1);
    const c3 = client([new Error('socket hang up'), { status: 200, body: answer }]);
    await expect(c3.zeta.accounts.bulkAdd(list)).rejects.toMatchObject({ code: 'network_error' });
    expect(c3.calls).toHaveLength(1);
  });

  it('bulkWake / bulkSleep: by ids, by tag with a cursor', async () => {
    const one = (status: string) => ({ id: ACC, ok: true, account: { id: ACC, status } });
    const { zeta, calls } = client([
      { status: 200, body: { data: [one('provisioning')], succeeded: 1, failed: 0 } },
      { status: 200, body: { data: [one('sleeping')], succeeded: 1, failed: 0, nextCursor: 'c1' } },
      { status: 200, body: { data: [{ id: ACC, ok: false, error: { code: 'order_in_progress', message: 'm' } }], succeeded: 0, failed: 1, nextCursor: null } },
      { status: 503, body: apiError('unavailable') }, { status: 200, body: { data: [], succeeded: 0, failed: 0, nextCursor: null } },
    ]);
    expect((await zeta.accounts.bulkWake({ accountIds: [ACC] })).succeeded).toBe(1);
    expect([calls[0]!.method, calls[0]!.url, calls[0]!.body]).toEqual(['POST', 'https://api.test/v1/bulk/accounts/wake', { accountIds: [ACC] }]);
    let cursor: string | undefined;
    const seen: boolean[] = [];
    do {
      const page = await zeta.accounts.bulkSleep({ tag: 'vip', cursor });
      for (const r of page.data) seen.push(r.ok);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([true, false]);
    expect([calls[1]!.url, calls[1]!.body]).toEqual(['https://api.test/v1/bulk/accounts/sleep', { tag: 'vip' }]);
    expect(calls[2]!.body).toEqual({ tag: 'vip', cursor: 'c1' });
    expect((await zeta.accounts.bulkWake({ tag: 'vip' })).data).toEqual([]);
    expect(calls).toHaveLength(5); // a 503 on wake or sleep is sent again
  });

  it('requires an apiKey', () => {
    expect(() => new Zeta({ apiKey: '' })).toThrow(ZetaError);
  });
});

describe('release 0.2.0', () => {
  it('SDK_VERSION is the version in package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(SDK_VERSION).toBe(pkg.version);
    expect(SDK_VERSION).toBe('0.2.0');
  });

  it('closeAllPositions waits at least 100 s for the answer, other calls the configured time', async () => {
    const waits: number[] = [];
    const real = globalThis.setTimeout;
    const run = async (timeoutMs: number | undefined) => {
      const { zeta } = client([
        { status: 200, body: { data: [], errors: [], closed: 0, failed: 0 } },
        { status: 200, body: order() },
      ], timeoutMs === undefined ? {} : { timeoutMs });
      // Only the per-attempt timers are of interest: record their delays.
      globalThis.setTimeout = ((fn: () => void, ms?: number) => {
        waits.push(ms ?? 0);
        return real(fn, ms);
      }) as typeof setTimeout;
      try {
        await zeta.account(ACC).closeAllPositions();
        await zeta.account(ACC).closePosition(5);
      } finally {
        globalThis.setTimeout = real;
      }
    };
    await run(undefined);
    expect(waits).toEqual([100_000, 60_000]);
    waits.length = 0;
    await run(150_000);
    expect(waits).toEqual([150_000, 150_000]);
  });

  it('quotes keeps returning the list; quotesAnswer gives the whole answer with missing', async () => {
    const q = { symbol: 'EURUSD', brokerSymbol: 'EURUSD', bid: 1.1, ask: 1.2, spread: 10, time: 't' };
    const { zeta, calls } = client([
      { status: 200, body: { data: [q], missing: ['XAUUSD'] } },
      { status: 200, body: { data: [q], missing: ['XAUUSD'] } },
      { status: 200, body: { data: [q] } },
    ]);
    const acc = zeta.account(ACC);
    expect(await acc.quotes(['EURUSD', 'XAUUSD'])).toEqual([q]);
    expect(await acc.quotesAnswer(['EURUSD', 'XAUUSD'])).toEqual({ data: [q], missing: ['XAUUSD'] });
    // The API leaves `missing` out when every symbol has a price.
    expect(await acc.quotesAnswer('EURUSD')).toEqual({ data: [q], missing: [] });
    expect(calls[1]!.url).toBe(`https://api.test/v1/accounts/${ACC}/quotes?symbols=EURUSD%2CXAUUSD`);
  });

  it('balance() reads GET /v1/balance', async () => {
    const b = { balanceUsd: 9.42, low: false, perAccountHourUsd: 0.01, awakeAccounts: 2, hoursLeft: 471, autoTopup: false };
    const { zeta, calls } = client([{ status: 503, body: apiError('unavailable') }, { status: 200, body: b }]);
    const got = await zeta.balance();
    expect(got).toEqual(b);
    expect(got.hoursLeft).toBe(471);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET https://api.test/v1/balance', 'GET https://api.test/v1/balance']);
  });

  it('the new fields are typed: incomplete, hedging, stopsAdjusted, deal sl / tp / reason', async () => {
    const { zeta } = client([
      { status: 200, body: { asOf: 't', stale: false, incomplete: true, data: { balance: 1, hedging: false } } },
      { status: 200, body: order({ stopsAdjusted: true }) },
      { status: 200, body: { data: [{ ticket: 1, sl: null, tp: 1.2, reason: 'tp' }], truncated: false } },
    ]);
    const acc = zeta.account(ACC);
    const info = await acc.info();
    const incomplete: true | undefined = info.incomplete;
    const hedging: boolean | undefined = info.data.hedging;
    const adjusted: boolean = (await acc.getOrder('o1')).stopsAdjusted;
    const deal = (await acc.history.deals()).data[0]!;
    const levels: [number | null, number | null, string | null] = [deal.sl, deal.tp, deal.reason];
    expect([incomplete, hedging, adjusted, levels]).toEqual([true, false, true, [null, 1.2, 'tp']]);
  });

  it('order bodies carry only the fields the API knows, without nulls', async () => {
    const loose = {
      symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: null, tp: 1.2, expiration: null, price: undefined,
      comment: 'c', clientRef: 'r', op: 'cancelOrder', accountId: 'other', ticket: 9, idempotencyKey: 'x', id: 7, extra: 1,
    } as unknown as Parameters<typeof placeBody>[0];
    expect(placeBody(loose)).toEqual({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, tp: 1.2, comment: 'c', clientRef: 'r' });
    expect(placeBody({
      symbol: 'EURUSD', side: 'sell', type: 'stop_limit', volume: 1, price: 1.1, stopLimitPrice: 1.09, sl: 50, tp: 100, slUnits: 'pips', tpUnits: 'pips',
      adjustStops: true, deviation: 5, expiration: new Date('2027-01-05T00:00:00Z'), comment: 'c', clientRef: 'r',
    })).toEqual({
      symbol: 'EURUSD', side: 'sell', type: 'stop_limit', volume: 1, price: 1.1, stopLimitPrice: 1.09, sl: 50, tp: 100, slUnits: 'pips', tpUnits: 'pips',
      adjustStops: true, deviation: 5, expiration: '2027-01-05T00:00:00.000Z', comment: 'c', clientRef: 'r',
    });
    expect(closeBody({ volume: 0.5, comment: 'c', accountId: 'other', ticket: 9 } as never)).toEqual({ volume: 0.5, comment: 'c' });
    expect(closeBody({ volume: null } as never)).toEqual({});
    const { zeta, calls } = client([{ status: 201, body: order() }, { status: 200, body: order() }]);
    await zeta.account(ACC).placeOrder(loose);
    await zeta.account(ACC).closePosition(5, { volume: 0.5, junk: true } as never);
    expect(calls[0]!.body).toEqual({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, tp: 1.2, comment: 'c', clientRef: 'r' });
    expect(calls[1]!.body).toEqual({ volume: 0.5 });
  });
});
