// Parsers that turn the caption formats YouTube (and yt-dlp) produce into one
// cue shape: { start, end, text } with times in seconds.

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const hex = entity[1].toLowerCase() === "x";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED[entity.toLowerCase()] ?? match;
  });
}

function normalize(value) {
  return value.replace(/\s+/g, " ").trim();
}

function makeCue(start, end, text) {
  return { start, end: Math.max(start, end), text };
}

/** YouTube `fmt=json3` captions. */
export function parseJson3(raw) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return [];
  }
  const cues = [];
  for (const event of payload?.events ?? []) {
    if (!Array.isArray(event.segs)) continue;
    const text = normalize(event.segs.map((seg) => seg.utf8 ?? "").join(""));
    if (!text) continue;
    const start = (event.tStartMs ?? 0) / 1000;
    cues.push(makeCue(start, start + (event.dDurationMs ?? 0) / 1000, text));
  }
  return cues;
}

function attribute(attrs, name) {
  const match = attrs.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? Number.parseFloat(match[1]) : null;
}

function xmlText(inner) {
  // Caption XML is sometimes double-encoded (&amp;#39;), so decode twice.
  const stripped = inner.replace(/<[^>]+>/g, "");
  return normalize(decodeEntities(decodeEntities(stripped)));
}

/** YouTube XML captions: classic `<text start dur>` and srv3 `<p t d>`. */
export function parseXml(raw) {
  const cues = [];

  for (const match of raw.matchAll(/<p\b([^>]*?)(?<!\/)>([\s\S]*?)<\/p>/g)) {
    const t = attribute(match[1], "t");
    if (t === null) continue;
    const d = attribute(match[1], "d") ?? 0;
    const text = xmlText(match[2]);
    if (text) cues.push(makeCue(t / 1000, (t + d) / 1000, text));
  }
  if (cues.length) return cues;

  for (const match of raw.matchAll(/<text\b([^>]*?)(?<!\/)>([\s\S]*?)<\/text>/g)) {
    const start = attribute(match[1], "start");
    if (start === null) continue;
    const dur = attribute(match[1], "dur") ?? 0;
    const text = xmlText(match[2]);
    if (text) cues.push(makeCue(start, start + dur, text));
  }
  return cues;
}

const CUE_TIME =
  /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})/;

function seconds(h, m, s, ms) {
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

/**
 * WebVTT and SRT. YouTube's auto-generated VTT repeats the previous line in
 * every cue (rolling captions), so a line that already appeared in the previous
 * multi-line cue is dropped instead of being emitted twice.
 */
export function parseVtt(raw) {
  const cues = [];
  let previousLines = [];

  for (const block of raw.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((line) => CUE_TIME.test(line));
    if (at === -1) continue;

    const t = lines[at].match(CUE_TIME);
    const start = seconds(t[1], t[2], t[3], t[4]);
    const end = seconds(t[5], t[6], t[7], t[8]);

    const textLines = lines
      .slice(at + 1)
      .map((line) => normalize(decodeEntities(line.replace(/<[^>]+>/g, ""))))
      .filter(Boolean);

    const rolling = textLines.length > 1 || previousLines.length > 1;
    const fresh = rolling ? textLines.filter((line) => !previousLines.includes(line)) : textLines;
    previousLines = textLines;

    const text = fresh.join(" ");
    if (text) cues.push(makeCue(start, end, text));
  }
  return cues;
}

const TS = String.raw`(?:(\d{1,2}):)?(\d{1,2}):(\d{2})`;
const TS_ONLY = new RegExp(String.raw`^\s*\[?${TS}\]?\s*$`);
const TS_THEN_TEXT = new RegExp(String.raw`^\s*\[?${TS}\]?\s*[-–—:]?\s*(\S.*)$`);

/** Plain text such as a copy of YouTube's transcript panel: `0:12 text` or `[01:02] text`. */
export function parseTimestampedText(raw) {
  const found = [];
  let pending = null;

  for (const line of raw.replace(/\r/g, "").split("\n")) {
    if (!line.trim()) continue;
    const only = line.match(TS_ONLY);
    if (only) {
      pending = seconds(only[1], only[2], only[3], 0);
      continue;
    }
    const inline = line.match(TS_THEN_TEXT);
    if (inline) {
      found.push({ start: seconds(inline[1], inline[2], inline[3], 0), text: normalize(inline[4]) });
      pending = null;
    } else if (pending !== null) {
      found.push({ start: pending, text: normalize(line) });
      pending = null;
    }
  }

  return found.map((cue, i) =>
    makeCue(cue.start, found[i + 1]?.start ?? cue.start + 3, cue.text),
  );
}

/** Detects the format of a caption payload and parses it. Returns cues sorted by start. */
export function parseCaptions(raw) {
  if (typeof raw !== "string") return [];
  const text = raw.replace(/^﻿/, "").trim();
  if (!text) return [];

  let cues;
  if (text.startsWith("{")) cues = parseJson3(text);
  else if (text.startsWith("WEBVTT") || CUE_TIME.test(text)) cues = parseVtt(text);
  else if (text.startsWith("<")) cues = parseXml(text);
  else cues = parseTimestampedText(text);

  return cues
    .filter((cue) => cue.text.length > 0 && Number.isFinite(cue.start))
    .sort((a, b) => a.start - b.start);
}
