import { AppError } from "./errors";

/**
 * Coordinates cancellation across long-running operations (AI calls, verification runs).
 * Automatically cancels any prior operation registered under the same scope key.
 */
export class OperationCancellationManager {
  private readonly controllers = new Map<string, AbortController>();

  start(scopeKey: string): AbortController {
    this.cancel(scopeKey);
    const controller = new AbortController();
    this.controllers.set(scopeKey, controller);
    return controller;
  }

  cancel(scopeKey: string): void {
    const existing = this.controllers.get(scopeKey);
    if (existing && !existing.signal.aborted) {
      existing.abort(new AppError("CANCELLED", `Operation '${scopeKey}' was superseded or cancelled.`));
    }
    this.controllers.delete(scopeKey);
  }

  complete(scopeKey: string, controller: AbortController): void {
    if (this.controllers.get(scopeKey) === controller) {
      this.controllers.delete(scopeKey);
    }
  }

  cancelAll(): void {
    for (const key of Array.from(this.controllers.keys())) {
      this.cancel(key);
    }
  }
}

export function throwIfAborted(signal?: AbortSignal, message = "Operation cancelled."): void {
  if (signal?.aborted) {
    throw new AppError("CANCELLED", message);
  }
}

export function combineAbortSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (!signal) {
      continue;
    }
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    signal.addEventListener(
      "abort",
      () => {
        if (!controller.signal.aborted) {
          controller.abort(signal.reason);
        }
      },
      { once: true }
    );
  }
  return controller.signal;
}
