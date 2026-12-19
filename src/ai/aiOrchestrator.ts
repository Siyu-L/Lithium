import { AppError } from "../util/errors";
import { Logger } from "../util/logging";
import { throwIfAborted } from "../util/cancellation";
import { AiChatMessage, AiProvider, AiResponse } from "./aiProvider";
import { extractJsonObject } from "./schemas/schemaUtils";

export interface StructuredCallOptions {
  operationName: string;
  messages: AiChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  maxRateLimitRetries?: number;
}

export class AiOrchestrator {
  constructor(
    private readonly getProvider: () => AiProvider,
    private readonly logger: Logger
  ) {}

  getCurrentProviderMetadata() {
    return this.getProvider().getMetadata();
  }

  async generateStructured<T>(
    options: StructuredCallOptions,
    parseAndValidate: (raw: unknown) => T
  ): Promise<{ result: T; modelId: string }> {
    const provider = this.getProvider();
    const startMs = Date.now();
    this.logger.info("AI structured request started", {
      operation: options.operationName,
      provider: provider.id,
      model: provider.getMetadata().modelId,
    });

    const firstResponse = await this.callWithRateLimitRetry(
      provider,
      {
        messages: options.messages,
        temperature: options.temperature ?? 0.2,
        maxTokens: options.maxTokens,
        expectJson: true,
        signal: options.signal,
      },
      options.maxRateLimitRetries ?? 2
    );

    try {
      const parsed = extractJsonObject(firstResponse.text);
      const validated = parseAndValidate(parsed);
      this.logger.info("AI structured request succeeded", {
        operation: options.operationName,
        durationMs: Date.now() - startMs,
        model: firstResponse.modelId,
      });
      return { result: validated, modelId: firstResponse.modelId };
    } catch (firstErr) {
      throwIfAborted(options.signal);
      if (!(firstErr instanceof AppError) || firstErr.code !== "AI_INVALID_RESPONSE") {
        throw firstErr;
      }

      // One schema repair retry when model returns malformed JSON or misses required fields
      this.logger.warn("AI structured output failed validation; attempting single repair retry", {
        operation: options.operationName,
        error: firstErr.message,
      });

      const repairMessages: AiChatMessage[] = [
        ...options.messages,
        { role: "assistant", content: firstResponse.text },
        {
          role: "user",
          content: `Your previous response failed JSON schema validation: ${firstErr.message}\nReturn ONLY corrected, valid JSON matching the exact schema.`,
        },
      ];

      const repairedResponse = await this.callWithRateLimitRetry(
        provider,
        {
          messages: repairMessages,
          temperature: 0.1,
          maxTokens: options.maxTokens,
          expectJson: true,
          signal: options.signal,
        },
        1
      );

      const parsed = extractJsonObject(repairedResponse.text);
      const validated = parseAndValidate(parsed);
      this.logger.info("AI structured repair succeeded", {
        operation: options.operationName,
        durationMs: Date.now() - startMs,
      });
      return { result: validated, modelId: repairedResponse.modelId };
    }
  }

  async streamText(
    options: {
      operationName: string;
      messages: AiChatMessage[];
      temperature?: number;
      maxTokens?: number;
      signal?: AbortSignal;
    },
    onChunk: (delta: string) => void
  ): Promise<AiResponse> {
    const provider = this.getProvider();
    const startMs = Date.now();
    this.logger.info("AI stream request started", {
      operation: options.operationName,
      provider: provider.id,
      model: provider.getMetadata().modelId,
    });

    const response = await provider.streamChat(
      {
        messages: options.messages,
        temperature: options.temperature ?? 0.3,
        maxTokens: options.maxTokens,
        signal: options.signal,
      },
      onChunk
    );

    this.logger.info("AI stream request finished", {
      operation: options.operationName,
      durationMs: Date.now() - startMs,
    });
    return response;
  }

  private async callWithRateLimitRetry(
    provider: AiProvider,
    request: Parameters<AiProvider["generate"]>[0],
    maxRetries: number
  ): Promise<AiResponse> {
    let attempt = 0;
    while (true) {
      throwIfAborted(request.signal);
      try {
        return await provider.generate(request);
      } catch (err) {
        const isRetryable =
          err instanceof AppError &&
          (err.code === "AI_RATE_LIMIT" ||
            (err.code === "AI_PROVIDER_ERROR" &&
              typeof err.details?.status === "number" &&
              err.details.status >= 500));

        if (!isRetryable || attempt >= maxRetries) {
          throw err;
        }

        attempt++;
        const delayMs = 500 * Math.pow(2, attempt - 1);
        this.logger.warn("Transient AI provider failure; retrying", {
          attempt,
          delayMs,
          code: (err as AppError).code,
        });
        await sleepWithAbort(delayMs, request.signal);
      }
    }
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError("CANCELLED", "Operation cancelled while waiting to retry."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
