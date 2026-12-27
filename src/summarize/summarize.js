import { formatBlocks, formatTimestamp, toBlocks, validateTimestamps, windowBlocks } from "../transcript/format.js";
import { mapPrompt, reducePrompt, singlePassPrompt, systemPrompt } from "./prompts.js";

export const DEFAULT_MAX_SINGLE_PASS_CHARS = 600_000; // about 150k tokens
export const DEFAULT_WINDOW_CHARS = 150_000;

function videoLine(transcript) {
  const { title, author } = transcript.meta ?? {};
  const parts = [`Title: ${title || "unknown"}`, `Channel: ${author || "unknown"}`, `Transcript language: ${transcript.language || "unknown"}`];
  if (transcript.durationSec) parts.push(`Duration: ${formatTimestamp(transcript.durationSec)}`);
  return parts.join("\n");
}

/**
 * Summarizes a transcript.
 *
 * Normal path ("full"): the whole transcript goes into one request, so the model
 * sees every moment of the video and nothing is retrieved or sampled.
 *
 * Very long transcripts ("map-reduce"): the transcript is cut into consecutive
 * windows, each window is condensed to timestamped notes, and one final request
 * summarizes the notes. This also kicks in if Gemini reports the single request
 * was too large, so a long video degrades to a slower summary instead of failing.
 */
export async function summarizeTranscript(transcript, gemini, options = {}) {
  const {
    language = "English",
    maxSinglePassChars = DEFAULT_MAX_SINGLE_PASS_CHARS,
    windowChars = DEFAULT_WINDOW_CHARS,
  } = options;

  const blocks = toBlocks(transcript.cues);
  const text = formatBlocks(blocks);
  const system = systemPrompt(language);
  const header = videoLine(transcript);
  const maxSeconds = Math.max(transcript.durationSec ?? 0, blocks.at(-1)?.end ?? 0);

  let mode = "full";
  let result = null;
  let windows = 1;

  if (text.length <= maxSinglePassChars) {
    try {
      result = await gemini.generate({ system, prompt: singlePassPrompt(header, text) });
    } catch (error) {
      if (error.code !== "CONTEXT_TOO_LARGE") throw error;
    }
  }

  if (!result) {
    mode = "map-reduce";
    const parts = windowBlocks(blocks, windowChars);
    windows = parts.length;
    const notes = [];
    for (const [i, part] of parts.entries()) {
      const label = `${formatTimestamp(part.start)} to ${formatTimestamp(part.end)}`;
      const note = await gemini.generate({
        system,
        prompt: mapPrompt(header, i + 1, parts.length, part.text, label),
        maxOutputTokens: 2048,
      });
      notes.push(`--- Part ${i + 1} (${label}) ---\n${note.text}`);
    }
    result = await gemini.generate({ system, prompt: reducePrompt(header, notes.join("\n\n")) });
  }

  const checked = validateTimestamps(result.text, maxSeconds);
  return {
    summary: checked.text,
    timestamps: checked.timestamps,
    removedTimestamps: checked.removed,
    mode,
    windows,
    model: result.model,
    truncated: result.finishReason === "MAX_TOKENS",
    transcriptChars: text.length,
  };
}
