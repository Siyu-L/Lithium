/**
 * Structured logger that records operational metadata (operation IDs, durations, status)
 * without logging source code, full prompts, or credentials.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogSink {
  appendLine(line: string): void;
}

const SENSITIVE_KEY_PATTERN = /(api[-_]?key|token|secret|password|authorization|credential)/i;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._-]+/gi;
const SK_PATTERN = /\bsk-[A-Za-z0-9_-]{12,}/g;
const GOOGLE_KEY_PATTERN = /\bAIza[0-9A-Za-z_-]{20,}/g;

export function sanitizeLogValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(BEARER_PATTERN, "Bearer [REDACTED]")
      .replace(SK_PATTERN, "sk-[REDACTED]")
      .replace(GOOGLE_KEY_PATTERN, "AIza[REDACTED]");
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? "[REDACTED]" : sanitizeLogValue(v);
    }
    return out;
  }
  return value;
}

export class Logger {
  private readonly sink: LogSink;

  constructor(sink?: LogSink) {
    this.sink = sink ?? {
      appendLine: () => {
        // No-op default sink for unit tests unless supplied
      },
    };
  }

  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    const timestamp = new Date().toISOString();
    const safeMeta = meta ? ` ${JSON.stringify(sanitizeLogValue(meta))}` : "";
    const safeMsg = sanitizeLogValue(message) as string;
    this.sink.appendLine(`[${timestamp}] [${level.toUpperCase()}] ${safeMsg}${safeMeta}`);
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.log("debug", message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.log("info", message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.log("warn", message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.log("error", message, meta);
  }
}
