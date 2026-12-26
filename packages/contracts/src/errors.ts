import { z } from 'zod';

export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'INVALID_INPUT',
  'NOT_FOUND',
  'RATE_LIMITED',
  'UNKNOWN_ALLERGEN',
  'AMBIGUOUS_ALLERGEN',
  'UNKNOWN_DIET',
  'UNKNOWN_CITY',
  'CITY_MISMATCH',
  'RESTAURANT_NOT_FOUND',
  'DISH_NOT_FOUND',
  'RESTAURANT_CLOSED',
  'OUT_OF_CITY',
  'DIET_CONFLICT',
  'ALLERGEN_CONFLICT',
  'EXCLUDED_TERM',
  'SPICE_OUT_OF_RANGE',
  'PRICE_EXCEEDED',
  'RATING_TOO_LOW',
  'ETA_EXCEEDED',
  'BUDGET_EXCEEDED',
  'INVALID_QUANTITY',
  'RESTAURANT_CONFLICT',
  'LINE_NOT_FOUND',
  'VERSION_CONFLICT',
  'REQUEST_ID_REUSED',
  'CART_EMPTY',
  'CART_BLOCKED',
  'CONFIRMATION_NOT_FOUND',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_ALREADY_USED',
  'CONFIRMATION_SUPERSEDED',
  'CONFIRMATION_REVOKED',
  'CONFIRMATION_STALE',
  'CONFIRMATION_STAGE_MISMATCH',
  'ORDER_NOT_FOUND',
  'CANCEL_TOO_LATE',
  'ALREADY_CANCELLED',
  'EMAIL_TAKEN',
  'BAD_CREDENTIALS',
  'TURN_IN_PROGRESS',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const BlockerSchema = z.strictObject({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  dish_id: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type Blocker = z.infer<typeof BlockerSchema>;

export const ErrorBodySchema = z.strictObject({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  next_action: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  blockers: z.array(BlockerSchema).optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/** An expected, user-explainable rejection. Anything else is a bug or an outage. */
export class BusinessError extends Error {
  readonly body: ErrorBody;
  constructor(code: ErrorCode, message: string, extra: Omit<ErrorBody, 'code' | 'message'> = {}) {
    super(message);
    this.name = 'BusinessError';
    this.body = { code, message, ...extra };
  }
  get code(): ErrorCode {
    return this.body.code;
  }
}

export const HTTP_STATUS: Partial<Record<ErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  BAD_CREDENTIALS: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  RESTAURANT_NOT_FOUND: 404,
  DISH_NOT_FOUND: 404,
  LINE_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  CONFIRMATION_NOT_FOUND: 404,
  INVALID_INPUT: 400,
  INVALID_QUANTITY: 400,
  UNKNOWN_ALLERGEN: 422,
  AMBIGUOUS_ALLERGEN: 422,
  UNKNOWN_DIET: 422,
  UNKNOWN_CITY: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};
export const httpStatusFor = (code: ErrorCode): number => HTTP_STATUS[code] ?? 409;
