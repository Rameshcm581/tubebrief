import assert from "node:assert/strict";
import test from "node:test";
import { decodeEntities, parseCaptions, parseJson3, parseTimestampedText, parseVtt, parseXml } from "../src/transcript/parse.js";

test("decodeEntities handles named, decimal and hex entities", () => {
  assert.equal(decodeEntities("Tom &amp; Jerry &lt;3 &#39;hi&#39; &#x41;"), "Tom & Jerry <3 'hi' A");
  assert.equal(decodeEntities("&bogus; &#99999999999;"), "&bogus; &#99999999999;");
});

test("parseJson3 joins segments, skips empty events, converts ms to seconds", () => {
  const raw = JSON.stringify({
    events: [
      { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "Hello" }, { utf8: " world" }] },
      { tStartMs: 2000, segs: [{ utf8: "\n" }] },
      { tStartMs: 2500, dDurationMs: 1500 },
      { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: "bye" }] },
    ],
  });
  assert.deepEqual(parseJson3(raw), [
    { start: 0, end: 2, text: "Hello world" },
    { start: 4, end: 5, text: "bye" },
  ]);
  assert.deepEqual(parseJson3("not json"), []);
});

test("parseXml reads classic <text> captions and decodes double-encoded entities", () => {
  const raw = `<?xml version="1.0"?><transcript>
    <text start="1.5" dur="2.25">Tom &amp;amp; Jerry</text>
    <text start="4" dur="1">it&amp;#39;s fine</text></transcript>`;
  assert.deepEqual(parseXml(raw), [
    { start: 1.5, end: 3.75, text: "Tom & Jerry" },
    { start: 4, end: 5, text: "it's fine" },
  ]);
});

test("parseXml reads srv3 <p t d> captions and strips inline <s> tags", () => {
  const raw = `<timedtext format="3"><body>
    <p t="1500" d="2000"><s>Hello</s><s t="200"> there</s></p>
    <p t="4000" d="1000">Bye</p></body></timedtext>`;
  assert.deepEqual(parseXml(raw), [
    { start: 1.5, end: 3.5, text: "Hello there" },
    { start: 4, end: 5, text: "Bye" },
  ]);
});

test("parseVtt removes rolling-caption repeats but keeps legitimate repeated cues", () => {
  const rolling = `WEBVTT

00:00:01.000 --> 00:00:03.000
hello there
how are you

00:00:03.000 --> 00:00:03.010
how are you

00:00:03.010 --> 00:00:05.000
how are you
I am fine`;
  assert.deepEqual(parseVtt(rolling).map((c) => c.text), ["hello there how are you", "I am fine"]);

  const repeated = `WEBVTT

00:00:01.000 --> 00:00:02.000
No.

00:00:02.000 --> 00:00:03.000
No.`;
  assert.equal(parseVtt(repeated).length, 2);
});

test("parseVtt reads SRT cue numbers, comma milliseconds and hour timestamps", () => {
  const srt = `1
00:00:01,000 --> 00:00:02,500
First <i>line</i>

2
01:02:03,000 --> 01:02:04,000
Second`;
  assert.deepEqual(parseVtt(srt), [
    { start: 1, end: 2.5, text: "First line" },
    { start: 3723, end: 3724, text: "Second" },
  ]);
});

test("parseTimestampedText reads inline and panel-copy styles", () => {
  assert.deepEqual(parseTimestampedText("0:05 Hello there\n[0:09] General\n1:02:03 - Later"), [
    { start: 5, end: 9, text: "Hello there" },
    { start: 9, end: 3723, text: "General" },
    { start: 3723, end: 3726, text: "Later" },
  ]);
  const panel = parseTimestampedText("0:12\nFirst thing\n\n0:20\nSecond thing");
  assert.deepEqual(panel.map((c) => [c.start, c.text]), [[12, "First thing"], [20, "Second thing"]]);
});

test("parseCaptions detects the format and sorts by start", () => {
  assert.equal(parseCaptions(JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "a" }] }] }))[0].text, "a");
  assert.equal(parseCaptions("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nvtt")[0].text, "vtt");
  assert.equal(parseCaptions("1\n00:00:01,000 --> 00:00:02,000\nsrt")[0].text, "srt");
  assert.equal(parseCaptions('<transcript><text start="1" dur="1">xml</text></transcript>')[0].text, "xml");
  assert.equal(parseCaptions("0:03 plain")[0].text, "plain");
  assert.deepEqual(parseCaptions("﻿   "), []);
  assert.deepEqual(parseCaptions(null), []);
  assert.deepEqual(parseCaptions("just words, no timestamps"), []);

  const out = parseCaptions("0:09 later\n0:03 earlier");
  assert.deepEqual(out.map((c) => c.text), ["earlier", "later"]);
});
