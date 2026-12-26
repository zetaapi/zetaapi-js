// One WebSocket for several accounts: prices plus trading on the same connection.
// ZETA_API_KEY=zk_... ACCOUNT_IDS=id1,id2 node examples/websocket.mjs
// Node 22+ has a global WebSocket; on Node 18/20: npm i ws, and pass { WebSocket } as below.
import { Zeta } from 'zetaapi-sdk';

const zeta = new Zeta({ apiKey: process.env.ZETA_API_KEY });
const WebSocket = globalThis.WebSocket ? undefined : (await import('ws')).default;
const ws = zeta.ws(WebSocket ? { WebSocket } : {});

ws.on('tick', (t, accountId) => console.log(accountId.slice(0, 8), t.symbol, t.bid, t.ask));
ws.on('status', (s, accountId) => console.log(accountId.slice(0, 8), 'status', s.status));
ws.on('close', ({ code, willReconnect }) => console.log('closed', code, willReconnect ? '(reconnecting)' : ''));

for (const id of process.env.ACCOUNT_IDS.split(',')) await ws.subscribe(id, ['EURUSD', 'XAUUSD']);

// Trades answer on the same socket; the SDK adds the idempotencyKey.
// const order = await ws.placeOrder(accountId, { symbol: 'EURUSD', side: 'buy', volume: 0.01 });

process.on('SIGINT', () => ws.close());
