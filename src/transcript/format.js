// Turning cues into the timestamped text the model reads, and checking the
// timestamps it writes back.

/** 65 -> "01:05", 3725 -> "1:02:05". */
export function formatTimestamp(totalSeconds) {
  const total = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${String(m).padStart(2, "0")}:${ss}`;
}

/** Matches `[MM:SS]` and `[H:MM:SS]`. Create a fresh regex per use (it is global). */
export function timestampPattern() {
  return /\[(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]/g;
}

function matchSeconds(match) {
  return match[3] === undefined
    ? Number(match[1]) * 60 + Number(match[2])
    : Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/**
 * Merges short caption cues into blocks of roughly `blockChars` characters, so
 * each `[MM:SS]` label covers a readable passage instead of a single phrase.
 */
export function toBlocks(cues, blockChars = 220) {
  const blocks = [];
  let current = null;
  for (const cue of cues) {
    if (!current || current.text.length >= blockChars) {
      current = { start: cue.start, end: cue.end, text: cue.text };
      blocks.push(current);
    } else {
      current.text += ` ${cue.text}`;
      current.end = Math.max(current.end, cue.end);
    }
  }
  return blocks;
}

export function formatBlocks(blocks) {
  return blocks.map((block) => `[${formatTimestamp(block.start)}] ${block.text}`).join("\n");
}

/**
 * Splits blocks into consecutive windows of at most `maxChars` formatted
 * characters (a single oversized block still gets its own window).
 */
export function windowBlocks(blocks, maxChars) {
  const windows = [];
  let current = null;
  for (const block of blocks) {
    const line = `[${formatTimestamp(block.start)}] ${block.text}`;
    if (!current || (current.chars + line.length + 1 > maxChars && current.lines.length > 0)) {
      current = { start: block.start, end: block.end, lines: [], chars: 0 };
      windows.push(current);
    }
    current.lines.push(line);
    current.chars += line.length + 1;
    current.end = Math.max(current.end, block.end);
  }
  return windows.map(({ start, end, lines }) => ({ start, end, text: lines.join("\n") }));
}

/**
 * Removes timestamps the model made up (beyond the end of the transcript) and
 * reports the valid ones. `slackSeconds` absorbs rounding at the very end.
 */
export function validateTimestamps(text, maxSeconds, slackSeconds = 5) {
  const valid = [];
  const seen = new Set();
  let removed = 0;

  const cleaned = text.replace(/ ?\[(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]/g, (whole) => {
    const match = whole.trim().match(/\[(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]/);
    const secs = matchSeconds(match);
    if (secs > maxSeconds + slackSeconds) {
      removed += 1;
      return "";
    }
    if (!seen.has(secs)) {
      seen.add(secs);
      valid.push({ label: match[0].slice(1, -1), seconds: secs });
    }
    return whole;
  });

  return { text: cleaned, timestamps: valid, removed };
}

/** `[01:05]` -> `[01:05](https://youtu.be/ID?t=65)` */
export function linkTimestamps(text, videoId) {
  return text.replace(timestampPattern(), (whole, ...groups) => {
    const secs = matchSeconds([whole, groups[0], groups[1], groups[2]]);
    return `[${whole.slice(1, -1)}](https://youtu.be/${videoId}?t=${secs})`;
  });
}
