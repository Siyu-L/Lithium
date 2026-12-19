import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AiProvider,
  ProviderConfig,
  ProviderId,
  validateEndpointUrl,
} from "../../src/ai/aiProvider";
import { AnthropicProvider } from "../../src/ai/anthropicProvider";
import {
  getProviderApiKeySecretName,
  InMemoryCredentialSource,
  SecretBackend,
  SecretStorageCredentialSource,
} from "../../src/ai/credentialSource";
import { GeminiProvider } from "../../src/ai/geminiProvider";
import {
  OpenAiCompatibleProvider,
  OpenAiProvider,
} from "../../src/ai/openaiCompatibleProvider";
import {
  getAllProviderDescriptors,
  ProviderManager,
  validateProviderConfig,
} from "../../src/ai/providerRegistry";
import { AppError } from "../../src/util/errors";
import { Logger } from "../../src/util/logging";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeMockSecretBackend(initial: Record<string, string> = {}): {
  backend: SecretBackend;
  storeMap: Map<string, string>;
} {
  const storeMap = new Map<string, string>(Object.entries(initial));
  return {
    storeMap,
    backend: {
      get: async (k) => storeMap.get(k),
      store: async (k, v) => {
        storeMap.set(k, v);
      },
      delete: async (k) => {
        storeMap.delete(k);
      },
    },
  };
}

