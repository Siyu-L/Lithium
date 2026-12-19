import { AppError } from "../util/errors";
import { CredentialSource, ProviderCredential, ProviderId } from "./aiProvider";

export const SECRET_STORAGE_KEY_PREFIX = "learningAssistant.provider.";
export const LEGACY_SECRET_KEY_PREFIX = "learningAssistant.apiKey.";

export interface SecretBackend {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export function getProviderApiKeySecretName(providerId: ProviderId): string {
  return `${SECRET_STORAGE_KEY_PREFIX}${providerId}.apiKey`;
}

function getLegacySecretName(providerId: ProviderId): string | undefined {
  if (providerId === "anthropic") {
    return `${LEGACY_SECRET_KEY_PREFIX}anthropic`;
  }
  if (providerId === "openai-compatible") {
    return `${LEGACY_SECRET_KEY_PREFIX}openai-compatible`;
  }
  return undefined;
}

/**
 * SecretStorage-backed CredentialSource.
 * Stores API keys (and optional boundOrigin for custom endpoints)
 * under `learningAssistant.provider.<providerId>.apiKey`.
 */
export class SecretStorageCredentialSource implements CredentialSource {
  private readonly secretKey: string;
  private readonly legacyKey?: string;

  constructor(
    private readonly providerId: ProviderId,
    private readonly backend: SecretBackend
  ) {
    this.secretKey = getProviderApiKeySecretName(providerId);
    this.legacyKey = getLegacySecretName(providerId);
  }

  async getCredential(): Promise<ProviderCredential | undefined> {
    let raw = await this.backend.get(this.secretKey);
    if (!raw && this.legacyKey) {
      const legacy = await this.backend.get(this.legacyKey);
      if (legacy && legacy.trim()) {
        raw = legacy.trim();
        await this.backend.store(this.secretKey, raw);
        await this.backend.delete(this.legacyKey);
      }
    }

    const trimmed = raw?.trim();
    if (!trimmed) {
      return undefined;
    }

    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as {
          kind?: string;
          value?: string;
          boundOrigin?: string;
        };
        if (parsed.kind === "api-key" && typeof parsed.value === "string" && parsed.value.trim()) {
          return {
            kind: "api-key",
            value: parsed.value.trim(),
            boundOrigin: typeof parsed.boundOrigin === "string" ? parsed.boundOrigin : undefined,
          };
        }
      } catch {
        // Treat as raw API key string if not valid JSON
      }
    }

    return { kind: "api-key", value: trimmed };
  }

  async setCredential(credential: ProviderCredential): Promise<void> {
    if (credential.kind !== "api-key") {
      throw new AppError(
        "AI_AUTH_ERROR",
        `Authentication method '${credential.kind}' is not currently enabled for '${this.providerId}'.`
      );
    }
    const clean = credential.value.trim();
    if (!clean) {
      await this.clearCredential();
      return;
    }
    const serialized = credential.boundOrigin
      ? JSON.stringify({
          kind: "api-key",
          value: clean,
          boundOrigin: credential.boundOrigin,
        })
      : clean;
    await this.backend.store(this.secretKey, serialized);
  }

  async clearCredential(): Promise<void> {
    await this.backend.delete(this.secretKey);
    if (this.legacyKey) {
      await this.backend.delete(this.legacyKey);
    }
  }

  async hasCredential(): Promise<boolean> {
    const cred = await this.getCredential();
    return Boolean(cred);
  }
}

/**
 * In-memory CredentialSource for deterministic unit and integration tests.
 */
export class InMemoryCredentialSource implements CredentialSource {
  private credential: ProviderCredential | undefined;

  constructor(initial?: ProviderCredential | string) {
    if (typeof initial === "string") {
      this.credential = initial.trim() ? { kind: "api-key", value: initial.trim() } : undefined;
    } else {
      this.credential = initial;
    }
  }

  async getCredential(): Promise<ProviderCredential | undefined> {
    return this.credential;
  }

  async setCredential(credential: ProviderCredential): Promise<void> {
    this.credential = credential;
  }

  async clearCredential(): Promise<void> {
    this.credential = undefined;
  }

  async hasCredential(): Promise<boolean> {
    return Boolean(this.credential);
  }
}
