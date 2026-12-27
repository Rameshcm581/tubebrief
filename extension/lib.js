// Pure helpers for the side panel (no DOM, no chrome.* APIs) so they can be
// unit-tested in Node. The extension cannot import from ../src, so the
// timestamp format is duplicated here; test/extension.test.js checks the two
// stay in agreement.

export const SERVER = "http://127.0.0.1:4318";

export function videoIdFromUrl(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== "https://www.youtube.com") return null;
  const id = url.pathname === "/watch"
    ? url.searchParams.get("v")
    : url.pathname.match(/^\/(?:shorts|live)\/([\w-]+)\/?$/)?.[1];
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** "01:05" -> 65, "1:02:03" -> 3723 */
export function timestampSeconds(label) {
  const parts = label.split(":").map(Number);
  return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
}

/** Splits text into plain runs and [MM:SS] / [H:MM:SS] timestamps. */
function withTimestamps(text) {
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(/\[(\d{1,2}:[0-5]\d(?::[0-5]\d)?)\]/g)) {
    if (match.index > cursor) parts.push({ type: "text", value: text.slice(cursor, match.index) });
    parts.push({ type: "ts", label: match[1], seconds: timestampSeconds(match[1]) });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ type: "text", value: text.slice(cursor) });
  return parts;
}

/** Inline content: **bold** and timestamps. */
export function inlineParts(text) {
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(/\*\*(\S[\s\S]*?)\*\*/g)) {
    parts.push(...withTimestamps(text.slice(cursor, match.index)));
    parts.push({ type: "bold", parts: withTimestamps(match[1]) });
    cursor = match.index + match[0].length;
  }
  parts.push(...withTimestamps(text.slice(cursor)));
  return parts;
}

/**
 * Turns the model's light Markdown (headings, bullets, numbered lists,
 * paragraphs, bold) into a block structure the panel renders with
 * textContent only, so model output can never inject HTML.
 */
export function tokenizeAnswer(text) {
  const blocks = [];
  let open = null; // the list or paragraph currently being filled

  for (const line of String(text).trim().split(/\r?\n/)) {
    const content = line.trim();
    if (!content) {
      open = null;
      continue;
    }
    const heading = content.match(/^#{1,6}\s+(.+)/);
    const item = content.match(/^(?:[-*+•]|(\d+)[.)])\s+(.+)/);

    if (heading) {
      blocks.push({ type: "heading", parts: inlineParts(heading[1]) });
      open = null;
    } else if (item) {
      const type = item[1] ? "ol" : "ul";
      if (open?.type !== type) {
        open = { type, items: [], ...(item[1] ? { start: Number(item[1]) } : {}) };
        blocks.push(open);
      }
      open.items.push(inlineParts(item[2]));
    } else if (open?.type === "p") {
      open.text += ` ${content}`;
      open.parts = inlineParts(open.text);
    } else {
      open = { type: "p", text: content, parts: inlineParts(content) };
      blocks.push(open);
    }
  }
  return blocks.map(({ text: _text, ...block }) => block);
}

/** A short, actionable message for a failed request. */
export function friendlyError(status, body) {
  switch (body?.code) {
    case "NO_TRANSCRIPT":
      return "No captions could be fetched for this video. It may not have any.";
    case "INVALID_CAPTIONS":
      return "The transcript read from the page could not be understood.";
    case "NO_API_KEY":
    case "AUTH":
      return "The tubebrief server has no working Gemini key. Set GOOGLE_API_KEY in its .env file and restart it.";
    case "RATE_LIMITED":
      return "Gemini is rate limiting requests. Wait a minute and try again.";
    case "BLOCKED":
      return "Gemini declined to summarize this video.";
    default:
      return body?.error || `The server returned an error (HTTP ${status}).`;
  }
}

/** One-line description of how a summary was produced. */
export function describeResult(result) {
  const t = result.transcript ?? {};
  const how = result.mode === "map-reduce" ? `long video, ${result.windows} parts` : "full transcript";
  return `Transcript: ${t.source ?? "unknown"} (${t.language ?? "?"}) · ${how} · ${result.model ?? "model unknown"}`;
}
