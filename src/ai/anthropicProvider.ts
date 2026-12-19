import { AppError } from "../util/errors";
import {
  AiProvider,
  AiProviderMetadata,
  AiRequest,
  AiResponse,
  asCredentialSource,
  CredentialSource,
  SecretLookup,
} from "./aiProvider";
import { postJsonRequest, readSseEvents } from "./httpClient";

export const OFFICIAL_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

export class AnthropicProvider implements AiProvider {
  readonly id = "anthropic" as const;
  readonly name = "Anthropic Messages API";
  private readonly credentialSource: CredentialSource;

  constructor(
    private readonly getConfig: () => { modelId: string },
    credentialSource: CredentialSource | SecretLookup
  ) {
    this.credentialSource = asCredentialSource(credentialSource);
  }

  getMetadata(): AiProviderMetadata {
    const cfg = this.getConfig();
    return {
      providerId: this.id,
      providerName: this.name,
      modelId: cfg.modelId,
      authMethod: "api-key",
      supportsStreaming: true,
      supportsJsonResponse: false,
    };
  }

  private async resolveAuthAndEndpoint(): Promise<{
    endpoint: string;
    modelId: string;
    apiKey: string;
  }> {
    const { modelId } = this.getConfig();
    if (!modelId.trim()) {
      throw new AppError(
        "AI_NOT_CONFIGURED",
        "No AI model is configured. Run 'Learning Assistant: Configure AI Provider' first."
      );
    }

    const cred = await this.credentialSource.getCredential();
    if (!cred) {
      throw new AppError(
        "AI_NOT_CONFIGURED",
        `No API key is stored for ${this.name}. Run 'Learning Assistant: Configure AI Provider' first.`
      );
    }
    if (cred.kind !== "api-key") {
      throw new AppError(
        "AI_AUTH_ERROR",
        `${this.name} only supports API-key authentication in this release.`
      );
    }

    return {
      endpoint: `${OFFICIAL_ANTHROPIC_BASE_URL}/messages`,
      modelId: modelId.trim(),
      apiKey: cred.value,
    };
  }

  private buildPayload(request: AiRequest, modelId: string, stream: boolean): Record<string, unknown> {
    const systemText = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const nonSystem = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const payload: Record<string, unknown> = {
      model: modelId,
      max_tokens: request.maxTokens ?? 4096,
      temperature: request.temperature ?? (stream ? 0.3 : 0.2),
      messages: nonSystem,
    };
    if (stream) {
      payload.stream = true;
    }
    if (systemText) {
      payload.system = systemText;
    }
    return payload;
  }

  async generate(request: AiRequest): Promise<AiResponse> {
    const { endpoint, modelId, apiKey } = await this.resolveAuthAndEndpoint();
    const response = await postJsonRequest({
      url: endpoint,
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: this.buildPayload(request, modelId, false),
      providerName: this.name,
      signal: request.signal,
    });

    const data = (await response.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
      stop_reason?: string;
      model?: string;
    };

    const text = (data.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("");

    if (!text.trim()) {
      throw new AppError("AI_INVALID_RESPONSE", `${this.name} returned an empty response.`);
    }

    return {
      text,
      modelId: data.model ?? modelId,
      finishReason: data.stop_reason,
      usage: data.usage
        ? { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens }
        : undefined,
    };
  }

  async streamChat(request: AiRequest, onChunk: (delta: string) => void): Promise<AiResponse> {
    const { endpoint, modelId, apiKey } = await this.resolveAuthAndEndpoint();
    const response = await postJsonRequest({
      url: endpoint,
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: this.buildPayload(request, modelId, true),
      providerName: this.name,
      signal: request.signal,
    });

    const chunks: string[] = [];
    let finishReason: string | undefined;

    await readSseEvents({
      response,
      providerName: this.name,
      signal: request.signal,
      onData: (dataStr) => {
        try {
          const parsed = JSON.parse(dataStr) as {
            type?: string;
            delta?: { type?: string; text?: string; stop_reason?: string };
          };
          if (parsed.type === "content_block_delta" && parsed.delta?.type === "text_delta" && parsed.delta.text) {
            chunks.push(parsed.delta.text);
            onChunk(parsed.delta.text);
          } else if (parsed.type === "message_delta" && parsed.delta?.stop_reason) {
            finishReason = parsed.delta.stop_reason;
          }
        } catch {
          // Ignore malformed or non-delta SSE events
        }
      },
    });

    return {
      text: chunks.join(""),
      modelId,
      finishReason,
    };
  }
}
