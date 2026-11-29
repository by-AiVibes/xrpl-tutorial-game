// Captions for the lesson videos, offline: every manifest video has a valid WebVTT file next to it,
// the .vtt is served only with the flag on, and the caption preference helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DCH_DATA_DIR = mkdtempSync(join(tmpdir(), "dch-guides-captions-"));
delete process.env.DCH_GUIDE_PICKER;
delete process.env.DCH_GUIDE_VIDEO_BASE;
const { Game } = await import("../src/game.ts");
const { loadConfig } = await import("../src/config.ts");
const { createHandler } = await import("../src/server.ts");
const G: any = await import("../public/guides.js" as string);

const DIR = new URL("../public/lesson-videos/", import.meta.url);
const VIDEOS: string[] = Object.values<Record<string, string>>(G.LESSON_VIDEOS).flatMap((v) => Object.values(v));
const vttOf = (mp4: string) => mp4.replace(/\.mp4$/, ".vtt");

/** Duration in seconds from the mp4's movie header (the moov box is first: the files are faststart). */
function mp4Seconds(buf: Buffer): number {
  const at = buf.indexOf("mvhd", 0, "latin1");
  assert.ok(at > 0 && at < 4096, "movie header near the start of the file");
  const v = buf[at + 4];
  const scale = buf.readUInt32BE(at + 4 + (v === 1 ? 20 : 12));
  const dur = v === 1 ? Number(buf.readBigUInt64BE(at + 4 + 24)) : buf.readUInt32BE(at + 4 + 16);
  return dur / scale;
}
const TIME = /^(?:(\d{2}):)?(\d{2}):(\d{2})\.(\d{3})$/;
function seconds(t: string): number {
  const m = TIME.exec(t);
  assert.ok(m, `bad timestamp ${t}`);
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}
export function parseVtt(text: string) {
  assert.ok(text.startsWith("WEBVTT"), "WEBVTT header");
  assert.ok(!text.includes("\r"), "LF line endings");
  const blocks = text.split(/\n\n+/).slice(1).map((b) => b.trim()).filter(Boolean);
  return blocks.map((b) => {
    const lines = b.split("\n");
    const ti = lines.findIndex((l) => l.includes("-->"));
    assert.ok(ti >= 0 && ti <= 1, `cue timing line in: ${b}`);
    const m = /^(\S+) --> (\S+)$/.exec(lines[ti]);
    assert.ok(m, `cue timing format: ${lines[ti]}`);
    return { start: seconds(m[1]), end: seconds(m[2]), lines: lines.slice(ti + 1) };
  });
}

test("captions: every manifest video has a matching .vtt, and nothing else is in the folder", () => {
  assert.equal(VIDEOS.length, 18);
  assert.deepEqual(readdirSync(DIR).sort(), [...VIDEOS, ...VIDEOS.map(vttOf)].sort());
});

for (const mp4 of VIDEOS) {
  test(`captions: ${vttOf(mp4)} is valid WebVTT: ordered cues of 1-7 s, at most 2 lines of 42 characters, inside the video`, () => {
    const cues = parseVtt(readFileSync(new URL(vttOf(mp4), DIR), "utf8"));
    const length = mp4Seconds(readFileSync(new URL(mp4, DIR)));
    assert.ok(cues.length >= 8, `${cues.length} cues`);
    let prevEnd = 0;
    for (const [i, c] of cues.entries()) {
      const where = `${vttOf(mp4)} cue ${i + 1}`;
      assert.ok(c.end > c.start, `${where}: ends after it starts`);
      assert.ok(c.start >= prevEnd - 0.0005, `${where}: starts at or after the previous cue ends (${c.start} < ${prevEnd})`);
      const d = c.end - c.start;
      assert.ok(d >= 1 - 0.0005 && d <= 7 + 0.0005, `${where}: ${d.toFixed(2)} s is outside 1-7 s`);
      assert.ok(c.lines.length >= 1 && c.lines.length <= 2, `${where}: ${c.lines.length} lines`);
      for (const l of c.lines) {
        assert.ok(l.trim().length > 0 && l.length <= 42, `${where}: line is ${l.length} characters: ${l}`);
        assert.doesNotMatch(l, /-->|<|>/, `${where}: no markup in the text`);
        assert.doesNotMatch(l, /evrPanel|EverCloud|evernode\.app/i);
      }
      prevEnd = c.end;
    }
    assert.ok(cues[0].start < 8, "the first cue is near the start");
    assert.ok(prevEnd <= length + 0.25, `last cue ends at ${prevEnd}, video is ${length.toFixed(2)} s`);
    assert.ok(prevEnd >= length - 8, `captions run to near the end (${prevEnd} of ${length.toFixed(2)} s)`);
  });
}

