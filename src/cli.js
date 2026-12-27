#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { GeminiError, summarizeVideo } from "./summarize/index.js";
import { formatBlocks, formatTimestamp, linkTimestamps, toBlocks } from "./transcript/format.js";
import { TranscriptError, describeAttempts, getTranscript } from "./transcript/index.js";

const USAGE = `tubebrief: summarize a YouTube video from its full transcript

Usage:
  tubebrief summarize <url|id> [options]    summarize the video
  tubebrief transcript <url|id> [options]   print the timestamped transcript

Options:
  --lang <code>        caption language to prefer (default: en)
  --language <name>    language to write the summary in (default: English)
  --file <path>        read captions from a file (VTT, SRT, JSON3, XML, or "0:12 text" lines)
                       instead of fetching them
  --links              turn [MM:SS] citations into youtu.be links (summarize)
  --json               print JSON instead of text
  --verbose            show every caption source that was tried
  -h, --help           show this help

Environment: GOOGLE_API_KEY (required for summarize). See .env.example.`;

function printAttempts(attempts, stream = process.stderr) {
  for (const line of describeAttempts(attempts)) stream.write(`  ${line}\n`);
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      lang: { type: "string", default: "en" },
      language: { type: "string", default: "English" },
      file: { type: "string" },
      links: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      verbose: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const [command, target] = positionals;
  if (values.help || !command || !["summarize", "transcript"].includes(command) || !target) {
    process.stdout.write(`${USAGE}\n`);
    return values.help ? 0 : 1;
  }

  const config = loadConfig();
  const provided = values.file ? await readFile(values.file, "utf8") : undefined;

  if (command === "transcript") {
    const transcript = await getTranscript(target, { lang: values.lang, provided });
    if (values.verbose) printAttempts(transcript.attempts);
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ ...transcript, cues: transcript.cues }, null, 2)}\n`);
    } else {
      process.stderr.write(`source: ${transcript.source}, language: ${transcript.language}, cues: ${transcript.cues.length}, length: ${formatTimestamp(transcript.durationSec)}\n`);
      process.stdout.write(`${formatBlocks(toBlocks(transcript.cues))}\n`);
    }
    return 0;
  }

  const result = await summarizeVideo(target, {
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    models: config.models,
    maxSinglePassChars: config.maxSinglePassChars,
    windowChars: config.windowChars,
    lang: values.lang,
    language: values.language,
    provided,
  });
  if (values.verbose) printAttempts(result.transcript.attempts);

  const summary = values.links ? linkTimestamps(result.summary, result.videoId) : result.summary;
  if (values.json) {
    process.stdout.write(`${JSON.stringify({ ...result, summary }, null, 2)}\n`);
    return 0;
  }
  process.stderr.write(
    `${result.title ?? result.videoId} | transcript: ${result.transcript.source} (${result.transcript.language}) | ${result.mode} via ${result.model}\n`,
  );
  if (result.removedTimestamps) {
    process.stderr.write(`note: removed ${result.removedTimestamps} timestamp(s) that fall outside the video\n`);
  }
  if (result.truncated) process.stderr.write("note: the model hit its output limit; the summary may be cut short\n");
  process.stdout.write(`${summary}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof TranscriptError) {
    process.stderr.write(`Error: ${error.message}\n`);
    if (error.attempts.length) {
      process.stderr.write("What each caption source reported:\n");
      printAttempts(error.attempts);
      process.stderr.write("If you have the captions another way, pass them with --file.\n");
    }
  } else if (error instanceof GeminiError) {
    process.stderr.write(`Error (${error.code}): ${error.message}\n`);
  } else {
    process.stderr.write(`Error: ${error?.message ?? error}\n`);
  }
  process.exitCode = 1;
}
