const ID = /^[A-Za-z0-9_-]{11}$/;

const HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
]);

/**
 * Accepts a bare 11-character video ID or any common YouTube URL shape
 * (watch, youtu.be, embed, shorts, live) and returns the video ID, or null.
 */
export function extractVideoId(input) {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (!value) return null;
  if (ID.test(value)) return value;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const host = url.hostname.toLowerCase();
  if (!HOSTS.has(host)) return null;

  const parts = url.pathname.split("/").filter(Boolean);
  let id = null;
  if (host === "youtu.be") id = parts[0];
  else if (url.pathname === "/watch") id = url.searchParams.get("v");
  else if (["embed", "shorts", "live", "v"].includes(parts[0])) id = parts[1];

  return id && ID.test(id) ? id : null;
}
