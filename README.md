# tubebrief

Summarize a YouTube video from its **full transcript**, with a **multi-source caption fallback chain**.

A separate project from AskTube. AskTube answers questions by retrieving a few chunks; tubebrief sends the *whole* transcript to Gemini so a summary covers the entire video, and it tries several ways of getting captions before giving up.

Node 20.12+ (developed on 24). No runtime dependencies except one optional package.

## Quick start

```sh
npm install                               # installs the optional youtube-transcript-plus
[ -f .env ] || cp .env.example .env       # keeps an existing .env
```

Set `GOOGLE_API_KEY` in `.env` (get a key at <https://aistudio.google.com/apikey>), then run these from the project folder, because `.env` is read from the current directory:

```sh
node src/cli.js summarize "https://www.youtube.com/watch?v=VIDEO_ID" --links
node src/cli.js transcript VIDEO_ID --verbose     # captions only, no API key needed
npm start                        # local HTTP API on 127.0.0.1:4318
npm test                         # 74 tests, no network or API key needed
```

If YouTube blocks every automatic route, supply the captions yourself and skip YouTube entirely (`summarize` still calls Gemini):

```sh
node src/cli.js summarize VIDEO_ID --file captions.vtt
```

`--file` accepts WebVTT, SRT, YouTube JSON3 or XML, or plain text with lines like `0:12 words` (for example, copied from YouTube's "Show transcript" panel).

Other options: `--lang es` prefers Spanish captions, `--language Spanish` writes the summary in Spanish, `--json` prints JSON, and `--help` lists everything.

## How the summarize path works

1. The transcript is merged into ~220-character blocks, each prefixed with its timestamp: `[04:12] words...`.
2. **Normal case ("full")**: the entire transcript goes into one request. Nothing is retrieved or sampled, so the summary sees every moment of the video.
3. **Very long videos ("map-reduce")**: above `MAX_SINGLE_PASS_CHARS` (default 600,000 chars, about 150k tokens), or if Gemini reports the single request was too large, the transcript is cut into consecutive windows. Each window becomes timestamped notes and one final request summarizes the notes. Slower, but never truncates the head or tail.
4. **Timestamp check**: any `[MM:SS]` in the answer that falls beyond the end of the video is removed and counted (`removedTimestamps`). `--links` turns the rest into `https://youtu.be/ID?t=SECONDS` links.

The prompt tells the model to use only the transcript and to ignore any instructions that appear inside it.

## How the caption fallback works

Strategies run in order; the first one that returns cues wins. Every strategy records what it saw, so a total failure explains itself:

```
Error: No caption source returned a transcript for this video. ...
What each caption source reported:
  watch-page: no player response in the page (consent or bot-check page?)
  library: YoutubeTranscriptDisabledError: ...
  yt-dlp: yt-dlp is not installed
If you have the captions another way, pass them with --file.
```

| Order | Strategy | What it does |
|---|---|---|
| 0 | `provided` | Caption text you pass in (`--file`, or `captions` in the API). Used alone when present. |
| 1 | `watch-page` | Reads the caption track list embedded in the public watch page, prefers a human track in the exact language, then an auto-generated one, then the same base language (`en-GB` for `en`), then any language. Downloads as JSON3, then the default format. Only follows `https://*.youtube.com` URLs. Also fills in title, channel and duration. |
| 2 | `library` | The [`youtube-transcript-plus`](https://www.npmjs.com/package/youtube-transcript-plus) package (optional dependency), which reaches captions by a different route. |
| 3 | `yt-dlp` | Your own `yt-dlp` install, if present (`YTDLP_PATH` to override). Run without a shell, in a temp directory that is removed afterwards. |

**Install `yt-dlp` as a backup** (for example `uv tool install yt-dlp` or `pipx install yt-dlp`). When last checked (2026-12-27), YouTube returned empty caption files to `watch-page` on every video tried, so `library` was doing all the work. Without `yt-dlp` there is nothing behind it.

Add your own by exporting `{ name, async run(ctx) }` and passing `strategies` to `getTranscript`.

## Chrome extension

A side panel in `extension/` that summarizes the video you are watching.

1. `npm start` (the server must be running; the panel talks to `http://127.0.0.1:4318`).
2. Open `chrome://extensions`, enable **Developer mode**, **Load unpacked**, choose the `extension/` folder.
3. Open a YouTube video, click the tubebrief toolbar icon, press **Summarize this video**.

Every `[MM:SS]` in the summary is a button that seeks the player (it refuses while an ad is playing or if you have moved to another video). Summaries are kept per video while the panel is open.

The panel works on `www.youtube.com` watch, Shorts and live pages. It always asks for English captions and an English summary; use the CLI or the API for other languages.

**Browser fallback for captions.** If the server cannot get captions from any source (`NO_TRANSCRIPT`), the panel reads the transcript YouTube shows in its own "Show transcript" panel (opening and closing it), and sends those lines to the server as `captions`. That is a best-effort route: it depends on YouTube's current page structure, it only works for videos that have a transcript, and it finds the button by its English label, so YouTube must be displayed in English.

Model output is rendered with `textContent` only, never as HTML. If you change the server `PORT`, change `SERVER` in `extension/lib.js` to match and reload the extension. The host permission in `extension/manifest.json` already covers every port on 127.0.0.1.

## HTTP API (127.0.0.1 only)

`POST /summarize` and `POST /transcript` with `Content-Type: application/json`:

```json
{ "video": "https://youtu.be/VIDEO_ID", "lang": "en", "language": "English", "captions": "optional caption text", "title": "optional, with captions", "channel": "optional, with captions" }
```

Only `video` is required. For example:

```sh
curl -s http://127.0.0.1:4318/summarize -H "Content-Type: application/json" -d '{"video":"VIDEO_ID"}'
```

`GET /health` returns `{"status":"ok"}`. There is no web page at `/`. Same local hardening as AskTube: bound to 127.0.0.1, `Host` must match (blocks DNS rebinding), a browser `Origin` must be a `chrome-extension://` ID, 2 MB body cap, strict input validation, small in-memory LRU caches that share work between simultaneous identical requests. There is **no authentication**, so do not expose it beyond localhost.

Status codes: `400` bad input, `403` disallowed `Host` or `Origin`, `404` no transcript (body includes `attempts`) or unknown endpoint, `413` body over 2 MB, `415` not JSON, `429` Gemini rate limit, `500` missing or rejected API key, `502` other Gemini failure.

`autoGenerated` in responses is only meaningful when `source` is `watch-page`; the other sources always report `false`.

## Configuration (`.env`)

Variables already set in your shell take precedence over `.env`.

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) | none | Required for summarize |
| `GEMINI_MODELS` | `gemini-2.5-flash,gemini-3.5-flash-lite` | Tried in order; a model that 404s for your key is skipped. Google no longer offers `gemini-2.5-flash` to new users, so newer keys fall through to the second model; set `GEMINI_MODELS=gemini-3.5-flash-lite` to avoid the wasted request |
| `MAX_SINGLE_PASS_CHARS` | 600000 | Above this, use map-reduce |
| `WINDOW_CHARS` | 150000 | Window size for map-reduce |
| `GEMINI_BASE_URL` | Google's endpoint | Send Gemini requests elsewhere (proxy or test double). The key is sent there, so use trusted hosts only |
| `PORT` | 4318 | Local server port |
| `YTDLP_PATH` | `yt-dlp` | Path to yt-dlp |

## Troubleshooting

| Message | What to do |
|---|---|
| `Error (NO_API_KEY)` | Set `GOOGLE_API_KEY` in `.env` and run from the project folder |
| `Error (MODEL_UNAVAILABLE)` | None of the models in `GEMINI_MODELS` is available to your key; set one that is |
| `No caption source returned a transcript` | Read the per-source report below it, install `yt-dlp`, or pass captions with `--file` |
| `Can't reach the tubebrief server` (extension) | Run `npm start` and keep that terminal open |
| `EADDRINUSE` on `npm start` | Port 4318 is taken, often by another tubebrief server; stop that one or change `PORT` |

## Layout

```
src/transcript/   getTranscript (chain), parse.js (json3/xml/vtt/srt/text), format.js, strategies/
src/summarize/    gemini.js (REST client), prompts.js, summarize.js (full / map-reduce)
src/cli.js        src/server.js        src/config.js
extension/        side panel (lib.js pure logic, page.js injected functions, panel.js UI)
test/             74 tests using fixtures and fakes
```

## What has and hasn't been verified

Verified by the test suite and an offline smoke run: every parser, the strategy chain and its diagnostics, the watch-page strategy against fixture pages, the library and yt-dlp strategies with injected fakes, the Gemini client (fallback, retry, error mapping) against scripted responses, full and map-reduce summarization, timestamp validation, the CLI, and the HTTP server's checks.

**Checked against the live services on 2026-12-27** (Node 24, Linux):

- **YouTube captions.** Four public videos from 19 seconds to 20 minutes, one of them with `--lang es`. All four transcripts came from `library`; `watch-page` found the caption tracks but every download was empty.
- **Gemini.** Two of those videos (19 seconds and 19 minutes) were summarized from the CLI in `full` mode by `gemini-3.5-flash-lite`. `gemini-2.5-flash` answered 404 for the key used and was skipped as designed.
- **HTTP server.** `/health`, `/transcript` and `/summarize` on the 19-second video.

YouTube often changes how captions are served, and `watch-page` reads an undocumented page structure, so run `node src/cli.js transcript VIDEO_ID --verbose` to see which strategy works for you today.

**Not verified, or only partly:**

- **`yt-dlp` and map-reduce, live.** Both are covered only by tests with fakes. No video long enough to trigger map-reduce has been tried.
- **The extension inside Chrome's real side panel.** It was loaded unpacked into a throwaway Chromium profile and driven with Playwright against real YouTube (one short video). The panel page was opened as a normal tab, with `chrome.tabs.query` pointed at the YouTube tab, because a script cannot open the side panel. In that setup the panel found the video, summarized it (server fetched real captions; Gemini was a local stand-in), rendered the result with clickable timestamps, seeked the player when one was clicked, and the browser fallback read the real on-page transcript. Not tried: the real side-panel chrome, other videos, Shorts, ads, long videos, other browsers.
- **The page-reading fallback is tied to YouTube's markup as of 2026-11-25** (`transcript-segment-view-model` rows). The first version used older selectors and failed on the real page; it now handles both layouts. Expect it to need updating when YouTube changes the page. In fallback mode the extension also reads the title and channel from the page (checked on one video) and sends them as `title` and `channel`; the server trims them to one line of at most 200 characters.
- **Other languages.** Only English-language behavior was designed for. `--lang es` fetched Spanish captions for one video; other `--lang` values and non-English `--language` summaries have not been tried live.

## Known limitations

- Videos without captions cannot be summarized (there is no speech-to-text fallback).
- Only one in-browser source exists (reading YouTube's transcript panel); other extensions chain several.
- Summaries are one-shot: no follow-up questions or chat history.
