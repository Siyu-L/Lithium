import { AppError, getErrorMessage } from "../util/errors";
import {
  AiProvider,
  CredentialSource,
  ProviderConfig,
  ProviderDescriptor,
  ProviderId,
  validateEndpointUrl,
} from "./aiProvider";
import { AnthropicProvider, OFFICIAL_ANTHROPIC_BASE_URL } from "./anthropicProvider";
import { GeminiProvider, OFFICIAL_GEMINI_BASE_URL } from "./geminiProvider";
import {
  OFFICIAL_OPENAI_BASE_URL,
  OpenAiCompatibleProvider,
  OpenAiProvider,
} from "./openaiCompatibleProvider";

export const PROVIDER_DESCRIPTORS: Record<ProviderId, ProviderDescriptor> = {
  openai: {
    id: "openai",
    displayName: "OpenAI",
    supportedAuthMethods: ["api-key"],
    supportsStreaming: true,
    supportsJsonResponse: true,
    supportsCustomBaseUrl: false,
    requiresApiKey: true,
    defaultBaseUrl: OFFICIAL_OPENAI_BASE_URL,
    modelExamples: ["gpt-4.1-mini", "gpt-4o-mini", "o4-mini"],
  },
  anthropic: {
    id: "anthropic",
    displayName: "Anthropic",
    supportedAuthMethods: ["api-key"],
    supportsStreaming: true,
    supportsJsonResponse: false,
    supportsCustomBaseUrl: false,
    requiresApiKey: true,
    defaultBaseUrl: OFFICIAL_ANTHROPIC_BASE_URL,
    modelExamples: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
  },
  gemini: {
    id: "gemini",
    displayName: "Google Gemini",
    supportedAuthMethods: ["api-key"],
    supportsStreaming: true,
    supportsJsonResponse: true,
    supportsCustomBaseUrl: false,
    requiresApiKey: true,
    defaultBaseUrl: OFFICIAL_GEMINI_BASE_URL,
    modelExamples: ["gemini-2.5-flash", "gemini-2.5-pro"],
  },
  "openai-compatible": {
    id: "openai-compatible",
    displayName: "OpenAI-Compatible Endpoint",
    supportedAuthMethods: ["api-key"],
    supportsStreaming: true,
    supportsJsonResponse: true,
    supportsCustomBaseUrl: true,
    requiresApiKey: false,
    modelExamples: ["meta-llama/Llama-3.3-70B-Instruct", "qwen2.5-coder:14b"],
  },
};

export function isSupportedProviderId(value: string): value is ProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDER_DESCRIPTORS, value);
}

export function getAllProviderDescriptors(): ProviderDescriptor[] {
  return Object.values(PROVIDER_DESCRIPTORS);
}

export function getProviderDescriptor(id: ProviderId): ProviderDescriptor {
  return PROVIDER_DESCRIPTORS[id];
}

export function validateProviderConfig(config: ProviderConfig): ProviderConfig {
  if (!isSupportedProviderId(config.provider)) {
    throw new AppError("AI_NOT_CONFIGURED", `Unsupported AI provider '${String(config.provider)}'.`);
  }
  const descriptor = PROVIDER_DESCRIPTORS[config.provider];
  if (!descriptor.supportedAuthMethods.includes(config.authMethod)) {
    throw new AppError(
      "AI_AUTH_ERROR",
      `Authentication method '${config.authMethod}' is not supported for '${descriptor.displayName}'.`
    );
  }
  let normalizedBaseUrl: string | undefined;
  if (descriptor.supportsCustomBaseUrl && config.baseUrl?.trim()) {
    normalizedBaseUrl = validateEndpointUrl(config.baseUrl).normalizedBaseUrl;
  }
  return {
    ...config,
    modelId: config.modelId.trim(),
    baseUrl: normalizedBaseUrl,
  };
}

export interface ConnectionTestResult {
  ok: boolean;
  providerId: ProviderId;
  modelId: string;
  latencyMs: number;
  errorMessage?: string;
}

export class ProviderManager {
  private readonly providers: Record<ProviderId, AiProvider>;

  constructor(
    private readonly getConfig: () => ProviderConfig,
    private readonly credentialSources: Record<ProviderId, CredentialSource>
  ) {
    this.providers = {
      openai: new OpenAiProvider(
        () => ({ modelId: this.getConfig().modelId }),
        this.credentialSources.openai
      ),
      anthropic: new AnthropicProvider(
        () => ({ modelId: this.getConfig().modelId }),
        this.credentialSources.anthropic
      ),
      gemini: new GeminiProvider(
        () => ({ modelId: this.getConfig().modelId }),
        this.credentialSources.gemini
      ),
      "openai-compatible": new OpenAiCompatibleProvider(
        () => {
          const cfg = this.getConfig();
          const opts = cfg.options ?? {};
          return {
            modelId: cfg.modelId,
            baseUrl: cfg.baseUrl,
            supportsJsonResponse:
              typeof opts.supportsJsonResponse === "boolean" ? opts.supportsJsonResponse : undefined,
            supportsStreaming:
              typeof opts.supportsStreaming === "boolean" ? opts.supportsStreaming : undefined,
          };
        },
        this.credentialSources["openai-compatible"]
      ),
    };
  }

  getActiveConfig(): ProviderConfig {
    const raw = this.getConfig();
    if (!isSupportedProviderId(raw.provider)) {
      throw new AppError("AI_NOT_CONFIGURED", `Unsupported AI provider '${String(raw.provider)}'.`);
    }
    return raw;
  }

  getActiveDescriptor(): ProviderDescriptor {
    return getProviderDescriptor(this.getActiveConfig().provider);
  }

  getActiveProvider(): AiProvider {
    const cfg = this.getActiveConfig();
    const descriptor = getProviderDescriptor(cfg.provider);
    if (!descriptor.supportedAuthMethods.includes(cfg.authMethod)) {
      throw new AppError(
        "AI_AUTH_ERROR",
        `Authentication method '${cfg.authMethod}' is not enabled for ${descriptor.displayName}.`
      );
    }
    return this.providers[cfg.provider];
  }

  getCredentialSource(providerId: ProviderId): CredentialSource {
    return this.credentialSources[providerId];
  }

  async hasCredential(providerId: ProviderId): Promise<boolean> {
    return this.credentialSources[providerId].hasCredential();
  }

  async clearCredential(providerId: ProviderId): Promise<void> {
    await this.credentialSources[providerId].clearCredential();
  }

  async testConnection(signal?: AbortSignal): Promise<ConnectionTestResult> {
    const cfg = this.getActiveConfig();
    const startMs = Date.now();
    try {
      const provider = this.getActiveProvider();
      const response = await provider.generate({
        messages: [{ role: "user", content: "Reply with OK." }],
        temperature: 0,
        maxTokens: 16,
        signal,
      });
      return {
        ok: true,
        providerId: cfg.provider,
        modelId: response.modelId || cfg.modelId,
        latencyMs: Date.now() - startMs,
      };
    } catch (err) {
      return {
        ok: false,
        providerId: cfg.provider,
        modelId: cfg.modelId,
        latencyMs: Date.now() - startMs,
        errorMessage: getErrorMessage(err),
      };
    }
  }
}
