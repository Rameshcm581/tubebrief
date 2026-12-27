import { parseCaptions } from "../parse.js";

const MARKERS = ["var ytInitialPlayerResponse =", "ytInitialPlayerResponse =", "ytInitialPlayerResponse="];

/** Pulls the JSON object that follows `marker`, scanning braces so strings can contain `}`. */
export function extractJsonObject(text, marker) {
  const at = text.indexOf(marker);
  if (at === -1) return null;
  const start = text.indexOf("{", at + marker.length);
  if (start === -1 || text.slice(at + marker.length, start).trim() !== "") return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function playerResponseFromHtml(html) {
  for (const marker of MARKERS) {
    const player = extractJsonObject(html, marker);
    if (player) return player;
  }
  return null;
}

export function captionTracksOf(player) {
  const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  return Array.isArray(tracks) ? tracks : [];
}

/**
 * Prefers an exact-language human track, then an exact-language auto-generated
 * one, then the same base language, then anything at all.
 */
export function pickTrack(tracks, lang) {
  const want = lang.toLowerCase();
  const base = want.split("-")[0];
  const rank = (track) => {
    const code = (track.languageCode ?? "").toLowerCase();
    const auto = track.kind === "asr";
    if (code === want) return auto ? 1 : 0;
    if (code.split("-")[0] === base) return auto ? 3 : 2;
    return auto ? 5 : 4;
  };
  const sorted = [...tracks].filter((t) => t?.baseUrl).sort((a, b) => rank(a) - rank(b));
  const track = sorted[0];
  return track ? { track, matchesLanguage: rank(track) < 4 } : null;
}

/** Caption URLs come from parsed page data, so only follow https youtube.com hosts. */
export function isTrustedCaptionUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com"));
  } catch {
    return false;
  }
}

async function downloadTrack(baseUrl, ctx) {
  if (!isTrustedCaptionUrl(baseUrl)) {
    ctx.note("caption URL is not an https youtube.com address, refusing to fetch it");
    return [];
  }
  // json3 first (most precise), then whatever format the URL defaults to.
  const json3 = new URL(baseUrl);
  json3.searchParams.set("fmt", "json3");
  for (const [label, url] of [["json3", json3.toString()], ["default", baseUrl]]) {
    const response = await ctx.fetch(url, { headers: { "Accept-Language": "en-US,en;q=0.9" } });
    if (!response.ok) {
      ctx.note(`track download (${label}) returned HTTP ${response.status}`);
      continue;
    }
    const body = await response.text();
    if (!body.trim()) {
      ctx.note(`track download (${label}) returned an empty body (YouTube often does this without a browser session token)`);
      continue;
    }
    const cues = parseCaptions(body);
    if (cues.length) return cues;
    ctx.note(`track download (${label}) had no readable cues`);
  }
  return [];
}

/**
 * Strategy 1: the public watch page. Reads the caption track list embedded in
 * the page's player response, then downloads the best track.
 */
export const watchPage = {
  name: "watch-page",
  async run(ctx) {
    const response = await ctx.fetch(`https://www.youtube.com/watch?v=${ctx.videoId}&hl=en`, {
      headers: { "Accept-Language": "en-US,en;q=0.9" },
    });
    if (!response.ok) {
      ctx.note(`watch page returned HTTP ${response.status}`);
      return null;
    }
    const html = await response.text();
    const player = playerResponseFromHtml(html);
    if (!player) {
      ctx.note("no player response in the page (consent or bot-check page?)");
      return null;
    }

    const details = player.videoDetails;
    if (details) {
      ctx.meta.title ??= details.title ?? null;
      ctx.meta.author ??= details.author ?? null;
      ctx.meta.durationSec ??= Number(details.lengthSeconds) || null;
    }

    const status = player.playabilityStatus?.status;
    if (status && status !== "OK") {
      ctx.note(`video is not playable here (${status}${player.playabilityStatus.reason ? `: ${player.playabilityStatus.reason}` : ""})`);
    }

    const tracks = captionTracksOf(player);
    if (tracks.length === 0) {
      ctx.note("page lists no caption tracks");
      return null;
    }
    const picked = pickTrack(tracks, ctx.lang);
    if (!picked) {
      ctx.note(`${tracks.length} caption tracks but none had a download URL`);
      return null;
    }
    if (!picked.matchesLanguage) {
      ctx.note(`no ${ctx.lang} track; using ${picked.track.languageCode}`);
    }

    const cues = await downloadTrack(picked.track.baseUrl, ctx);
    if (cues.length === 0) return null;
    return {
      cues,
      language: picked.track.languageCode ?? "unknown",
      autoGenerated: picked.track.kind === "asr",
    };
  },
};
