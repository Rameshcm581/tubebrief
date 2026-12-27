import { SERVER, describeResult, friendlyError, tokenizeAnswer, videoIdFromUrl } from "./lib.js";
import { scrapeTranscriptFromPage, seekInPage } from "./page.js";

const title = document.querySelector("#title");
const thumbnail = document.querySelector("#thumbnail");
const button = document.querySelector("#summarize");
const status = document.querySelector("#status");
const result = document.querySelector("#result");

const videos = new Map(); // videoId -> { pending, status, error, summary }
let activeVideo = null;
let refreshVersion = 0;

// ---------- talking to the page ----------

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function seek(videoId, seconds) {
  const tab = await activeTab();
  if (videoIdFromUrl(tab?.url) !== videoId) return;
  try {
    const [outcome] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: seekInPage,
      args: [videoId, seconds],
    });
    if (!outcome?.result) throw new Error("not ready");
  } catch {
    if (activeVideo === videoId) setStatus("The video player isn't ready. Try the timestamp again.");
  }
}

async function readTranscriptFromPage(videoId) {
  const tab = await activeTab();
  if (videoIdFromUrl(tab?.url) !== videoId) return { ok: false, reason: "Switch back to the video's tab and try again." };
  try {
    const [outcome] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scrapeTranscriptFromPage });
    return outcome?.result ?? { ok: false, reason: "The page returned nothing." };
  } catch (error) {
    return { ok: false, reason: `Couldn't read the page: ${error.message}` };
  }
}

// ---------- talking to the local server ----------

async function post(videoId, page) {
  // `page` is what we read from the YouTube tab when the server could not fetch captions.
  const payload = page
    ? { video: videoId, captions: page.text, ...(page.title && { title: page.title }), ...(page.channel && { channel: page.channel }) }
    : { video: videoId };
  const response = await fetch(`${SERVER}/summarize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}

async function summarize(videoId) {
  const state = videos.get(videoId);
  if (!state || state.pending) return;
  Object.assign(state, { pending: true, error: null, status: "Fetching the transcript and summarizing" });
  render();

  try {
    let reply = await post(videoId);

    if (!reply.ok && reply.body?.code === "NO_TRANSCRIPT") {
      // The server could not get captions. This browser may be able to: read the
      // transcript YouTube shows on the page and send that instead.
      state.status = "The server couldn't fetch captions. Reading the transcript from this page";
      render();
      const scraped = await readTranscriptFromPage(videoId);
      if (!scraped.ok) throw new Error(`${friendlyError(reply.status, reply.body)}\n${scraped.reason}`);
      reply = await post(videoId, scraped);
    }

    if (!reply.ok) throw new Error(friendlyError(reply.status, reply.body));
    state.summary = reply.body;
    state.status = "";
  } catch (error) {
    state.error = error instanceof TypeError
      ? "Can't reach the tubebrief server. Start it with npm start, then try again."
      : error.message;
    state.status = "";
  } finally {
    state.pending = false;
    if (activeVideo === videoId) render();
  }
}

// ---------- rendering (textContent only; model output never becomes HTML) ----------

function appendParts(container, parts, videoId) {
  for (const part of parts) {
    if (part.type === "text") {
      container.append(part.value);
    } else if (part.type === "bold") {
      const strong = document.createElement("strong");
      appendParts(strong, part.parts, videoId);
      container.append(strong);
    } else {
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "ts";
      jump.textContent = part.label;
      jump.setAttribute("aria-label", `Jump to ${part.label}`);
      jump.addEventListener("click", () => seek(videoId, part.seconds));
      container.append(jump);
    }
  }
}

function renderSummary(summary, videoId) {
  const root = document.createElement("div");
  root.className = "answer";
  for (const block of tokenizeAnswer(summary.summary)) {
    if (block.type === "heading") {
      const h = document.createElement("h2");
      appendParts(h, block.parts, videoId);
      root.append(h);
    } else if (block.type === "ul" || block.type === "ol") {
      const list = document.createElement(block.type);
      if (block.start) list.start = block.start;
      for (const item of block.items) {
        const li = document.createElement("li");
        appendParts(li, item, videoId);
        list.append(li);
      }
      root.append(list);
    } else {
      const p = document.createElement("p");
      appendParts(p, block.parts, videoId);
      root.append(p);
    }
  }

  const meta = document.createElement("p");
  meta.className = "meta";
  const notes = [describeResult(summary)];
  if (summary.removedTimestamps) notes.push(`${summary.removedTimestamps} timestamp(s) outside the video were removed.`);
  if (summary.truncated) notes.push("The summary hit the model's output limit and may be cut short.");
  meta.textContent = notes.join(" ");
  root.append(meta);
  return root;
}

function setStatus(text, { loading = false, error = false } = {}) {
  status.textContent = text;
  status.classList.toggle("loading", loading);
  status.classList.toggle("error", error);
}

function render() {
  const state = videos.get(activeVideo);
  result.replaceChildren();
  // The server caches summaries per video, so a second click would only repeat this one.
  button.disabled = !state || state.pending || Boolean(state.summary);
  button.textContent = state?.summary ? "Summarized" : "Summarize this video";

  if (!state) return setStatus("Choose a YouTube video to summarize.");
  if (state.pending) setStatus(state.status, { loading: true });
  else if (state.error) setStatus(state.error, { error: true });
  else setStatus("");

  if (state.summary) result.append(renderSummary(state.summary, activeVideo));
}

// ---------- following the active tab ----------

async function refresh() {
  const version = ++refreshVersion;
  const tab = await activeTab();
  if (version !== refreshVersion) return;
  const id = videoIdFromUrl(tab?.url);
  title.textContent = id ? (tab.title?.replace(/\s*- YouTube$/, "") || "YouTube video") : "Open a YouTube video";
  if (id === activeVideo) return;
  activeVideo = id;
  thumbnail.hidden = !id;
  if (id) thumbnail.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  else thumbnail.removeAttribute("src");
  if (id && !videos.has(id)) videos.set(id, { pending: false, status: "", error: null, summary: null });
  render();
}

thumbnail.addEventListener("error", () => { thumbnail.hidden = true; });
button.addEventListener("click", () => activeVideo && summarize(activeVideo));
chrome.tabs.onActivated.addListener(refresh);
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url || change.title || change.status === "complete") refresh();
});
await refresh();
