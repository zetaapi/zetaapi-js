import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { type Deal, type LiveCandle, SseParser, type SseMessage, Zeta, type ZetaError } from '../src/index.js';

describe('SseParser', () => {
  const parse = (chunks: string[]) => {
    const out: SseMessage[] = [];
    const comments: string[] = [];
    const p = new SseParser((m) => out.push(m), (c) => comments.push(c));
    for (const c of chunks) p.push(c);
    return { out, comments, p };
  };

  it('parses events, keepalive comments and retry', () => {
    const { out, comments, p } = parse(['retry: 2000\n\n: keepalive\n\nevent: tick\ndata: {"bid":1}\n\n']);
    expect(out).toEqual([{ event: 'tick', data: '{"bid":1}' }]);
    expect(comments).toEqual(['keepalive']);
    expect(p.retryMs).toBe(2000);
  });

  it('handles frames split anywhere, CRLF and lone CR', () => {
    const text = 'event: status\r\ndata: {"status":"connected"}\r\n\r\nevent: tick\rdata: {"a":2}\r\r\n';
    for (let cut = 1; cut < text.length; cut++) {
      const { out } = parse([text.slice(0, cut), text.slice(cut)]);
      expect(out).toEqual([{ event: 'status', data: '{"status":"connected"}' }, { event: 'tick', data: '{"a":2}' }]);
    }
    const one = parse(text.split(''));
    expect(one.out).toHaveLength(2);
  });

  it('joins multi-line data, defaults the event name and keeps the id', () => {
    const { out, p } = parse(['id: 7\ndata: a\ndata: b\n\ndata:c\n\n']);
    expect(out).toEqual([{ event: 'message', data: 'a\nb', id: '7' }, { event: 'message', data: 'c', id: '7' }]);
    expect(p.lastEventId).toBe('7');
  });

  it('ignores frames without data and unknown fields', () => {
    const { out } = parse(['event: x\n\nfoo: bar\nevent: y\ndata: 1\n\n']);
    expect(out).toEqual([{ event: 'y', data: '1' }]);
  });
});

// ---------- against a local SSE server ----------

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

