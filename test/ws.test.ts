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
