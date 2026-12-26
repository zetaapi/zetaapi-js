// Read an account: balance, open positions, the last 100 H1 bars and last week's deals.
// ZETA_API_KEY=zk_... ACCOUNT_ID=... node examples/candles-and-history.mjs
import { Zeta, ZetaError } from 'zetaapi-sdk';

const zeta = new Zeta({ apiKey: process.env.ZETA_API_KEY });
const acc = zeta.account(process.env.ACCOUNT_ID);

try {
  const { data: info, stale } = await acc.info();
  console.log(`balance ${info.balance} ${info.currency}, equity ${info.equity}${stale ? ' (stale)' : ''}`);

  const { data: positions } = await acc.positions();
  for (const p of positions) console.log(p.ticket, p.side, p.volume, p.symbol, 'profit', p.profit);

  const bars = await acc.candles({ symbol: 'EURUSD', timeframe: 'H1', limit: 100 });
  const last = bars.data.at(-1);
  console.log(`${bars.data.length} bars of ${bars.brokerSymbol}; last close ${last?.close} at ${last?.time}`);

  const week = await acc.history.deals({ from: new Date(Date.now() - 7 * 86_400_000) });
  console.log(`${week.data.length} deals, profit ${week.data.reduce((s, d) => s + d.profit, 0).toFixed(2)}`);
} catch (err) {
  if (err instanceof ZetaError && err.code === 'account_not_connected') {
    console.log('Not connected yet:', err.details?.status ?? 'wait and retry'); // "waking" = it is waking from sleep
  } else throw err;
}
