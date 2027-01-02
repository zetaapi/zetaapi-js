import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { Zeta, type ZetaError, type ZetaSocket } from '../src/index.js';

type Msg = Record<string, unknown>;
interface Conn { ws: WebSocket; auth: string | undefined; msgs: Msg[] }

let wss: WebSocketServer | undefined;
let sockets: ZetaSocket[] = [];
afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
  wss = undefined;
});

/** A small fake of the Zeta WebSocket API; `onMsg` decides the answers. */
function startServer(onMsg: (c: Conn, m: Msg, conns: Conn[]) => void): Promise<{ base: string; conns: Conn[] }> {
  const conns: Conn[] = [];
  wss = new WebSocketServer({
    port: 0, host: '127.0.0.1',
    // Like Zeta: a wrong key in the header is refused at the upgrade (HTTP 401).
    verifyClient: (info, cb) => {
      const auth = info.req.headers.authorization;
      cb(auth === undefined || auth === 'Bearer zk_good', 401);
    },
  });
  wss.on('connection', (ws, req) => {
    const c: Conn = { ws, auth: req.headers.authorization, msgs: [] };
    conns.push(c);
    if (c.auth) ws.send(JSON.stringify({ type: 'ready' }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      c.msgs.push(m);
      if (m.op === 'auth') {
        if (m.key === 'zk_many') {
          // Like Zeta: a key limited to accounts that already holds its connections. No status in the answer.
          ws.send(JSON.stringify({ type: 'result', id: m.id, ok: false, error: { code: 'too_many_connections', message: 'At most 5 connections' } }));
          return ws.close(4429, 'too many connections');
        }
        if (m.key === 'zk_good') return ws.send(JSON.stringify({ type: 'result', id: m.id, ok: true, data: { authenticated: true } }));
        ws.send(JSON.stringify({ type: 'result', id: m.id, ok: false, error: { code: 'unauthorized', message: 'bad' } }));
        return ws.close(4401, 'unauthorized');
      }
      if (m.op === 'ping') return ws.send(JSON.stringify({ type: 'result', id: m.id, ok: true, data: { pong: true } }));
      onMsg(c, m, conns);
    });
  });
  return new Promise((resolve) =>
    wss!.on('listening', () => resolve({ base: `http://127.0.0.1:${(wss!.address() as AddressInfo).port}`, conns })),
  );
}

const reply = (c: Conn, m: Msg, data: unknown, extra: Msg = {}) => c.ws.send(JSON.stringify({ type: 'result', id: m.id, ok: true, data, ...extra }));
const fail = (c: Conn, m: Msg, error: Msg) => c.ws.send(JSON.stringify({ type: 'result', id: m.id, ok: false, error }));

const open = (base: string, opts: Parameters<Zeta['ws']>[0] = {}, key = 'zk_good') => {
  const s = new Zeta({ apiKey: key, baseUrl: base }).ws({ WebSocket: WebSocket as never, ...opts });
  sockets.push(s);
  return s;
};

