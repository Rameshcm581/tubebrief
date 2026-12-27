import assert from "node:assert/strict";
import test from "node:test";
import { extractVideoId } from "../src/youtube/videoId.js";
import {
  formatBlocks,
  formatTimestamp,
  linkTimestamps,
  toBlocks,
  validateTimestamps,
  windowBlocks,
} from "../src/transcript/format.js";

test("formatTimestamp", () => {
  assert.equal(formatTimestamp(0), "00:00");
  assert.equal(formatTimestamp(65.9), "01:05");
  assert.equal(formatTimestamp(3725), "1:02:05");
  assert.equal(formatTimestamp(-4), "00:00");
});

const cues = [
  { start: 0, end: 2, text: "aaaa" },
  { start: 2, end: 4, text: "bbbb" },
  { start: 4, end: 6, text: "cccc" },
  { start: 6, end: 8, text: "dddd" },
];

test("toBlocks merges cues until a block is long enough", () => {
  const blocks = toBlocks(cues, 9);
  assert.deepEqual(blocks, [
    { start: 0, end: 4, text: "aaaa bbbb" },
    { start: 4, end: 8, text: "cccc dddd" },
  ]);
  assert.equal(formatBlocks(blocks), "[00:00] aaaa bbbb\n[00:04] cccc dddd");
});

test("windowBlocks splits by size and never drops an oversized block", () => {
  const blocks = toBlocks(cues, 1); // one block per cue
  const windows = windowBlocks(blocks, 25);
  assert.ok(windows.length > 1);
  assert.equal(windows.map((w) => w.text).join("\n"), formatBlocks(blocks));
  assert.equal(windows[0].start, 0);
  assert.equal(windows.at(-1).end, 8);

  const huge = windowBlocks([{ start: 0, end: 1, text: "x".repeat(500) }], 50);
  assert.equal(huge.length, 1);
});

test("validateTimestamps strips timestamps beyond the video and lists the valid ones", () => {
  const out = validateTimestamps("A [00:10] B [05:00] C [1:00:00] D [00:10]", 120);
  assert.equal(out.text, "A [00:10] B C D [00:10]");
  assert.equal(out.removed, 2);
  assert.deepEqual(out.timestamps, [{ label: "00:10", seconds: 10 }]);
});

test("validateTimestamps allows a few seconds of slack at the end", () => {
  assert.equal(validateTimestamps("end [02:03]", 120).removed, 0);
  assert.equal(validateTimestamps("end [02:30]", 120).removed, 1);
});

test("linkTimestamps builds youtu.be links with second offsets", () => {
  assert.equal(
    linkTimestamps("see [01:05] and [1:02:03]", "abc123XYZ89"),
    "see [01:05](https://youtu.be/abc123XYZ89?t=65) and [1:02:03](https://youtu.be/abc123XYZ89?t=3723)",
  );
});

test("extractVideoId accepts IDs and common URL shapes, rejects the rest", () => {
  const id = "abc123XYZ89";
  for (const input of [
    id,
    `https://www.youtube.com/watch?v=${id}&t=3`,
    `https://youtu.be/${id}?t=120`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
  ]) {
    assert.equal(extractVideoId(input), id, input);
  }
  for (const input of ["", "nope", "https://example.com/watch?v=" + id, "https://www.youtube.com/watch?v=short", "javascript:alert(1)", null, 42]) {
    assert.equal(extractVideoId(input), null, String(input));
  }
});
