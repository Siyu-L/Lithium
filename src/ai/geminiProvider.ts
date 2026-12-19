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

export const OFFICIAL_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

interface GeminiCandidatePart {
  text?: string;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: { parts?: GeminiCandidatePart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  modelVersion?: string;
}

export class GeminiProvider implements AiProvider {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini API";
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
      supportsJsonResponse: true,
    };
  }

  private async resolveAuthAndModel(): Promise<{
    modelId: string;
    apiKey: string;
  }> {
    const { modelId } = this.getConfig();
    const cleanModel = modelId.trim().replace(/^models\//, "");
    if (!cleanModel) {
      throw new AppError(
        "AI_NOT_CONFIGURED",
        "No Gemini model ID is configured. Run 'Learning Assistant: Configure AI Provider' first."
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
      modelId: cleanModel,
      apiKey: cred.value,
    };
  }

  private buildPayload(request: AiRequest, defaultTemperature: number): Record<string, unknown> {
    const systemText = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");

    const contents = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    // Gemini requires at least one content turn
    if (contents.length === 0) {
      contents.push({ role: "user", parts: [{ text: systemText || "Hello" }] });
    }

    const generationConfig: Record<string, unknown> = {
      temperature: request.temperature ?? defaultTemperature,
    };
    if (request.maxTokens) {
      generationConfig.maxOutputTokens = request.maxTokens;
    }
    if (request.expectJson) {
      generationConfig.responseMimeType = "application/json";
    }

    const payload: Record<string, unknown> = {
      contents,
      generationConfig,
    };

    if (systemText) {
      payload.systemInstruction = {
        parts: [{ text: systemText }],
      };
    }

    return payload;
  }

  async generate(request: AiRequest): Promise<AiResponse> {
    const { modelId, apiKey } = await this.resolveAuthAndModel();
    const url = `${OFFICIAL_GEMINI_BASE_URL}/models/${encodeURIComponent(modelId)}:generateContent`;

    const response = await postJsonRequest({
      url,
      headers: {
        // Send Gemini key in header rather than URL query string to keep it out of URLs/logs
        "x-goog-api-key": apiKey,
      },
      body: this.buildPayload(request, 0.2),
      providerName: this.name,
      signal: request.signal,
    });

    const data = (await response.json()) as GeminiGenerateContentResponse;
    const candidate = data.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .map((p) => (typeof p.text === "string" ? p.text : ""))
      .join("");

    if (!text.trim()) {
      const reason = candidate?.finishReason ? ` (finishReason: ${candidate.finishReason})` : "";
      throw new AppError("AI_INVALID_RESPONSE", `${this.name} returned an empty response${reason}.`);
    }

    return {
      text,
      modelId: data.modelVersion ?? modelId,
      finishReason: candidate?.finishReason,
      usage: data.usageMetadata
        ? {
            inputTokens: data.usageMetadata.promptTokenCount,
            outputTokens: data.usageMetadata.candidatesTokenCount,
          }
        : undefined,
    };
  }

  async streamChat(request: AiRequest, onChunk: (delta: string) => void): Promise<AiResponse> {
    const { modelId, apiKey } = await this.resolveAuthAndModel();
    const url = `${OFFICIAL_GEMINI_BASE_URL}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;

    const response = await postJsonRequest({
      url,
      headers: {
        "x-goog-api-key": apiKey,
      },
      body: this.buildPayload(request, 0.3),
      providerName: this.name,
      signal: request.signal,
    });

    const chunks: string[] = [];
    let finishReason: string | undefined;
    let usage: AiResponse["usage"];

    await readSseEvents({
      response,
      providerName: this.name,
      signal: request.signal,
      onData: (dataStr) => {
        try {
          const parsed = JSON.parse(dataStr) as GeminiGenerateContentResponse;
          const candidate = parsed.candidates?.[0];
          if (candidate?.finishReason) {
            finishReason = candidate.finishReason;
          }
          if (parsed.usageMetadata) {
            usage = {
              inputTokens: parsed.usageMetadata.promptTokenCount,
              outputTokens: parsed.usageMetadata.candidatesTokenCount,
            };
          }
          const delta = (candidate?.content?.parts ?? [])
            .map((p) => (typeof p.text === "string" ? p.text : ""))
            .join("");
          if (delta) {
            chunks.push(delta);
            onChunk(delta);
          }
        } catch {
          // Ignore malformed SSE chunks
        }
      },
    });

    return {
      text: chunks.join(""),
      modelId,
      finishReason,
      usage,
    };
  }
}
