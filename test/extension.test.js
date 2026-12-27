import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SERVER, describeResult, friendlyError, inlineParts, timestampSeconds, tokenizeAnswer, videoIdFromUrl } from "../extension/lib.js";
import { scrapeTranscriptFromPage, seekInPage } from "../extension/page.js";
import { formatTimestamp, validateTimestamps } from "../src/transcript/format.js";
import { parseCaptions } from "../src/transcript/parse.js";

const ID = "abc123XYZ89";

test("manifest is valid MV3 and only asks for what the panel uses", async () => {
  const manifest = JSON.parse(await readFile(new URL("../extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions.sort(), ["scripting", "sidePanel"]);
  assert.deepEqual(manifest.host_permissions, ["https://www.youtube.com/*", "http://127.0.0.1/*"]);
  assert.equal(manifest.side_panel.default_path, "panel.html");
  assert.equal(SERVER, "http://127.0.0.1:4318", "must match the server's default port");
});

test("videoIdFromUrl only accepts www.youtube.com watch, shorts and live pages", () => {
  assert.equal(videoIdFromUrl(`https://www.youtube.com/watch?v=${ID}&t=5`), ID);
  assert.equal(videoIdFromUrl(`https://www.youtube.com/shorts/${ID}`), ID);
  assert.equal(videoIdFromUrl(`https://www.youtube.com/live/${ID}/`), ID);
  for (const bad of [undefined, "", "nope", `https://youtu.be/${ID}`, `https://evil.example/watch?v=${ID}`, "https://www.youtube.com/watch?v=short", "https://www.youtube.com/"]) {
    assert.equal(videoIdFromUrl(bad), null, String(bad));
  }
});

test("the panel's timestamp format agrees with the server's", () => {
  for (const seconds of [0, 9, 65, 599, 3599, 3600, 3725, 36000]) {
    const label = formatTimestamp(seconds);
    assert.equal(timestampSeconds(label), seconds, label);
    const [part] = inlineParts(`see [${label}] here`).filter((p) => p.type === "ts");
    assert.deepEqual([part.label, part.seconds], [label, seconds]);
    // and the server's validator sees the same timestamp as valid
    assert.deepEqual(validateTimestamps(`[${label}]`, seconds).timestamps, [{ label, seconds }]);
  }
});

test("tokenizeAnswer turns model Markdown into blocks with clickable timestamps", () => {
  const blocks = tokenizeAnswer(
    [
      "**TL;DR** The talk covers caching [00:12].",
      "It continues here.",
      "",
      "## Key points",
      "* **Eviction** is first [01:05]",
      "- Invalidation is second",
      "",
      "1. One",
      "2) Two",
    ].join("\n"),
  );
  assert.deepEqual(blocks.map((b) => b.type), ["p", "heading", "ul", "ol"]);

  const [para] = blocks;
  assert.equal(para.parts[0].type, "bold");
  assert.ok(para.parts.some((p) => p.type === "ts" && p.seconds === 12));
  assert.ok(para.parts.some((p) => p.type === "text" && p.value.includes("It continues here.")), "adjacent lines join one paragraph");

  assert.equal(blocks[2].items.length, 2);
  assert.ok(blocks[2].items[0].some((p) => p.type === "ts" && p.seconds === 65));
  assert.equal(blocks[3].items.length, 2);
  assert.ok(!("text" in blocks[0]), "internal bookkeeping must not leak into blocks");
});

test("model output is never turned into markup: tags stay plain text", () => {
  const blocks = tokenizeAnswer("<img src=x onerror=alert(1)> **<b>hi</b>**");
  const flat = JSON.stringify(blocks);
  assert.ok(flat.includes("<img src=x onerror=alert(1)>"));
  for (const part of blocks[0].parts) assert.ok(["text", "bold", "ts"].includes(part.type));
});

test("friendlyError and describeResult", () => {
  assert.match(friendlyError(404, { code: "NO_TRANSCRIPT" }), /No captions/);
  assert.match(friendlyError(500, { code: "AUTH" }), /GOOGLE_API_KEY/);
  assert.match(friendlyError(429, { code: "RATE_LIMITED" }), /rate limiting/);
  assert.equal(friendlyError(400, { error: "Bad thing." }), "Bad thing.");
  assert.match(friendlyError(502, {}), /HTTP 502/);

  assert.equal(
    describeResult({ mode: "full", model: "m", transcript: { source: "library", language: "en" } }),
    "Transcript: library (en) · full transcript · m",
  );
  assert.match(describeResult({ mode: "map-reduce", windows: 3, transcript: {} }), /long video, 3 parts/);
});

// ---------- injected page functions, against a minimal fake DOM ----------

function el({ text = "", label = "", children = {}, onClick, closest } = {}) {
  return {
    textContent: text,
    getAttribute: (name) => (name === "aria-label" ? label : null),
    // like the real thing, a comma-separated selector matches any of its parts
    querySelector: (selector) => selector.split(",").map((part) => children[part.trim()]).find(Boolean) ?? null,
    closest: (selector) => closest?.(selector) ?? null,
    click: () => onClick?.(),
  };
}

function withDom(dom, fn) {
  const saved = { document: globalThis.document, location: globalThis.location, innerHeight: globalThis.innerHeight };
  Object.assign(globalThis, dom);
  return Promise.resolve(fn()).finally(() => {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
  });
}

// Current YouTube markup: <transcript-segment-view-model> with a timestamp div and a role="text" span.
function segment(time, text, extra = {}) {
  return el({
    children: { ".ytwTranscriptSegmentViewModelTimestamp": el({ text: `  ${time}\n` }), '[role="text"]': el({ text: `  ${text}  \n` }) },
    ...extra,
  });
}

// Older markup: <ytd-transcript-segment-renderer> with .segment-timestamp / .segment-text.
function legacySegment(time, text) {
  return el({ children: { ".segment-timestamp": el({ text: time }), ".segment-text": el({ text }) } });
}

const ROW = "transcript-segment-view-model, ytd-transcript-segment-renderer";

test("scrape reads an already-open transcript panel (current and older layouts)", async () => {
  for (const rows of [
    [segment("0:00", "hello"), segment("1:02", "world   again"), el()],
    [legacySegment("0:00", "hello"), legacySegment("1:02", "world again")],
  ]) {
    const out = await withDom(
      { document: { querySelectorAll: (s) => (s === ROW ? rows : []), querySelector: () => null } },
      scrapeTranscriptFromPage,
    );
    assert.deepEqual(out, { ok: true, text: "0:00 hello\n1:02 world again", lines: 2, title: "", channel: "" });
    // what the page sends is what the server's parser reads
    assert.deepEqual(parseCaptions(out.text).map((c) => [c.start, c.text]), [[0, "hello"], [62, "world again"]]);
  }
});

test("scrape opens the panel via the Show transcript button, then closes it", async () => {
  let rows = [];
  let closed = false;
  const closeButton = el({ onClick: () => { closed = true; } });
  const panel = el({ children: { 'button[aria-label="Close"]': closeButton } });
  const show = el({ text: "Show transcript", onClick: () => { rows = [segment("0:05", "opened", { closest: (s) => (s === "ytd-engagement-panel-section-list-renderer" ? panel : null) })]; } });
  const document = {
    querySelectorAll: (s) => (s === "button" ? [el({ text: "Like" }), show] : s === ROW ? rows : []),
    querySelector: (s) => (s === ROW ? rows[0] ?? null : null),
  };
  const out = await withDom({ document }, scrapeTranscriptFromPage);
  assert.equal(out.ok, true);
  assert.equal(out.text, "0:05 opened");
  assert.equal(closed, true);
});

test("scrape also returns the video title and channel from the page", async () => {
  const rows = [segment("0:00", "hello")];
  const found = {
    "ytd-watch-metadata h1, #title h1, h1.ytd-watch-metadata": el({ text: "  Me at\n the zoo " }),
    "#owner #channel-name a": el({ text: "jawed" }),
  };
  const lookup = (selector) => selector.split(",").map((part) => found[part.trim()] ?? found[selector]).find(Boolean) ?? null;
  const out = await withDom(
    { document: { title: "ignored - YouTube", querySelectorAll: (s) => (s === ROW ? rows : []), querySelector: lookup } },
    scrapeTranscriptFromPage,
  );
  assert.equal(out.title, "Me at the zoo");
  assert.equal(out.channel, "jawed");

  // no heading element: fall back to the tab title without the " - YouTube" suffix
  const fallback = await withDom(
    { document: { title: "Me at the zoo - YouTube", querySelectorAll: (s) => (s === ROW ? rows : []), querySelector: () => null } },
    scrapeTranscriptFromPage,
  );
  assert.equal(fallback.title, "Me at the zoo");
});

test("scrape explains when there is no transcript button", async () => {
  const out = await withDom({ document: { querySelectorAll: () => [], querySelector: () => null } }, scrapeTranscriptFromPage);
  assert.equal(out.ok, false);
  assert.match(out.reason, /Show transcript/);
});

function video({ paused = true, readyState = 4, ad = false, visible = true } = {}) {
  return {
    paused,
    readyState,
    currentTime: 0,
    getBoundingClientRect: () => (visible ? { width: 640, height: 360, top: 10, bottom: 370 } : { width: 0, height: 0, top: 0, bottom: 0 }),
    closest: (s) => (ad && s === ".ad-showing" ? {} : null),
  };
}

test("seekInPage seeks the visible, playing video of the expected page only", async () => {
  const playing = video({ paused: false });
  const idle = video();
  const dom = (href, videos) => ({
    location: { href },
    innerHeight: 800,
    document: { querySelectorAll: () => videos },
  });

  assert.equal(await withDom(dom(`https://www.youtube.com/watch?v=${ID}`, [idle, playing]), () => seekInPage(ID, 65)), true);
  assert.equal(playing.currentTime, 65);
  assert.equal(idle.currentTime, 0);

  const shorts = video();
  assert.equal(await withDom(dom(`https://www.youtube.com/shorts/${ID}`, [shorts]), () => seekInPage(ID, 3)), true);
  assert.equal(shorts.currentTime, 3);

  const other = video();
  assert.equal(await withDom(dom("https://www.youtube.com/watch?v=zzzzzzzzzzz", [other]), () => seekInPage(ID, 9)), false, "different video");
  assert.equal(other.currentTime, 0);

  const ad = video({ ad: true });
  assert.equal(await withDom(dom(`https://www.youtube.com/watch?v=${ID}`, [ad]), () => seekInPage(ID, 9)), false, "ad playing");
  assert.equal(await withDom(dom(`https://www.youtube.com/watch?v=${ID}`, [video({ readyState: 0 })]), () => seekInPage(ID, 9)), false, "not ready");
  assert.equal(await withDom(dom(`https://www.youtube.com/watch?v=${ID}`, [video({ visible: false })]), () => seekInPage(ID, 9)), false, "no visible player");
});

test("every extension script parses (panel.js uses chrome.* and top-level await, so it cannot be imported here)", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  for (const file of ["panel.js", "page.js", "lib.js", "background.js"]) {
    await promisify(execFile)(process.execPath, ["--check", new URL(`../extension/${file}`, import.meta.url).pathname]);
  }
});
