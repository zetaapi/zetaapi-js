import { ZetaError } from './errors.js';
import type { CloseAllPositionsParams, ClosePositionParams, ModifyOrderParams, ModifyPositionParams, PlaceOrderParams, TrailingStopParams } from './types.js';
import { IDEMPOTENCY_KEY, compact, iso, uuid } from './util.js';

/** Drops keys whose value is undefined or null: for bodies where null has no meaning. */
function given(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));
}

/**
 * Request bodies shared by the REST and WebSocket clients. Only the fields the API knows are
 * sent: anything else on the caller's object stays behind.
 */
export function placeBody(p: PlaceOrderParams): Record<string, unknown> {
  return given({
    symbol: p.symbol, side: p.side, type: p.type ?? 'market', volume: p.volume, price: p.price, stopLimitPrice: p.stopLimitPrice,
    sl: p.sl, tp: p.tp, slUnits: p.slUnits, tpUnits: p.tpUnits, adjustStops: p.adjustStops, deviation: p.deviation,
    expiration: iso(p.expiration), comment: p.comment, clientRef: p.clientRef,
  });
}

export function closeBody(p: ClosePositionParams = {}): Record<string, unknown> {
  return given({ volume: p.volume, comment: p.comment });
}

/** Close-by: `by` is the ticket of the opposite position. */
export function closeByBody(by: number): Record<string, unknown> {
  if (!Number.isSafeInteger(by) || by <= 0) {
    throw new ZetaError({ status: 0, code: 'validation_failed', message: 'by must be a positive integer', details: { fields: { by: ['a positive integer'] } } });
  }
  return { by };
}

export function closeAllBody(p: CloseAllPositionsParams = {}): Record<string, unknown> {
  return compact({ symbol: p.symbol, side: p.side, comment: p.comment });
}

export function modifyPositionBody(p: ModifyPositionParams): Record<string, unknown> {
  return compact({ sl: p.sl, tp: p.tp, slUnits: p.slUnits, tpUnits: p.tpUnits, adjustStops: p.adjustStops });
}

export function modifyOrderBody(p: ModifyOrderParams): Record<string, unknown> {
  return compact({
    price: p.price, stopLimitPrice: p.stopLimitPrice, sl: p.sl, tp: p.tp, slUnits: p.slUnits, tpUnits: p.tpUnits,
    expiration: iso(p.expiration), adjustStops: p.adjustStops,
  });
}

/** Only the fields the API knows: it refuses any other. */
export function trailingStopBody(p: TrailingStopParams): Record<string, unknown> {
  return compact({ distance: p.distance, units: p.units, activateAfter: p.activateAfter, step: p.step });
}

/** The caller's key, checked locally, or a new UUID. */
export function idempotencyKey(given?: string): string {
  if (given === undefined) return uuid();
  if (!IDEMPOTENCY_KEY.test(given)) {
    throw new ZetaError({ status: 0, code: 'invalid_idempotency_key', message: 'idempotencyKey must be 8-128 letters, digits or _ - : .' });
  }
  return given;
}

export function ticketPath(ticket: number): string {
  if (!Number.isSafeInteger(ticket) || ticket <= 0) {
    throw new ZetaError({ status: 0, code: 'validation_failed', message: 'ticket must be a positive integer', details: { fields: { ticket: ['a positive integer'] } } });
  }
  return String(ticket);
}
