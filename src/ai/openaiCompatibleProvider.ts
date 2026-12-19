import { AppError } from "../util/errors";
import {
  AiProvider,
  AiProviderMetadata,
  AiRequest,
  AiResponse,
  asCredentialSource,
  CredentialSource,
  ProviderId,
  SecretLookup,
  validateEndpointUrl,
} from "./aiProvider";
import { postJsonRequest, readSseEvents } from "./httpClient";

export const OFFICIAL_OPENAI_BASE_URL = "https://api.openai.com/v1";

export interface OpenAiProviderOptions {
  providerId?: Extract<ProviderId, "openai" | "openai-compatible">;
  displayName?: string;
  supportsJsonResponse?: boolean;
  supportsStreaming?: boolean;
  requireApiKey?: boolean;
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id: Extract<ProviderId, "openai" | "openai-compatible">;
  readonly name: string;
  private readonly credentialSource: CredentialSource;
  private readonly supportsJsonResponse: boolean;
  private readonly supportsStreaming: boolean;
  private readonly requireApiKey: boolean;

  constructor(
    private readonly getConfig: () => {
      modelId: string;
      baseUrl?: string;
      supportsJsonResponse?: boolean;
      supportsStreaming?: boolean;
    },
    credentialSource: CredentialSource | SecretLookup,
    options: OpenAiProviderOptions = {}
  ) {
    this.id = options.providerId ?? "openai-compatible";
    this.name =
      options.displayName ??
      (this.id === "openai" ? "OpenAI API" : "OpenAI-Compatible API");
    this.credentialSource = asCredentialSource(credentialSource);
    this.supportsJsonResponse = options.supportsJsonResponse ?? true;
    this.supportsStreaming = options.supportsStreaming ?? true;
    this.requireApiKey = options.requireApiKey ?? this.id === "openai";
  }

  getMetadata(): AiProviderMetadata {
    const cfg = this.getConfig();
    return {
      providerId: this.id,
      providerName: this.name,
      modelId: cfg.modelId,
      authMethod: "api-key",
      supportsStreaming: cfg.supportsStreaming ?? this.supportsStreaming,
      supportsJsonResponse: cfg.supportsJsonResponse ?? this.supportsJsonResponse,
    };
  }

  private async resolveAuthAndEndpoint(): Promise<{
    endpoint: string;
    modelId: string;
    apiKey?: string;
    supportsJson: boolean;
    supportsStream: boolean;
  }> {
    const cfg = this.getConfig();
    const modelId = cfg.modelId.trim();
    if (!modelId) {
      throw new AppError(
        "AI_NOT_CONFIGURED",
        "No AI model is configured. Run 'Learning Assistant: Configure AI Provider' first."
      );
    }

    let rawBaseUrl: string;
    if (this.id === "openai") {
      rawBaseUrl = OFFICIAL_OPENAI_BASE_URL;
    } else {
      rawBaseUrl = cfg.baseUrl?.trim() || "";
      if (!rawBaseUrl) {
        throw new AppError(
          "AI_NOT_CONFIGURED",
          "No base URL is configured for the OpenAI-compatible provider. Run 'Learning Assistant: Configure AI Provider' to set an endpoint URL."
        );
      }
    }

    const { normalizedBaseUrl, origin } = validateEndpointUrl(rawBaseUrl);
    const cred = await this.credentialSource.getCredential();

    if (cred) {
      if (cred.kind !== "api-key") {
        throw new AppError(
          "AI_AUTH_ERROR",
          `${this.name} only supports API-key authentication in this release.`
        );
      }
      if (cred.boundOrigin && cred.boundOrigin !== origin) {
        throw new AppError(
          "AI_AUTH_ERROR",
          `Stored credential for ${this.name} is bound to '${cred.boundOrigin}', not '${origin}'. Reconfigure or clear credentials before sending requests to the new host.`
        );
      }
    } else if (this.requireApiKey) {
      throw new AppError(
        "AI_NOT_CONFIGURED",
        `No API key is stored for ${this.name}. Run 'Learning Assistant: Configure AI Provider' first.`
      );
    }

    return {
      endpoint: `${normalizedBaseUrl}/chat/completions`,
      modelId,
      apiKey: cred?.kind === "api-key" ? cred.value : undefined,
      supportsJson: cfg.supportsJsonResponse ?? this.supportsJsonResponse,
      supportsStream: cfg.supportsStreaming ?? this.supportsStreaming,
    };
  }

  async generate(request: AiRequest): Promise<AiResponse> {
    const { endpoint, modelId, apiKey, supportsJson } = await this.resolveAuthAndEndpoint();
    const payload: Record<string, unknown> = {
      model: modelId,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
    };
    if (request.maxTokens) {
      payload.max_tokens = request.maxTokens;
    }
    if (request.expectJson && supportsJson) {
      payload.response_format = { type: "json_object" };
    }

    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await postJsonRequest({
      url: endpoint,
      headers,
      body: payload,
      providerName: this.name,
      signal: request.signal,
    });

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };

    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw new AppError("AI_INVALID_RESPONSE", `${this.name} returned an empty message.`);
    }

    return {
      text,
      modelId: data.model ?? modelId,
      finishReason: data.choices?.[0]?.finish_reason,
      usage: data.usage
        ? { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens }
        : undefined,
    };
  }

  async streamChat(request: AiRequest, onChunk: (delta: string) => void): Promise<AiResponse> {
    const { endpoint, modelId, apiKey, supportsStream } = await this.resolveAuthAndEndpoint();
    if (!supportsStream) {
      const full = await this.generate(request);
      onChunk(full.text);
      return full;
    }

    const payload: Record<string, unknown> = {
      model: modelId,
      messages: request.messages,
      temperature: request.temperature ?? 0.3,
      stream: true,
    };
    if (request.maxTokens) {
      payload.max_tokens = request.maxTokens;
    }

    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await postJsonRequest({
      url: endpoint,
      headers,
      body: payload,
      providerName: this.name,
      signal: request.signal,
    });

    const fullTextChunks: string[] = [];
    let finishReason: string | undefined;

    await readSseEvents({
      response,
      providerName: this.name,
      signal: request.signal,
      onData: (dataStr) => {
        try {
          const parsed = JSON.parse(dataStr) as {
            choices?: Array<{ delta?: { content?: string }; finish_reason?: string }>;
          };
          const choice = parsed.choices?.[0];
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason;
          }
          const delta = choice?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            fullTextChunks.push(delta);
            onChunk(delta);
          }
        } catch {
          // Ignore partial or non-JSON SSE keepalive lines
        }
      },
    });

    return {
      text: fullTextChunks.join(""),
      modelId,
      finishReason,
    };
  }
}

export class OpenAiProvider extends OpenAiCompatibleProvider {
  constructor(
    getConfig: () => { modelId: string },
    credentialSource: CredentialSource | SecretLookup
  ) {
    super(getConfig, credentialSource, {
      providerId: "openai",
      displayName: "OpenAI API",
      supportsJsonResponse: true,
      supportsStreaming: true,
      requireApiKey: true,
    });
  }
}
