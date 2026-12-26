import type { Order } from './types.js';

/**
 * Every failure the SDK reports. Branch on `code`, never on `message`.
 *
 * `status` is the HTTP status (0 when no answer arrived: `network_error`, `timeout`,
 * `connection_lost`, `aborted`).
 */
export class ZetaError extends Error {
  override readonly name = 'ZetaError';
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;
  readonly requestId: string | undefined;

  constructor(init: { status: number; code: string; message: string; details?: Record<string, unknown>; requestId?: string; cause?: unknown }) {
    super(init.message);
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId;
    if (init.cause !== undefined) (this as { cause?: unknown }).cause = init.cause;
  }

  /** For a rejected trade: Zeta's record of it (`error.details.order`). */
  get order(): Order | undefined {
    const o = this.details?.order;
    return o && typeof o === 'object' ? (o as Order) : undefined;
  }

  /** The Idempotency-Key the SDK used, for trading calls (retry yourself with the same one). */
  get idempotencyKey(): string | undefined {
    const k = this.details?.idempotencyKey;
    return typeof k === 'string' ? k : undefined;
  }

  /** true for answers worth retrying later (429, 5xx, no answer). */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

/** Builds a ZetaError from an HTTP error answer (`{ error: { code, message, requestId, details } }`). */
export function errorFromResponse(status: number, body: unknown, headerRequestId?: string | null): ZetaError {
  const e = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
  if (e && typeof e === 'object') {
    const err = e as { code?: unknown; message?: unknown; requestId?: unknown; details?: unknown };
    return new ZetaError({
      status,
      code: typeof err.code === 'string' ? err.code : codeForStatus(status),
      message: typeof err.message === 'string' ? err.message : `HTTP ${status}`,
      requestId: typeof err.requestId === 'string' ? err.requestId : headerRequestId ?? undefined,
      details: err.details && typeof err.details === 'object' ? (err.details as Record<string, unknown>) : undefined,
    });
  }
  return new ZetaError({ status, code: codeForStatus(status), message: `HTTP ${status}`, requestId: headerRequestId ?? undefined });
}

function codeForStatus(status: number): string {
  const map: Record<number, string> = {
    400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict',
    422: 'rejected', 429: 'rate_limited', 502: 'bad_gateway', 503: 'unavailable', 504: 'timeout',
  };
  return map[status] ?? (status >= 500 ? 'server_error' : 'http_error');
}
