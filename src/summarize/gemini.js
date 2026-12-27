// Minimal Gemini client over the REST API (no SDK), with model fallback and
// retries for transient errors.

export class GeminiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GeminiError";
    this.code = code;
  }
}

/** Tried in order. A model that answers 404 for this key is skipped from then on. */
export const DEFAULT_MODELS = ["gemini-2.5-flash", "gemini-3.5-flash-lite"];

export const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function errorFrom(status, body) {
  const message = String(body?.error?.message ?? "").slice(0, 300);
  if (status === 404) return new GeminiError("MODEL_UNAVAILABLE", message || "Model not found for this API key.");
  if (status === 401 || status === 403 || /api key not valid/i.test(message)) {
    return new GeminiError("AUTH", message || "The Gemini API key was rejected.");
  }
  if (status === 400 && /token/i.test(message) && /(exceed|too (large|long)|limit)/i.test(message)) {
    return new GeminiError("CONTEXT_TOO_LARGE", message);
  }
  if (status === 429) return new GeminiError("RATE_LIMITED", message || "Gemini rate limit reached.");
  if (status >= 500) return new GeminiError("UPSTREAM", message || `Gemini returned HTTP ${status}.`);
  return new GeminiError("API_ERROR", message || `Gemini returned HTTP ${status}.`);
}

export function createGemini({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  models = DEFAULT_MODELS,
  fetch: fetchImpl = globalThis.fetch,
  sleep = sleepMs,
  retries = 2,
  timeoutMs = 120_000,
} = {}) {
  if (!apiKey) {
    throw new GeminiError("NO_API_KEY", "Set GOOGLE_API_KEY (a Google AI Studio key) to summarize.");
  }
  const unavailable = new Set();

  async function callOnce(model, { system, prompt, maxOutputTokens }) {
    const response = await fetchImpl(`${baseUrl}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, topP: 0.95, maxOutputTokens },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw errorFrom(response.status, body);

    const blocked = body?.promptFeedback?.blockReason;
    if (blocked) throw new GeminiError("BLOCKED", `Gemini blocked the request (${blocked}).`);

    const candidate = body?.candidates?.[0];
    const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? "").join("").trim();
    if (!text) {
      throw new GeminiError("EMPTY", `Gemini returned an empty answer${candidate?.finishReason ? ` (${candidate.finishReason})` : ""}.`);
    }
    return { text, finishReason: candidate?.finishReason ?? null };
  }

  async function callWithRetry(model, request) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await callOnce(model, request);
      } catch (error) {
        const transient =
          error instanceof GeminiError
            ? error.code === "RATE_LIMITED" || error.code === "UPSTREAM"
            : error?.name === "TimeoutError" || error?.name === "TypeError"; // network failure
        if (!transient || attempt >= retries) {
          if (error instanceof GeminiError) throw error;
          throw new GeminiError("NETWORK", `Could not reach Gemini: ${error?.message ?? "request failed"}`);
        }
        await sleep(1000 * 2 ** attempt);
      }
    }
  }

  return {
    /** Returns { text, model, finishReason }. */
    async generate({ system, prompt, maxOutputTokens = 8192 }) {
      let last = null;
      for (const model of models) {
        if (unavailable.has(model)) continue;
        try {
          const result = await callWithRetry(model, { system, prompt, maxOutputTokens });
          return { ...result, model };
        } catch (error) {
          if (error.code !== "MODEL_UNAVAILABLE") throw error;
          unavailable.add(model);
          last = error;
        }
      }
      throw last ?? new GeminiError("NO_MODEL", "No Gemini model is available for this API key.");
    },
  };
}
