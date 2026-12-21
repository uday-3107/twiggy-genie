// One error shape for REST and MCP. Codes match rules.md so the agent can react.
export type ErrorCode =
  | "unauthorized"
  | "invalid_input"
  | "not_found"
  | "restaurant_closed"
  | "allergen_violation"
  | "diet_violation"
  | "confirmation_required"
  | "confirmation_expired"
  | "confirmation_used"
  | "over_limit_reconfirm"
  | "wrong_state";

const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  invalid_input: 400,
  not_found: 404,
  restaurant_closed: 409,
  allergen_violation: 400,
  diet_violation: 400,
  confirmation_required: 400,
  confirmation_expired: 400,
  confirmation_used: 400,
  over_limit_reconfirm: 400,
  wrong_state: 409,
};

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly hint: string,
    readonly status: number = STATUS[code],
  ) {
    super(message);
    this.name = "AppError";
  }

  // The only fields a client sees: no stack, no SQL.
  toBody() {
    return { error: this.code, message: this.message, hint: this.hint };
  }
}

export function fail(code: ErrorCode, message: string, hint: string): never {
  throw new AppError(code, message, hint);
}
