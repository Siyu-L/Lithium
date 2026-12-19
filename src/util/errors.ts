export type ErrorCode =
  | "NO_WORKSPACE"
  | "WORKSPACE_UNTRUSTED"
  | "STORAGE_CORRUPT"
  | "STORAGE_INCOMPATIBLE_VERSION"
  | "STORAGE_IO_ERROR"
  | "INVALID_PLAN"
  | "INVALID_STATE_TRANSITION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "AI_NOT_CONFIGURED"
  | "AI_AUTH_ERROR"
  | "AI_RATE_LIMIT"
  | "AI_PROVIDER_ERROR"
  | "AI_INVALID_RESPONSE"
  | "CANCELLED"
  | "TIMEOUT"
  | "GIT_UNAVAILABLE"
  | "GIT_ERROR"
  | "COMMAND_NOT_APPROVED"
  | "VERIFICATION_FAILED"
  | "SECURITY_BLOCKED";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly recoverable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { recoverable?: boolean; details?: Record<string, unknown>; cause?: unknown }
  ) {
    super(message, { cause: options?.cause });
    this.name = "AppError";
    this.code = code;
    this.recoverable = options?.recoverable ?? true;
    this.details = options?.details;
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