describe('ZetaSocket', () => {
  it('authenticates with the header (ws package) and matches answers by id, out of order', async () => {
    const held: [Conn, Msg][] = [];
    const { base, conns } = await startServer((c, m) => {
      if (m.op === 'order') {
        held.push([c, m]);
        if (held.length === 2) for (const [cc, mm] of held.reverse()) reply(cc, mm, { id: `ord-${String(mm.symbol)}`, status: 'filled' }, { status: 201 });
      }
    });
    const s = open(base);
    const [a, b] = await Promise.all([
      s.placeOrder('acc', { symbol: 'EURUSD', side: 'buy', volume: 0.01 }),
      s.placeOrder('acc', { symbol: 'XAUUSD', side: 'sell', volume: 0.02 }, { idempotencyKey: 'key-00000001' }),
    ]);
    expect(a.id).toBe('ord-EURUSD');
    expect(b.id).toBe('ord-XAUUSD');
    expect(conns[0]!.auth).toBe('Bearer zk_good');
    const orders = conns[0]!.msgs.filter((m) => m.op === 'order');
    expect(orders[0]).toMatchObject({ op: 'order', accountId: 'acc', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 });
    expect(String(orders[0]!.idempotencyKey)).toMatch(/^[0-9a-f-]{36}$/);
    expect(orders[1]!.idempotencyKey).toBe('key-00000001');
  });

  it('authenticates with a first message when asked (browser style)', async () => {
    const { base, conns } = await startServer((c, m) => m.op === 'subscribe' && reply(c, m, { accountId: m.accountId, symbols: m.symbols }));
    const s = open(base, { auth: 'message' });
    const r = await s.subscribe('acc', ['EURUSD']);
    expect(r).toEqual({ accountId: 'acc', symbols: ['EURUSD'] });
    expect(conns[0]!.auth).toBeUndefined();
    expect(conns[0]!.msgs[0]).toMatchObject({ op: 'auth', key: 'zk_good' });
  });

  it('works with the global WebSocket (Node 22+) using message auth', async () => {
    if (!(globalThis as { WebSocket?: unknown }).WebSocket) return;
    const { base, conns } = await startServer(() => {});
    const s = new Zeta({ apiKey: 'zk_good', baseUrl: base }).ws();
    sockets.push(s);
    await s.ping();
    expect(conns[0]!.msgs[0]).toMatchObject({ op: 'auth' });
  });

  it('dispatches events to listeners and per-account handlers', async () => {
    const { base } = await startServer((c, m) => {
      if (m.op !== 'subscribe') return;
      reply(c, m, { accountId: m.accountId, symbols: ['EURUSD'] });
      c.ws.send(JSON.stringify({ type: 'status', accountId: m.accountId, data: { status: 'connected', statusReason: null } }));
      c.ws.send(JSON.stringify({ type: 'tick', accountId: m.accountId, data: { symbol: 'EURUSD', bid: 1.1, ask: 1.2 } }));
    });
    const s = open(base);
    const all: string[] = [];
    const mine: number[] = [];
    s.on('tick', (t, accountId) => all.push(`${accountId}:${t.symbol}`));
    s.on('status', (e) => all.push(e.status));
    await s.subscribe('A', ['EURUSD'], { onTick: (t) => mine.push(t.bid) });
    await waitFor(() => all.length >= 2 && mine.length >= 1);
    expect(all).toEqual(['connected', 'A:EURUSD']);
    expect(mine).toEqual([1.1]);
  });

  it('maps error results to ZetaError with status, code and details', async () => {
    const { base } = await startServer((c, m) => {
      fail(c, m, { code: 'invalid_stops', message: 'Invalid stops', status: 422, details: { order: { id: 'o', status: 'rejected' } } });
    });
    const s = open(base);
    const err = (await s.placeOrder('acc', { symbol: 'EURUSD', side: 'buy', volume: 0.01 }).catch((e) => e)) as ZetaError;
    expect(err).toMatchObject({ status: 422, code: 'invalid_stops', message: 'Invalid stops' });
    expect(err.order?.status).toBe('rejected');
    expect(err.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sends closeBy, stop-limit orders and stops as a distance', async () => {
    const { base, conns } = await startServer((c, m) => {
      reply(c, m, { id: 'ord-1', action: m.op === 'closeBy' ? 'close_by' : 'place', status: 'filled' }, { status: 201 });
    });
    const s = open(base);
    const o = await s.closePositionBy('acc', 11, 22, { idempotencyKey: 'key-00000002' });
    await s.placeOrder('acc', { symbol: 'EURUSD', side: 'buy', type: 'stop_limit', volume: 0.01, price: 1.1, stopLimitPrice: 1.099, sl: 50, slUnits: 'pips' });
    await s.modifyOrder('acc', 33, { stopLimitPrice: 1.098, tp: 20, tpUnits: 'money' });
    await s.modifyPosition('acc', 44, { sl: 1, slUnits: 'balance_percent' });
    await expect(s.closePositionBy('acc', 11, 0)).rejects.toMatchObject({ code: 'validation_failed' });
    expect(o.action).toBe('close_by');
    const sent = conns[0]!.msgs.map(({ id: _id, ...m }) => m);
    expect(sent).toHaveLength(4);
    expect(sent[0]).toEqual({ op: 'closeBy', accountId: 'acc', ticket: 11, by: 22, idempotencyKey: 'key-00000002' });
    expect(sent[1]).toMatchObject({ op: 'order', type: 'stop_limit', price: 1.1, stopLimitPrice: 1.099, sl: 50, slUnits: 'pips' });
    expect(sent[2]).toMatchObject({ op: 'modifyOrder', ticket: 33, stopLimitPrice: 1.098, tp: 20, tpUnits: 'money' });
    expect(sent[3]).toMatchObject({ op: 'modifyPosition', ticket: 44, sl: 1, slUnits: 'balance_percent' });
  });

  it('reconnects, subscribes again and resends an unanswered trade with the same key', async () => {
    const { base, conns } = await startServer((c, m, all) => {
      if (m.op === 'subscribe') return reply(c, m, { accountId: m.accountId, symbols: m.symbols ?? [] });
      if (m.op === 'order') {
        if (all.indexOf(c) === 0) return c.ws.terminate(); // the first connection dies before answering
        reply(c, m, { id: 'ord-1', status: 'filled' }, { status: 201 });
      }
    });
    const s = open(base, { maxReconnectDelayMs: 20 });
    const events: string[] = [];
    s.on('open', () => events.push('open'));
    s.on('close', (i) => events.push(`close:${i.willReconnect}`));
    await s.subscribe('A', ['EURUSD']);
    await s.subscribe('B');
    const o = await s.placeOrder('A', { symbol: 'EURUSD', side: 'buy', volume: 0.01 });
    expect(o.id).toBe('ord-1');
    expect(conns).toHaveLength(2);
    const second = conns[1]!.msgs;
    expect(second.filter((m) => m.op === 'subscribe').map((m) => [m.accountId, m.symbols])).toEqual([['A', ['EURUSD']], ['B', undefined]]);
    const k1 = conns[0]!.msgs.find((m) => m.op === 'order')!.idempotencyKey;
    const k2 = second.find((m) => m.op === 'order')!.idempotencyKey;
    expect(k2).toBe(k1);
    expect(events).toEqual(['open', 'close:true', 'open']);
  });

  it('subscribes with candles and deals, delivers both and asks again after a reconnect', async () => {
    const { base, conns } = await startServer((c, m, all) => {
      if (m.op === 'subscribe') {
        reply(c, m, { accountId: m.accountId, symbols: m.symbols ?? [] });
        if (m.accountId !== 'A') return;
        c.ws.send(JSON.stringify({ type: 'candle', accountId: 'A', data: { symbol: 'EURUSD', timeframe: 'M1', complete: false } }));
        c.ws.send(JSON.stringify({ type: 'deal', accountId: 'A', data: { ticket: 77 } }));
        return;
      }
      if (m.op === 'order') {
        if (all.indexOf(c) === 0) return c.ws.terminate();
        reply(c, m, { id: 'ord-1', status: 'filled' }, { status: 201 });
      }
    });
    const s = open(base, { maxReconnectDelayMs: 20 });
    const all: string[] = [];
    const mine: (string | number)[] = [];
    s.on('candle', (c, accountId) => all.push(`${accountId}:${c.timeframe}`));
    s.on('deal', (d, accountId) => all.push(`${accountId}:${d.ticket}`));
    await s.subscribe('A', ['EURUSD'], { candles: ['M1', 'H1'], deals: true, onCandle: (c) => mine.push(c.timeframe), onDeal: (d) => mine.push(d.ticket) });
    await s.subscribe('B', ['EURUSD'], { onTick: () => undefined });
    await waitFor(() => mine.length >= 2);
    expect(mine.slice(0, 2)).toEqual(['M1', 77]);
    expect(all.slice(0, 2)).toEqual(['A:M1', 'A:77']);
    const first = conns[0]!.msgs.filter((m) => m.op === 'subscribe');
    expect(first[0]).toMatchObject({ accountId: 'A', symbols: ['EURUSD'], candles: ['M1', 'H1'], deals: true });
    expect(Object.keys(first[1]!).sort()).toEqual(['accountId', 'id', 'op', 'symbols']);
    await s.placeOrder('A', { symbol: 'EURUSD', side: 'buy', volume: 0.01 }); // the first connection dies here
    const again = conns[1]!.msgs.filter((m) => m.op === 'subscribe');
    expect(again.find((m) => m.accountId === 'A')).toMatchObject({ symbols: ['EURUSD'], candles: ['M1', 'H1'], deals: true });
    expect(Object.keys(again.find((m) => m.accountId === 'B')!).sort()).toEqual(['accountId', 'id', 'op', 'symbols']);
  });

  it('does not resubscribe an account after unsubscribe', async () => {
    const { base, conns } = await startServer((c, m) => {
      if (m.op === 'subscribe' || m.op === 'unsubscribe') reply(c, m, { accountId: m.accountId });
    });
    const s = open(base, { maxReconnectDelayMs: 20 });
    await s.subscribe('A');
    await s.subscribe('B');
    await s.unsubscribe('A');
    conns[0]!.ws.terminate();
    await waitFor(() => (conns[1]?.msgs.length ?? 0) >= 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(conns[1]!.msgs.map((m) => m.accountId)).toEqual(['B']);
  });

  it('stops and rejects on a bad key (4401), without reconnecting', async () => {
    const { base, conns } = await startServer(() => {});
    const s = open(base, { auth: 'message' }, 'zk_bad');
    const errors: string[] = [];
    s.on('error', (e) => errors.push(e.code));
    await expect(s.ping()).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
    await new Promise((r) => setTimeout(r, 50));
    expect(conns).toHaveLength(1);
    expect(errors).toContain('unauthorized');
  });

  it('stops on a wrong key in the header (HTTP 401 at the upgrade), without reconnecting', async () => {
    const { base, conns } = await startServer(() => {});
    const s = open(base, { maxReconnectDelayMs: 10 }, 'zk_bad');
    const errors: string[] = [];
    const reconnects: number[] = [];
    s.on('error', (e) => errors.push(e.code));
    s.on('reconnecting', (i) => reconnects.push(i.attempt));
    await expect(s.ping()).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
    await new Promise((r) => setTimeout(r, 60));
    expect(conns).toHaveLength(0);
    expect(reconnects).toEqual([]);
    expect(errors).toContain('unauthorized');
  });

  it('stops on too many connections (429, close 4429), without reconnecting', async () => {
    const { base, conns } = await startServer(() => {});
    const s = open(base, { auth: 'message', maxReconnectDelayMs: 10 }, 'zk_many');
    const errors: [string, number][] = [];
    const reconnects: number[] = [];
    const closes: boolean[] = [];
    s.on('error', (e) => errors.push([e.code, e.status]));
    s.on('reconnecting', (i) => reconnects.push(i.attempt));
    s.on('close', (i) => closes.push(i.willReconnect));
    await expect(s.ping()).rejects.toMatchObject({ code: 'too_many_connections', status: 429 });
    await new Promise((r) => setTimeout(r, 80));
    expect(conns).toHaveLength(1);
    expect(reconnects).toEqual([]);
    expect(errors).toEqual([['too_many_connections', 429]]);
    expect(closes).toEqual([false]);
    await expect(s.ping()).rejects.toMatchObject({ code: 'closed' });
  });

  it('still reconnects after a 4429 that is the rate limit, not the connection limit', async () => {
    const { base, conns } = await startServer((c, m) => {
      if (conns.length === 1) return c.ws.close(4429, 'rate limit');
      reply(c, m, { accountId: m.accountId, symbols: [] });
    });
    const s = open(base, { maxReconnectDelayMs: 10 });
    await expect(s.subscribe('A')).resolves.toMatchObject({ accountId: 'A' });
    expect(conns.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the earlier subscription when its replacement is refused', async () => {
    const { base, conns } = await startServer((c, m) => {
      if (m.op !== 'subscribe') return;
      if (Array.isArray(m.symbols) && m.symbols.includes('BAD SYMBOL')) {
        return fail(c, m, { code: 'validation_failed', message: 'Invalid request', status: 400 });
      }
      if (m.accountId === 'B') return fail(c, m, { code: 'not_found', message: 'Account not found', status: 404 });
      reply(c, m, { accountId: m.accountId, symbols: m.symbols ?? [] });
    });
    const s = open(base, { maxReconnectDelayMs: 10 });
    const mine: number[] = [];
    await s.subscribe('A', ['EURUSD'], { deals: true, onTick: (t) => mine.push(t.bid) });
    await expect(s.subscribe('A', ['BAD SYMBOL'])).rejects.toMatchObject({ status: 400 });
    await expect(s.subscribe('B', ['EURUSD'])).rejects.toMatchObject({ status: 404 });
    // The server kept the first stream of A: its handlers still get the events.
    conns[0]!.ws.send(JSON.stringify({ type: 'tick', accountId: 'A', data: { symbol: 'EURUSD', bid: 1.5, ask: 1.6 } }));
    await waitFor(() => mine.length === 1);
    // After a reconnect the first subscription of A comes back, and B (never accepted) does not.
    conns[0]!.ws.close(4000, 'drop');
    await waitFor(() => conns.length === 2 && conns[1]!.msgs.some((m) => m.op === 'subscribe'));
    await new Promise((r) => setTimeout(r, 30));
    expect(conns[1]!.msgs.filter((m) => m.op === 'subscribe').map((m) => [m.accountId, m.symbols, m.deals])).toEqual([['A', ['EURUSD'], true]]);
  });

  it('delivers copy events, and the envelope of a trade wins over the body', async () => {
    const { base, conns } = await startServer((c, m) => {
      if (m.op === 'subscribe') {
        reply(c, m, { accountId: m.accountId, symbols: [] });
        return c.ws.send(JSON.stringify({ type: 'copy', accountId: m.accountId, data: { id: 'e1', linkId: 'L1', type: 'skipped', reason: 'symbol' } }));
      }
      reply(c, m, { id: 'ord-1', status: 'filled' }, { status: 201 });
    });
    const s = open(base);
    const got: string[] = [];
    s.on('copy', (e, accountId) => got.push(`${accountId}:${e.linkId}:${e.type}`));
    await s.subscribe('A', undefined, { onCopy: (e) => got.push(`mine:${e.type}`) });
    await waitFor(() => got.length === 2);
    expect(got).toEqual(['A:L1:skipped', 'mine:skipped']);
    const loose = { symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: null, op: 'cancelOrder', accountId: 'other', ticket: 9, idempotencyKey: 'x', id: 'mine' };
    await s.placeOrder('A', loose as never, { idempotencyKey: 'key-00000009' });
    await s.closePosition('A', 77, { volume: 0.5, ticket: 9, op: 'order', accountId: 'other' } as never, { idempotencyKey: 'key-00000010' });
    const [place, close] = conns[0]!.msgs.filter((m) => m.op !== 'subscribe');
    expect(place).toEqual({ op: 'order', accountId: 'A', idempotencyKey: 'key-00000009', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, id: place!.id });
    expect(typeof place!.id).toBe('number');
    expect(close).toEqual({ op: 'close', accountId: 'A', ticket: 77, idempotencyKey: 'key-00000010', volume: 0.5, id: close!.id });
  });

  it('close() rejects pending requests and ends the socket', async () => {
    const { base } = await startServer(() => {}); // never answers
    const s = open(base);
    const p = s.placeOrder('A', { symbol: 'EURUSD', side: 'buy', volume: 0.01 });
    await new Promise((r) => setTimeout(r, 30));
    s.close();
    await expect(p).rejects.toMatchObject({ code: 'closed' });
    await expect(s.ping()).rejects.toMatchObject({ code: 'closed' });
  });

  it('times out a request that gets no answer', async () => {
    const { base } = await startServer(() => {});
    const s = open(base, { requestTimeoutMs: 30 });
    await expect(s.subscribe('A')).rejects.toMatchObject({ code: 'timeout' });
  });
});

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}
