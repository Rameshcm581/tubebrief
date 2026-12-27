// Functions injected into the YouTube tab with chrome.scripting.executeScript.
// Each one is serialized and run in the page, so it must be fully
// self-contained: no imports and no references to anything outside its body.

/**
 * Reads YouTube's own "Show transcript" panel, opening it if needed and
 * closing it again afterwards. Returns { ok, text, lines } or { ok:false, reason }.
 * Lines look like "1:02 words", which the server accepts as captions.
 *
 * This depends on YouTube's current page structure and may need updating when
 * YouTube changes it.
 */
export async function scrapeTranscriptFromPage() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Current layout: <transcript-segment-view-model> with a timestamp div and a
  // role="text" span. Older layout: <ytd-transcript-segment-renderer>.
  const ROW = "transcript-segment-view-model, ytd-transcript-segment-renderer";
  const readRows = () =>
    [...document.querySelectorAll(ROW)]
      .map((row) => {
        const time = row.querySelector(".ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp")?.textContent?.trim() ?? "";
        const text = row.querySelector('[role="text"], .segment-text')?.textContent?.replace(/\s+/g, " ").trim() ?? "";
        return time && text ? `${time} ${text}` : null;
      })
      .filter(Boolean);

  let rows = readRows();
  let opened = false;

  if (rows.length === 0) {
    const labelOf = (el) => `${el.getAttribute("aria-label") ?? ""} ${el.textContent ?? ""}`;
    const findButton = () => [...document.querySelectorAll("button")].find((b) => /show transcript/i.test(labelOf(b)));

    let button = findButton();
    if (!button) {
      document.querySelector("#description-inline-expander #expand, tp-yt-paper-button#expand")?.click();
      await sleep(400);
      button = findButton();
    }
    if (!button) {
      return { ok: false, reason: "Couldn't find a \"Show transcript\" button on this page. The video may have no transcript." };
    }

    button.click();
    opened = true;
    // The lines load a few seconds after the panel opens.
    for (let i = 0; i < 40 && rows.length === 0; i += 1) {
      await sleep(200);
      rows = readRows();
    }
  }

  if (opened) {
    document
      .querySelector(ROW)
      ?.closest("ytd-engagement-panel-section-list-renderer")
      ?.querySelector('#visibility-button button, button[aria-label="Close"]')
      ?.click();
  }

  if (rows.length === 0) return { ok: false, reason: "The transcript panel opened but no lines appeared." };

  // Captions carry no video details, so read the title and channel from the page.
  const text = (selector) => document.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim() || "";
  const title =
    text("ytd-watch-metadata h1, #title h1, h1.ytd-watch-metadata") ||
    (document.title ?? "").replace(/\s*-\s*YouTube$/, "").trim();
  const channel = text("ytd-watch-metadata #owner ytd-channel-name a, #owner #channel-name a, ytd-video-owner-renderer ytd-channel-name a");

  return { ok: true, text: rows.join("\n"), lines: rows.length, title, channel };
}

/**
 * Seeks the visible player to `start` seconds, but only if the page still shows
 * the expected video and no ad is playing. Returns true if it seeked.
 */
export function seekInPage(expectedId, start) {
  const url = new URL(location.href);
  const id = url.pathname === "/watch" ? url.searchParams.get("v") : url.pathname.split("/")[2];
  if (id !== expectedId) return false;

  const players = Array.from(document.querySelectorAll("video")).filter((video) => {
    const rect = video.getBoundingClientRect();
    return rect.width && rect.height && rect.bottom > 0 && rect.top < innerHeight;
  });
  const player = players.find((video) => !video.paused) ?? players[0];
  if (!player || !player.readyState || player.closest(".ad-showing")) return false;

  player.currentTime = start;
  return true;
}