function makeSseResponse(events: string[]): Response {
  const bodyText = events.map((e) => `data: ${e}\n\n`).join("");
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(bodyText));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Appendix A: AI Provider Registry, Credentials, and Adapters", () => {
  it("exposes all four provider descriptors with only approved api-key auth", () => {
    const descriptors = getAllProviderDescriptors();
    const ids = descriptors.map((d) => d.id).sort();
    assert.deepEqual(ids, ["anthropic", "gemini", "openai", "openai-compatible"]);
    for (const d of descriptors) {
      assert.deepEqual(d.supportedAuthMethods, ["api-key"]);
    }
  });

  it("validates custom endpoint URLs and rejects embedded credentials or bad schemes", () => {
    const ok = validateEndpointUrl("https://api.example.com/v1/");
    assert.equal(ok.normalizedBaseUrl, "https://api.example.com/v1");
    assert.equal(ok.origin, "https://api.example.com");

    assert.throws(
      () => validateEndpointUrl("ftp://example.com/v1"),
      (e: unknown) => e instanceof AppError && e.code === "AI_NOT_CONFIGURED"
    );
    assert.throws(
      () => validateEndpointUrl("https://user:secret@example.com/v1"),
      (e: unknown) => e instanceof AppError && e.code === "AI_NOT_CONFIGURED"
    );
    assert.throws(
      () =>
        validateProviderConfig({
          provider: "gemini",
          authMethod: "oauth",
          modelId: "gemini-2.5-flash",
        }),
      (e: unknown) => e instanceof AppError && e.code === "AI_AUTH_ERROR"
    );
  });

  it("reads, migrates, binds origin, and clears credentials in SecretStorageCredentialSource", async () => {
    const { backend, storeMap } = makeMockSecretBackend({
      "learningAssistant.apiKey.anthropic": "sk-ant-legacy-1234567890123456",
    });

    const anthCred = new SecretStorageCredentialSource("anthropic", backend);
    const migrated = await anthCred.getCredential();
    assert.equal(migrated?.kind, "api-key");
    if (migrated?.kind === "api-key") {
      assert.equal(migrated.value, "sk-ant-legacy-1234567890123456");
    }
    assert.equal(storeMap.has("learningAssistant.apiKey.anthropic"), false);
    assert.equal(storeMap.has(getProviderApiKeySecretName("anthropic")), true);

    await anthCred.clearCredential();
    assert.equal(await anthCred.hasCredential(), false);

    const compatCred = new SecretStorageCredentialSource("openai-compatible", backend);
    await compatCred.setCredential({
      kind: "api-key",
      value: "custom-secret-key",
      boundOrigin: "https://llm-a.example",
    });
    const loaded = await compatCred.getCredential();
    assert.deepEqual(loaded, {
      kind: "api-key",
      value: "custom-secret-key",
      boundOrigin: "https://llm-a.example",
    });
  });

  it("selects correct adapter from ProviderManager and executes testConnection", async () => {
    let config: ProviderConfig = {
      provider: "gemini",
      authMethod: "api-key",
      modelId: "gemini-2.5-flash",
    };

    const creds: Record<ProviderId, InMemoryCredentialSource> = {
      openai: new InMemoryCredentialSource("sk-openai-12345678901234567890"),
      anthropic: new InMemoryCredentialSource("sk-ant-12345678901234567890"),
      gemini: new InMemoryCredentialSource("AIzaSyDummyGeminiKey12345678901234"),
      "openai-compatible": new InMemoryCredentialSource(),
    };

    const manager = new ProviderManager(() => config, creds);
    assert.equal(manager.getActiveProvider().id, "gemini");

    config = { provider: "openai", authMethod: "api-key", modelId: "gpt-4.1-mini" };
    assert.equal(manager.getActiveProvider().id, "openai");

    config = { provider: "anthropic", authMethod: "api-key", modelId: "claude-sonnet-4-20250514" };
    assert.equal(manager.getActiveProvider().id, "anthropic");

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          content: [{ type: "text", text: "OK" }],
          model: "claude-sonnet-4-20250514",
        }),
        { status: 200 }
      );

    const testRes = await manager.testConnection();
    assert.equal(testRes.ok, true);
    assert.equal(testRes.providerId, "anthropic");
  });

  it("maps Gemini requests, JSON mode, headers, usage, streaming, and errors safely", async () => {
    const secret = "AIzaSyTestSecretKeyValue1234567890";
    const gemini = new GeminiProvider(
      () => ({ modelId: "gemini-2.5-flash" }),
      new InMemoryCredentialSource(secret)
    );

    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    globalThis.fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: '{"ok":true}' }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
          modelVersion: "gemini-2.5-flash",
        }),
        { status: 200 }
      );
    };

    const res = await gemini.generate({
      messages: [
        { role: "system", content: "Be concise" },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Return json" },
      ],
      expectJson: true,
      maxTokens: 200,
    });

    assert.ok(capturedUrl.endsWith("/models/gemini-2.5-flash:generateContent"));
    assert.ok(!capturedUrl.includes(secret), "API key must never appear in request URL");
    assert.equal(capturedHeaders["x-goog-api-key"], secret);
    assert.deepEqual(capturedBody.systemInstruction, { parts: [{ text: "Be concise" }] });
    assert.equal((capturedBody.contents as Array<{ role: string }>)[1].role, "model");
    assert.equal(
      (capturedBody.generationConfig as Record<string, unknown>).responseMimeType,
      "application/json"
    );
    assert.equal(res.text, '{"ok":true}');
    assert.equal(res.finishReason, "STOP");
    assert.deepEqual(res.usage, { inputTokens: 10, outputTokens: 5 });

    // Streaming test
    globalThis.fetch = async () =>
      makeSseResponse([
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello " }] } }] }),
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "world" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
        }),
      ]);

    const chunks: string[] = [];
    const streamRes = await gemini.streamChat(
      { messages: [{ role: "user", content: "greet" }] },
      (d) => chunks.push(d)
    );
    assert.deepEqual(chunks, ["Hello ", "world"]);
    assert.equal(streamRes.text, "Hello world");

    // 403 error should not expose secret and should mention permissions/billing
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: `Denied for ${secret}` } }), { status: 403 });

    await assert.rejects(
      () => gemini.generate({ messages: [{ role: "user", content: "hi" }] }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "AI_AUTH_ERROR");
        assert.ok(!err.message.includes(secret));
        return true;
      }
    );

    // 429 rate limit
    globalThis.fetch = async () => new Response("rate limited", { status: 429 });
    await assert.rejects(
      () => gemini.generate({ messages: [{ role: "user", content: "hi" }] }),
      (err: unknown) => err instanceof AppError && err.code === "AI_RATE_LIMIT"
    );
  });

  it("enforces OpenAI-compatible credential-host isolation and capability flags", async () => {
    const credSource = new InMemoryCredentialSource({
      kind: "api-key",
      value: "custom-endpoint-secret",
      boundOrigin: "https://trusted-llm.example",
    });

    let baseUrl = "https://different-host.example/v1";
    const provider = new OpenAiCompatibleProvider(
      () => ({
        modelId: "local-coder",
        baseUrl,
        supportsJsonResponse: false,
        supportsStreaming: false,
      }),
      credSource
    );

    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    };

    // Host mismatch must reject BEFORE sending credentials over the network
    await assert.rejects(
      () => provider.generate({ messages: [{ role: "user", content: "hi" }] }),
      (err: unknown) => err instanceof AppError && err.code === "AI_AUTH_ERROR"
    );
    assert.equal(fetchCalled, false);

    // Matching host succeeds, and respects supportsJsonResponse=false & supportsStreaming=false
    baseUrl = "https://trusted-llm.example/v1";
    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "done" }, finish_reason: "stop" }],
        }),
        { status: 200 }
      );
    };

    const chunks: string[] = [];
    const res = await provider.streamChat(
      { messages: [{ role: "user", content: "hi" }], expectJson: true },
      (d) => chunks.push(d)
    );
    assert.equal(sentBody.response_format, undefined);
    assert.equal(sentBody.stream, undefined);
    assert.deepEqual(chunks, ["done"]);
    assert.equal(res.text, "done");

    // Local unauthenticated endpoint works without an API key
    const localProvider = new OpenAiCompatibleProvider(
      () => ({ modelId: "llama3", baseUrl: "http://localhost:11434/v1" }),
      new InMemoryCredentialSource()
    );
    let localHeaders: Record<string, string> = {};
    globalThis.fetch = async (_u, init) => {
      localHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "local ok" } }] }),
        { status: 200 }
      );
    };
    const localRes = await localProvider.generate({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(localRes.text, "local ok");
    assert.equal(localHeaders.Authorization, undefined);

    // Native OpenAiProvider requires an API key
    const nativeOpenAi = new OpenAiProvider(
      () => ({ modelId: "gpt-4.1-mini" }),
      new InMemoryCredentialSource()
    );
    await assert.rejects(
      () => nativeOpenAi.generate({ messages: [{ role: "user", content: "hi" }] }),
      (err: unknown) => err instanceof AppError && err.code === "AI_NOT_CONFIGURED"
    );
  });

  it("handles AnthropicProvider credential errors, streaming, and log redaction", async () => {
    const anthropic: AiProvider = new AnthropicProvider(
      () => ({ modelId: "claude-sonnet-4-20250514" }),
      new InMemoryCredentialSource("sk-ant-test-12345678901234567890")
    );

    globalThis.fetch = async () =>
      makeSseResponse([
        JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Part 1 " },
        }),
        JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Part 2" },
        }),
        JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
        }),
      ]);

    const parts: string[] = [];
    const res = await anthropic.streamChat(
      { messages: [{ role: "user", content: "hello" }] },
      (d) => parts.push(d)
    );
    assert.deepEqual(parts, ["Part 1 ", "Part 2"]);
    assert.equal(res.text, "Part 1 Part 2");
    assert.equal(res.finishReason, "end_turn");

    const logLines: string[] = [];
    const logger = new Logger({ appendLine: (line) => logLines.push(line) });
    logger.error("Auth check", {
      key: "AIzaSySecretKey12345678901234567890",
      note: "Failed with AIzaSySecretKey12345678901234567890",
    });
    assert.ok(!logLines[0].includes("AIzaSySecretKey"));
  });
});
