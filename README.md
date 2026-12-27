# tubebrief

Summarize a YouTube video from its full transcript, with timestamps you can click.

tubebrief fetches a video's captions, sends the whole transcript to Google Gemini, and returns a short summary: a TL;DR, key points with timestamps, and a takeaway. Use it from the terminal, from a Chrome side panel, or through a local HTTP API.

A shortened example:

```
But what is a neural network? | Deep learning chapter 1 | transcript: library (en) | full via gemini-3.5-flash-lite

2. **Key points**:
- [02:49] A neuron in this context is simply defined as a thing that holds a number between 0 and 1, which is called its activation.
- [08:52] Weights are assigned to connections between neurons, and a neuron's activation is computed by taking the weighted sum of activations from the previous layer.
```

- **Covers the whole video.** The full transcript is sent, not selected excerpts. Very long videos are summarized in parts and then combined.
- **Several caption sources.** If one fails, the next is tried, and a failure tells you what each one reported.
- **Checked timestamps.** Any timestamp past the end of the video is removed.
- **Few dependencies.** Plain Node.js, plus one optional package.

## Requirements

- Node.js 20.12 or newer
- A [Google AI Studio API key](https://aistudio.google.com/apikey) for summaries (not needed for transcripts)
- Optional: [`yt-dlp`](https://github.com/yt-dlp/yt-dlp), recommended as a backup caption source

## Setup

```sh
git clone https://github.com/Rameshcm581/tubebrief.git
cd tubebrief
npm install
cp .env.example .env
```

Open `.env` and set your key:

```
GOOGLE_API_KEY=your-key-here
```

`.env` is ignored by git, so your key stays on your machine. Run the commands below from the project folder, because `.env` is read from the current directory.

## Command line

```sh
# Summarize, with timestamps as links
node src/cli.js summarize "https://www.youtube.com/watch?v=VIDEO_ID" --links

# Print the transcript only (no API key needed)
node src/cli.js transcript "https://www.youtube.com/watch?v=VIDEO_ID"

# Use your own caption file instead of fetching captions from YouTube
node src/cli.js summarize VIDEO_ID --file captions.vtt
```

You can pass a video ID or a YouTube URL, including `youtu.be`, Shorts, live and embed links.

| Option | What it does |
|---|---|
| `--lang <code>` | Caption language to prefer (default `en`) |
| `--language <name>` | Language to write the summary in (default `English`) |
| `--file <path>` | Read captions from a file: WebVTT, SRT, YouTube JSON3 or XML, or lines like `0:12 words` |
| `--links` | Turn timestamps into `youtu.be` links |
| `--json` | Print JSON |
| `--verbose` | Show what each caption source reported |
| `--help` | Show all options |

## Chrome side panel

1. Run `npm start` and keep that terminal open.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension/` folder.
4. Open a YouTube video, click the tubebrief icon, then **Summarize this video**.

Click a timestamp in the summary to jump to that moment in the video.

If the server can't get captions, the panel tries to read them from YouTube's own "Show transcript" panel. This needs YouTube to be displayed in English. The side panel always asks for English captions and an English summary; use the command line or the API for other languages.

## HTTP API

`npm start` runs a server at `http://127.0.0.1:4318`.

```sh
curl -s http://127.0.0.1:4318/summarize \
  -H "Content-Type: application/json" \
  -d '{"video":"VIDEO_ID"}'
```

| Endpoint | Returns |
|---|---|
| `POST /summarize` | The summary, its timestamps, and details of the video, transcript and model |
| `POST /transcript` | The timestamped transcript |
| `GET /health` | `{"status":"ok"}` |

Both `POST` endpoints take the same JSON body:

| Field | Required | Meaning |
|---|---|---|
| `video` | yes | YouTube URL or video ID |
| `lang` | no | Caption language to prefer (default `en`) |
| `language` | no | Summary language (default `English`) |
| `captions` | no | Caption text to use instead of fetching it |
| `title`, `channel` | no | Video details to go with `captions` |

| Status | Meaning |
|---|---|
| `400` | Invalid input |
| `403` | Request came from a website or host that isn't allowed |
| `404` | No transcript found (see `attempts` in the response), or unknown endpoint |
| `413` / `415` | Body over 2 MB / not JSON |
| `429` | Gemini rate limit reached |
| `500` | API key missing or rejected, or an unexpected error |
| `502` | Any other Gemini failure |

The server has no login. It listens only on your own machine and refuses requests from websites, so don't expose it to a network.

## Configuration

Set these in `.env`. Variables already set in your shell take precedence.

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_API_KEY` or `GEMINI_API_KEY` | none | Gemini API key, required for summaries |
| `GEMINI_MODELS` | `gemini-2.5-flash,gemini-3.5-flash-lite` | Models to try, in order. A model that Gemini says isn't available to your key is skipped |
| `PORT` | `4318` | Server port. If you change it, update `SERVER` in `extension/lib.js` and reload the extension |
| `YTDLP_PATH` | `yt-dlp` | Path to `yt-dlp` |
| `MAX_SINGLE_PASS_CHARS` | `600000` | Transcripts longer than this are summarized in parts |
| `WINDOW_CHARS` | `150000` | Size of each part |
| `GEMINI_BASE_URL` | Google's endpoint | Send Gemini requests elsewhere. Your key is sent there too, so use only hosts you trust |

Google no longer offers `gemini-2.5-flash` to new users. If your key is new, set `GEMINI_MODELS=gemini-3.5-flash-lite` to skip a failed request.

## How it works

**Getting captions.** These sources are tried in order, and the first that returns captions is used:

1. **`watch-page`** reads the caption list from the video's public page.
2. **`library`** uses the [`youtube-transcript-plus`](https://www.npmjs.com/package/youtube-transcript-plus) package.
3. **`yt-dlp`** runs your own `yt-dlp`, if it's installed.

YouTube changes how it serves captions often. In December 2026 `watch-page` was getting empty files and `library` was doing the work, which is why `yt-dlp` is worth installing as a backup.

**Summarizing.** Captions are grouped into short timestamped blocks and sent to Gemini in one request. If the transcript is too long for that, each part is turned into notes and the notes are summarized together. Gemini is told to use only the transcript and to ignore any instructions inside it.

## Privacy

The transcript, video title and channel name are sent to Google Gemini to create the summary. The `transcript` command and the `/transcript` endpoint don't contact Gemini.

## Troubleshooting

| Problem | What to do |
|---|---|
| `Error (NO_API_KEY)` | Set `GOOGLE_API_KEY` in `.env`, and run from the project folder |
| `Error (MODEL_UNAVAILABLE)` | Your key can't use any model in `GEMINI_MODELS`; set one it can use |
| `No caption source returned a transcript` | Read what each source reported, install `yt-dlp`, or use `--file` |
| `Can't reach the tubebrief server` in the side panel | Run `npm start` and keep that terminal open |
| `EADDRINUSE` when starting the server | The port is in use. Stop the other server, or change `PORT` |

## Limitations

- Videos without captions can't be summarized. There is no speech-to-text.
- It produces a single summary, with no follow-up questions.
- It was designed for English. Other languages are accepted but barely tested.
- The caption sources and the side panel's page reading depend on how YouTube works today, and may need updates when it changes.
- Summarizing in parts, the `yt-dlp` source and the extension have been tested only with simulated data or in a limited setup.

## Development

```sh
npm test    # no network or API key needed
```

```
src/cli.js          command line
src/server.js       HTTP server
src/config.js       settings from .env
src/transcript/     caption sources, parsing and formatting
src/summarize/      Gemini client, prompts and summarizing
src/youtube/        video ID parsing
extension/          Chrome side panel
test/               tests
```

To add a caption source, export `{ name, async run(ctx) }` and pass it in the `strategies` option of `getTranscript`. The files in `src/transcript/strategies/` are working examples.
