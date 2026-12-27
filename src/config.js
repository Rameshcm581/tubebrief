import { DEFAULT_MODELS } from "./summarize/gemini.js";
import { DEFAULT_MAX_SINGLE_PASS_CHARS, DEFAULT_WINDOW_CHARS } from "./summarize/summarize.js";

// Load .env if present (Node 20.12+). A missing file is fine.
try {
  process.loadEnvFile();
} catch {
  /* no .env */
}

function positiveInt(value, fallback) {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function loadConfig(env = process.env) {
  return {
    apiKey: env.GOOGLE_API_KEY || env.GEMINI_API_KEY || "",
    baseUrl: env.GEMINI_BASE_URL || undefined,
    models: env.GEMINI_MODELS ? env.GEMINI_MODELS.split(",").map((m) => m.trim()).filter(Boolean) : DEFAULT_MODELS,
    maxSinglePassChars: positiveInt(env.MAX_SINGLE_PASS_CHARS, DEFAULT_MAX_SINGLE_PASS_CHARS),
    windowChars: positiveInt(env.WINDOW_CHARS, DEFAULT_WINDOW_CHARS),
    port: positiveInt(env.PORT, 4318),
  };
}
