import { describe, expect, it } from 'vitest';
import { Zeta, ZetaError } from '../src/index.js';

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

  it('requires an apiKey', () => {
    expect(() => new Zeta({ apiKey: '' })).toThrow(ZetaError);
  });
});