function start(handler: (req: IncomingMessage, res: ServerResponse, n: number) => void): Promise<string> {
  let n = 0;
  server = createServer((req, res) => handler(req, res, ++n));
  return new Promise((resolve) => server!.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
}

const sseHead = (res: ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('retry: 5\n\n');
};
const ev = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

describe('account.stream()', () => {
  it('delivers typed events, survives keepalives and reconnects after a drop', async () => {
    const paths: string[] = [];
    const auths: string[] = [];
    const base = await start((req, res, n) => {
      paths.push(req.url!);
      auths.push(String(req.headers.authorization));
      sseHead(res);
      res.write(ev('status', { status: 'connected', statusReason: null }));
      res.write(': keepalive\n\n');
      res.write(ev('account', { asOf: 't', data: { balance: 100 } }));
      res.write(ev('positions', { asOf: 't', data: [] }));
      res.write(ev('orders', { asOf: 't', data: [] }));
      res.write(ev('subscribed', { symbols: ['EURUSD'], unknown: [] }));
      res.write(ev('copy', { id: 'e1', linkId: 'L1', type: 'opened', symbol: 'EURUSD' }));
      // a tick split across two writes
      const t = ev('tick', { symbol: 'EURUSD', bid: n, ask: n + 0.0001 });
      res.write(t.slice(0, 10));
      setTimeout(() => {
        res.write(t.slice(10));
        if (n === 1) res.end(); // drop the first connection
      }, 5);
    });
    const zeta = new Zeta({ apiKey: 'zk_x', baseUrl: base });
    const ticks: number[] = [];
    const got: string[] = [];
    let opens = 0;
    const errors: ZetaError[] = [];
    const s = zeta.account('acc-1').stream({
      symbols: ['EURUSD', 'XAUUSD'],
      onOpen: () => opens++,
      onTick: (t) => ticks.push(t.bid),
      onStatus: (e) => got.push(`status:${e.status}`),
      onAccount: (e) => got.push(`account:${e.data.balance}`),
      onPositions: () => got.push('positions'),
      onOrders: () => got.push('orders'),
      onSubscribed: (e) => got.push(`subscribed:${e.symbols.join()}`),
      onCopy: (e) => got.push(`copy:${e.linkId}:${e.type}`),
      onError: (e) => errors.push(e),
    });
    await waitFor(() => ticks.length >= 2);
    s.close();
    await s.closed;
    expect(ticks.slice(0, 2)).toEqual([1, 2]);
    expect(opens).toBeGreaterThanOrEqual(2);
    expect(got.slice(0, 7)).toEqual(['status:connected', 'account:100', 'positions', 'orders', 'subscribed:EURUSD', 'copy:L1:opened', 'status:connected']);
    expect(paths[0]).toBe('/v1/accounts/acc-1/stream?symbols=EURUSD%2CXAUUSD');
    expect(auths[0]).toBe('Bearer zk_x');
    expect(errors[0]?.code).toBe('connection_lost');
  });

  it('asks for candles and deals and delivers both', async () => {
    const paths: string[] = [];
    const candle = { symbol: 'EURUSD', brokerSymbol: 'EURUSDm', timeframe: 'M1', time: '2027-01-02T10:00:00.000Z', open: 1.1, high: 1.2, low: 1, close: 1.15, tickVolume: 7, spread: 2, volume: 0, complete: false };
    const base = await start((req, res) => {
      paths.push(req.url!);
      sseHead(res);
      res.write(ev('candle', candle));
      res.write(ev('candle', { ...candle, complete: true }));
      res.write(ev('deal', { ticket: 55, symbol: 'EURUSD', entry: 'in', profit: 0 }));
    });
    const candles: LiveCandle[] = [];
    const deals: Deal[] = [];
    const names: string[] = [];
    const s = new Zeta({ apiKey: 'k', baseUrl: base }).account('a').stream({
      symbols: ['EURUSD', 'XAUUSD'], candles: ['M1', 'H1'], deals: true,
      onCandle: (c) => candles.push(c), onDeal: (d) => deals.push(d), onEvent: (name) => names.push(name),
    });
    await waitFor(() => deals.length >= 1);
    s.close();
    await s.closed;
    expect(paths[0]).toBe('/v1/accounts/a/stream?symbols=EURUSD%2CXAUUSD&candles=M1%2CH1&deals=true');
    expect(candles.map((c) => [c.timeframe, c.complete])).toEqual([['M1', false], ['M1', true]]);
    expect(deals[0]!.ticket).toBe(55);
    expect(names).toEqual(['candle', 'candle', 'deal']);
  });

  it('sends neither candles nor deals unless asked', async () => {
    const paths: string[] = [];
    const base = await start((req, res) => {
      paths.push(req.url!);
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'not_found', message: 'x' } }));
    });
    const acc = new Zeta({ apiKey: 'k', baseUrl: base }).account('a');
    await acc.stream({ symbols: ['EURUSD'] }).closed;
    await acc.stream({ symbols: ['EURUSD'], candles: [], deals: false }).closed;
    await acc.stream().closed;
    expect(paths).toEqual(['/v1/accounts/a/stream?symbols=EURUSD', '/v1/accounts/a/stream?symbols=EURUSD', '/v1/accounts/a/stream']);
  });

  it('retries 429 / 503 and stops for good on 401', async () => {
    const base = await start((_req, res, n) => {
      if (n === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 'too_many_streams', message: 'x' } }));
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'bad key', requestId: 'r1' } }));
    });
    const errors: [string, boolean][] = [];
    const s = new Zeta({ apiKey: 'zk_x', baseUrl: base }).account('a').stream({ onError: (e, retry) => errors.push([e.code, retry]), maxReconnectDelayMs: 10 });
    await s.closed;
    expect(errors).toEqual([['too_many_streams', true], ['unauthorized', false]]);
  });

  it('reconnects when the connection goes idle (no keepalive)', async () => {
    let conns = 0;
    const base = await start((_req, res) => {
      conns++;
      sseHead(res); // then silence
    });
    const errors: string[] = [];
    const s = new Zeta({ apiKey: 'k', baseUrl: base }).account('a').stream({ idleTimeoutMs: 30, maxReconnectDelayMs: 10, onError: (e) => errors.push(e.code) });
    await waitFor(() => conns >= 2);
    s.close();
    await s.closed;
    expect(errors[0]).toBe('timeout');
  });

  it('close() and an abort signal stop the stream', async () => {
    const base = await start((_req, res) => {
      sseHead(res);
      const t = setInterval(() => res.write(ev('tick', { symbol: 'X', bid: 1, ask: 2 })), 5);
      res.on('close', () => clearInterval(t));
    });
    const ctl = new AbortController();
    let n = 0;
    const s = new Zeta({ apiKey: 'k', baseUrl: base }).account('a').stream({ signal: ctl.signal, onTick: () => n++ });
    await waitFor(() => n >= 3);
    ctl.abort();
    await s.closed;
    const after = n;
    await new Promise((r) => setTimeout(r, 30));
    expect(n).toBe(after);
  });

  it('a throwing handler is reported, the stream goes on', async () => {
    const base = await start((_req, res) => {
      sseHead(res);
      res.write(ev('tick', { bid: 1 }));
      res.write(ev('tick', { bid: 2 }));
    });
    const seen: number[] = [];
    const errors: string[] = [];
    const s = new Zeta({ apiKey: 'k', baseUrl: base }).account('a').stream({
      onTick: (t) => {
        seen.push(t.bid);
        if (t.bid === 1) throw new Error('boom');
      },
      onError: (e) => errors.push(e.code),
    });
    await waitFor(() => seen.length >= 2);
    s.close();
    await s.closed;
    expect(errors).toContain('handler_error');
  });
});

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}
