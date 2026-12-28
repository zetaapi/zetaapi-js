import { ZetaError } from './errors.js';
import type { ClosePositionParams, ModifyOrderParams, ModifyPositionParams, PlaceOrderParams } from './types.js';
import { IDEMPOTENCY_KEY, compact, iso, uuid } from './util.js';

/** Request bodies shared by the REST and WebSocket clients. */
export function placeBody(p: PlaceOrderParams): Record<string, unknown> {
  return compact({ ...p, type: p.type ?? 'market', expiration: iso(p.expiration) });
}

export function closeBody(p: ClosePositionParams = {}): Record<string, unknown> {
  return compact({ ...p });
}

export function modifyPositionBody(p: ModifyPositionParams): Record<string, unknown> {
  return compact({ sl: p.sl, tp: p.tp, adjustStops: p.adjustStops });
}

export function modifyOrderBody(p: ModifyOrderParams): Record<string, unknown> {
  return compact({ price: p.price, sl: p.sl, tp: p.tp, expiration: iso(p.expiration), adjustStops: p.adjustStops });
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