test("captions: URL is the video's URL with .vtt, on by default, and the choice is kept", () => {
  assert.equal(G.captionUrl("/lesson-videos/issue-guide-a-v3.mp4"), "/lesson-videos/issue-guide-a-v3.vtt");
  assert.equal(G.captionUrl("https://cdn.example.test/l/x.mp4"), "https://cdn.example.test/l/x.vtt");
  assert.equal(G.captionUrl(null), null);
  const m = new Map<string, string>();
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  assert.equal(G.loadCaptions(s), true, "on until the player turns them off");
  G.saveCaptions(s, false);
  assert.equal(G.loadCaptions(s), false);
  assert.equal(m.get("dch-guide-cc-v1"), "off");
  G.saveCaptions(s, true);
  assert.equal(G.loadCaptions(s), true);
  m.set("dch-guide-cc-v1", "junk");
  assert.equal(G.loadCaptions(s), true, "anything but off means on");
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  G.saveCaptions(broken, false);
  assert.equal(G.loadCaptions(broken), false, "a broken storage still holds the choice for this visit");
  G.saveCaptions(broken, true);
});

async function withFlag<T>(on: boolean, fn: (base: string) => Promise<T>): Promise<T> {
  if (on) process.env.DCH_GUIDE_PICKER = "1"; else delete process.env.DCH_GUIDE_PICKER;
  const g = new Game(loadConfig({ XRPL_NETWORK: "devnet" }), () => {}, { maxWorlds: 100, minIdleMs: 3_600_000, newPerHour: 100, maxAwards: 100 });
  const server = createServer(createHandler(g));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); delete process.env.DCH_GUIDE_PICKER; }
}

test("static route, flag on: every .vtt is served as text/vtt; charset=utf-8, whole or by range", async () => {
  await withFlag(true, async (base) => {
    for (const mp4 of VIDEOS) {
      const file = readFileSync(new URL(vttOf(mp4), DIR));
      const r = await fetch(`${base}/lesson-videos/${vttOf(mp4)}`);
      assert.equal(r.status, 200, vttOf(mp4));
      assert.equal(r.headers.get("content-type"), "text/vtt; charset=utf-8");
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(file));
    }
    const r = await fetch(`${base}/lesson-videos/${vttOf(VIDEOS[1])}`, { headers: { range: "bytes=0-5" } });
    assert.equal(r.status, 206);
    assert.equal(await r.text(), "WEBVTT");
    assert.equal(r.headers.get("content-type"), "text/vtt; charset=utf-8");
  });
});

test("static route: only .mp4 and .vtt come out of /lesson-videos/; with the flag off nothing does", async () => {
  await withFlag(true, async (base) => {
    for (const p of ["x.srt", "x.json", "x.webm", "x.txt", "x.js", "x.html", "x.vtt", "issue-guide-a-v3.vtt.bak", "issue-guide-a-v3"]) {
      const r = await fetch(`${base}/lesson-videos/${p}`);
      assert.equal(r.status, 404, p);
      await r.arrayBuffer();
    }
  });
  await withFlag(false, async (base) => {
    for (const mp4 of VIDEOS) {
      const r = await fetch(`${base}/lesson-videos/${vttOf(mp4)}`);
      assert.equal(r.status, 404, vttOf(mp4));
      assert.deepEqual(await r.json(), { error: "not_found" });
    }
  });
});
