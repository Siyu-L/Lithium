import { AppError } from "../util/errors";
import { classifyHttpStatusError } from "./aiProvider";

export async function postJsonRequest(params: {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  providerName: string;
  signal?: AbortSignal;
}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(params.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...params.headers,
      },
      body: JSON.stringify(params.body),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted) {
      throw new AppError("CANCELLED", "AI request cancelled.");
    }
    throw new AppError(
      "AI_PROVIDER_ERROR",
      `Network error calling ${params.providerName}: ${(err as Error).message}`,
      { cause: err }
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw classifyHttpStatusError(response.status, params.providerName, errText);
  }

  return response;
}

export async function readSseEvents(params: {
  response: Response;
  providerName: string;
  signal?: AbortSignal;
  onData: (dataPayload: string) => void;
}): Promise<void> {
  if (!params.response.body) {
    throw new AppError(
      "AI_INVALID_RESPONSE",
      `${params.providerName} returned no response body for stream.`
    );
  }

  const reader = params.response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) {
          continue;
        }
        const payload = line.slice(5).trim();
        if (payload && payload !== "[DONE]") {
          params.onData(payload);
        }
      }
    }

    const trailing = buffer.trim();
    if (trailing.startsWith("data:")) {
      const payload = trailing.slice(5).trim();
      if (payload && payload !== "[DONE]") {
        params.onData(payload);
      }
    }
  } catch (err) {
    if (params.signal?.aborted) {
      throw new AppError("CANCELLED", "AI streaming request cancelled.");
    }
    throw err;
  }
}
