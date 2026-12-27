import assert from "node:assert/strict";
import test from "node:test";
import { GeminiError, createGemini } from "../src/summarize/gemini.js";

const ok = (text, extra = {}) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text }] }, ...extra }] } });
const fail = (status, message = "") => ({ status, body: { error: { message } } });

/** Scripted fetch: each call consumes the next response (or throws it if it is an Error). */
function scripted(responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
  impl.calls = calls;
  return impl;
}

const request = { system: "SYS", prompt: "PROMPT" };
const noSleep = async () => {};

test("sends the key as a header and the prompts in the request body", async () => {
  const fetch = scripted([ok("hello")]);
  const gemini = createGemini({ apiKey: "KEY", models: ["m1"], fetch });
  const out = await gemini.generate(request);
  assert.deepEqual([out.text, out.model], ["hello", "m1"]);

  const [{ url, init }] = fetch.calls;
  assert.ok(url.endsWith("/models/m1:generateContent"));
  assert.ok(!url.includes("KEY"), "key must not be in the URL");
  assert.equal(init.headers["x-goog-api-key"], "KEY");
  const body = JSON.parse(init.body);
  assert.equal(body.systemInstruction.parts[0].text, "SYS");
  assert.equal(body.contents[0].parts[0].text, "PROMPT");
});

test("requires an API key", () => {
  assert.throws(() => createGemini({ apiKey: "" }), { code: "NO_API_KEY" });
});

test("skips a model that 404s and remembers it", async () => {
  const fetch = scripted([fail(404, "model not found"), ok("a"), ok("b")]);
  const gemini = createGemini({ apiKey: "K", models: ["old", "new"], fetch });
  assert.equal((await gemini.generate(request)).model, "new");
  assert.equal((await gemini.generate(request)).model, "new");
  assert.deepEqual(fetch.calls.map((c) => c.url.match(/models\/([^:]+)/)[1]), ["old", "new", "new"]);
});

test("fails with MODEL_UNAVAILABLE when every model is missing", async () => {
  const gemini = createGemini({ apiKey: "K", models: ["a", "b"], fetch: scripted([fail(404), fail(404)]) });
  await assert.rejects(gemini.generate(request), { code: "MODEL_UNAVAILABLE" });
});

test("retries rate limits with backoff, then succeeds", async () => {
  const waits = [];
  const fetch = scripted([fail(429), fail(503), ok("finally")]);
  const gemini = createGemini({ apiKey: "K", models: ["m"], fetch, sleep: async (ms) => waits.push(ms) });
  assert.equal((await gemini.generate(request)).text, "finally");
  assert.deepEqual(waits, [1000, 2000]);
});

test("gives up after the retry budget", async () => {
  const fetch = scripted([fail(429), fail(429), fail(429)]);
  const gemini = createGemini({ apiKey: "K", models: ["m"], fetch, sleep: noSleep });
  await assert.rejects(gemini.generate(request), { code: "RATE_LIMITED" });
  assert.equal(fetch.calls.length, 3);
});

test("network failures are retried and then reported as NETWORK", async () => {
  const fetch = scripted([new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed")]);
  const gemini = createGemini({ apiKey: "K", models: ["m"], fetch, sleep: noSleep });
  await assert.rejects(gemini.generate(request), { code: "NETWORK" });
});

test("auth and context-size errors are not retried and get distinct codes", async () => {
  const auth = scripted([fail(403, "API key not valid")]);
  await assert.rejects(createGemini({ apiKey: "K", models: ["m"], fetch: auth }).generate(request), { code: "AUTH" });
  assert.equal(auth.calls.length, 1);

  const big = scripted([fail(400, "The input token count exceeds the maximum number of tokens allowed")]);
  await assert.rejects(createGemini({ apiKey: "K", models: ["m"], fetch: big }).generate(request), { code: "CONTEXT_TOO_LARGE" });

  const other = scripted([fail(400, "something else")]);
  await assert.rejects(createGemini({ apiKey: "K", models: ["m"], fetch: other }).generate(request), { code: "API_ERROR" });
});

test("reports blocked and empty answers, and passes finishReason through", async () => {
  const blocked = scripted([{ status: 200, body: { promptFeedback: { blockReason: "SAFETY" } } }]);
  await assert.rejects(createGemini({ apiKey: "K", models: ["m"], fetch: blocked }).generate(request), { code: "BLOCKED" });

  const empty = scripted([{ status: 200, body: { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] } }]);
  await assert.rejects(createGemini({ apiKey: "K", models: ["m"], fetch: empty }).generate(request), (e) => e instanceof GeminiError && e.code === "EMPTY" && /MAX_TOKENS/.test(e.message));

  const cut = scripted([ok("partial", { finishReason: "MAX_TOKENS" })]);
  assert.equal((await createGemini({ apiKey: "K", models: ["m"], fetch: cut }).generate(request)).finishReason, "MAX_TOKENS");
});

test("baseUrl redirects requests (for proxies and test doubles)", async () => {
  const fetch = scripted([ok("x")]);
  await createGemini({ apiKey: "K", models: ["m"], baseUrl: "http://127.0.0.1:9/v1beta/models", fetch }).generate(request);
  assert.equal(fetch.calls[0].url, "http://127.0.0.1:9/v1beta/models/m:generateContent");
});
