import { AppError } from "../util/errors";
import { sanitizeLogValue } from "../util/logging";

export type ProviderId =
  | "openai"
  | "anthropic"
  | "gemini"
  | "openai-compatible";

export type AuthMethod = "api-key" | "oauth";

export interface ProviderConfig {
  provider: ProviderId;
  modelId: string;
  authMethod: AuthMethod;
  baseUrl?: string;
  options?: Record<string, unknown>;
}

export type ProviderCredential =
  | { kind: "api-key"; value: string; boundOrigin?: string }
  | { kind: "oauth"; accessToken: string; expiresAt?: number };

export interface CredentialSource {
  getCredential(): Promise<ProviderCredential | undefined>;
  setCredential(credential: ProviderCredential): Promise<void>;
  clearCredential(): Promise<void>;
  hasCredential(): Promise<boolean>;
}

export interface ProviderDescriptor {
  id: ProviderId;
  displayName: string;
  supportedAuthMethods: AuthMethod[];
  supportsStreaming: boolean;
  supportsJsonResponse: boolean;
  supportsCustomBaseUrl: boolean;
  requiresApiKey: boolean;
  defaultBaseUrl?: string;
  modelExamples: string[];
}

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiProviderMetadata {
  providerId: string;
  providerName: string;
  modelId: string;
  authMethod?: AuthMethod;
  supportsStreaming?: boolean;
  supportsJsonResponse?: boolean;
  maxContextTokens?: number;
}

export interface AiRequest {
  messages: AiChatMessage[];
  temperature?: number;
  maxTokens?: number;
  expectJson?: boolean;
  signal?: AbortSignal;
}

export interface AiResponse {
  text: string;
  modelId: string;
  finishReason?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export interface AiProvider {
  readonly id: string;
  readonly name: string;
  getMetadata(): AiProviderMetadata;
  generate(request: AiRequest): Promise<AiResponse>;
  streamChat(
    request: AiRequest,
    onChunk: (delta: string) => void
  ): Promise<AiResponse>;
}

export type SecretLookup = () => Promise<string | undefined>;

/**
 * Normalizes a legacy SecretLookup callback or a full CredentialSource into a CredentialSource.
 */
export function asCredentialSource(
  source: CredentialSource | SecretLookup
): CredentialSource {
  if (typeof source !== "function") {
    return source;
  }
  return {
    getCredential: async () => {
      const val = (await source())?.trim();
      return val ? { kind: "api-key", value: val } : undefined;
    },
    setCredential: async () => {
      throw new AppError("AI_NOT_CONFIGURED", "Read-only credential lookup cannot store credentials.");
    },
    clearCredential: async () => {
      throw new AppError("AI_NOT_CONFIGURED", "Read-only credential lookup cannot clear credentials.");
    },
    hasCredential: async () => Boolean((await source())?.trim()),
  };
}

export function validateEndpointUrl(rawUrl: string): { normalizedBaseUrl: string; origin: string } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(
      "AI_NOT_CONFIGURED",
      `Invalid provider base URL '${trimmed}'. Expected an http(s) URL such as https://api.openai.com/v1.`
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AppError(
      "AI_NOT_CONFIGURED",
      `Unsupported URL scheme '${parsed.protocol}'. Only http: and https: endpoints are permitted.`
    );
  }
  if (parsed.username || parsed.password) {
    throw new AppError(
      "AI_NOT_CONFIGURED",
      "Provider base URL must not embed credentials. Store API keys in SecretStorage instead."
    );
  }
  return {
    normalizedBaseUrl: trimmed.replace(/\/+$/, ""),
    origin: parsed.origin,
  };
}

export function classifyHttpStatusError(status: number, providerName: string, bodyText: string): AppError {
  const rawSnippet = bodyText.slice(0, 300).replace(/\s+/g, " ").trim();
  const snippet = String(sanitizeLogValue(rawSnippet));
  if (status === 401) {
    return new AppError(
      "AI_AUTH_ERROR",
      `${providerName} authentication failed (HTTP 401). Your API key may be invalid or revoked — run 'Learning Assistant: Configure AI Provider' to replace it.`,
      { details: { status } }
    );
  }
  if (status === 403) {
    return new AppError(
      "AI_AUTH_ERROR",
      `${providerName} permission/entitlement error (HTTP 403). Verify that your API key and API billing plan allow this model and endpoint (consumer subscriptions do not grant public API access).`,
      { details: { status } }
    );
  }
  if (status === 429) {
    return new AppError(
      "AI_RATE_LIMIT",
      `${providerName} rate limit or quota exceeded (HTTP 429). Check your provider account quota/billing or retry shortly.`,
      { details: { status } }
    );
  }
  return new AppError(
    "AI_PROVIDER_ERROR",
    `${providerName} returned HTTP ${status}${snippet ? `: ${snippet}` : ""}`,
    { details: { status } }
  );
}
