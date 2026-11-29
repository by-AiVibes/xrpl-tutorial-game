// The compressed lesson videos in public/lesson-videos/: complete, small, and served with byte ranges.
// Local test server only. No browser, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DCH_DATA_DIR = mkdtempSync(join(tmpdir(), "dch-guides-video-"));
delete process.env.DCH_GUIDE_PICKER;
delete process.env.DCH_GUIDE_VIDEO_BASE;
const { Game } = await import("../src/game.ts");
const { loadConfig } = await import("../src/config.ts");
const { createHandler } = await import("../src/server.ts");
const { parseRange, DEFAULT_VIDEO_BASE, guideConfig } = await import("../src/guides.ts");
const G: any = await import("../public/guides.js" as string);

const DIR = new URL("../public/lesson-videos/", import.meta.url);
const FILES: string[] = Object.values<Record<string, string>>(G.LESSON_VIDEOS).flatMap((v) => Object.values(v));
const SAMPLE = "issue-guide-a-v3.mp4";

async function serve() {
  const g = new Game(loadConfig({ XRPL_NETWORK: "devnet" }), () => {}, { maxWorlds: 100, minIdleMs: 3_600_000, newPerHour: 100, maxAwards: 100 });
  const server = createServer(createHandler(g));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
async function withFlag<T>(on: boolean, fn: (base: string) => Promise<T>): Promise<T> {
  if (on) process.env.DCH_GUIDE_PICKER = "1"; else delete process.env.DCH_GUIDE_PICKER;
  const { server, base } = await serve();
  try { return await fn(base); } finally { server.close(); delete process.env.DCH_GUIDE_PICKER; }
}
const get = (base: string, path: string, range?: string) => fetch(base + path, range ? { headers: { range } } : {});

test("the default video base is /lesson-videos/, the folder the server serves; DCH_GUIDE_VIDEO_BASE overrides it", () => {
  assert.equal(DEFAULT_VIDEO_BASE, "/lesson-videos/");
  assert.equal(guideConfig({ DCH_GUIDE_PICKER: "1" } as NodeJS.ProcessEnv)!.videoBase, "/lesson-videos/");
  assert.equal(guideConfig({ DCH_GUIDE_PICKER: "1", DCH_GUIDE_VIDEO_BASE: "https://cdn.example.test/v" } as NodeJS.ProcessEnv)!.videoBase, "https://cdn.example.test/v/");
});

test("repo: every manifest file is in public/lesson-videos, no other mp4 is, each is a small mp4 (no LFS needed)", () => {
  assert.equal(new Set(FILES).size, 18, "9 levels x 2 guides");
  assert.deepEqual(readdirSync(DIR).filter((f) => f.endsWith(".mp4")).sort(), [...FILES].sort());
  let total = 0;
  for (const f of FILES) {
    const p = new URL(f, DIR);
    const size = statSync(p).size;
    total += size;
    assert.ok(size > 100_000, `${f} is not an empty stub`);
    assert.ok(size < 10 * 1024 * 1024, `${f} must stay far under GitHub's 50 MB warning (is ${size})`);
    assert.equal(readFileSync(p).subarray(4, 8).toString("latin1"), "ftyp", `${f} is an mp4`);
  }
  assert.ok(total < 100 * 1024 * 1024, `all videos together stay under 100 MB (is ${total})`);
  assert.equal(existsSync(new URL("../.gitattributes", import.meta.url)), false, "no LFS rules");
});

test("parseRange: one byte range, open ended, suffix; bad ranges are 416; odd headers are served whole", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), [0, 99]);
  assert.deepEqual(parseRange("bytes=900-", 1000), [900, 999]);
  assert.deepEqual(parseRange("bytes=-100", 1000), [900, 999]);
  assert.deepEqual(parseRange("bytes=500-5000", 1000), [500, 999]);
  assert.deepEqual(parseRange("bytes=-5000", 1000), [0, 999]);
  assert.equal(parseRange("bytes=1000-", 1000), "bad");
  assert.equal(parseRange("bytes=50-10", 1000), "bad");
  assert.equal(parseRange("bytes=-0", 1000), "bad");
  for (const h of [undefined, "", "items=0-5", "bytes=0-1,5-9", "bytes=-", "garbage"]) assert.equal(parseRange(h, 1000), "none", String(h));
});

test("static route, flag on: a Range request gets 206 with the right bytes", async () => {
  const whole = readFileSync(new URL(SAMPLE, DIR));
  await withFlag(true, async (base) => {
    const r = await get(base, `/lesson-videos/${SAMPLE}`, "bytes=0-99");
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-type"), "video/mp4");
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal(r.headers.get("content-range"), `bytes 0-99/${whole.length}`);
    assert.equal(r.headers.get("content-length"), "100");
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(whole.subarray(0, 100)));
    // a seek into the middle, open ended
    const mid = Math.floor(whole.length / 2);
    const r2 = await get(base, `/lesson-videos/${SAMPLE}`, `bytes=${mid}-`);
    assert.equal(r2.status, 206);
    assert.equal(r2.headers.get("content-range"), `bytes ${mid}-${whole.length - 1}/${whole.length}`);
    assert.ok(Buffer.from(await r2.arrayBuffer()).equals(whole.subarray(mid)));
    // the last bytes (an mp4 without faststart keeps its index there)
    const r3 = await get(base, `/lesson-videos/${SAMPLE}`, "bytes=-64");
    assert.equal(r3.status, 206);
    assert.ok(Buffer.from(await r3.arrayBuffer()).equals(whole.subarray(whole.length - 64)));
  });
});

test("static route, flag on: no Range is 200 with the whole file and Accept-Ranges; a range past the end is 416", async () => {
  const whole = readFileSync(new URL(SAMPLE, DIR));
  await withFlag(true, async (base) => {
    const r = await get(base, `/lesson-videos/${SAMPLE}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal(r.headers.get("content-length"), String(whole.length));
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(whole));
    const bad = await get(base, `/lesson-videos/${SAMPLE}`, `bytes=${whole.length}-`);
    assert.equal(bad.status, 416);
    assert.equal(bad.headers.get("content-range"), `bytes */${whole.length}`);
    await bad.arrayBuffer();
  });
});

test("static route, flag on: only mp4 files inside the folder; the wallet-level files are served too", async () => {
  await withFlag(true, async (base) => {
    for (const p of ["/lesson-videos/nope.mp4", "/lesson-videos/", "/lesson-videos/..%2findex.html", "/lesson-videos/x.js", "/lesson-videos/x.txt"]) {
      const r = await get(base, p);
      assert.equal(r.status, 404, p);
      await r.arrayBuffer();
    }
    for (const f of ["level1-guide-a.mp4", "level1-guide-b-v2.mp4"]) {
      const r = await get(base, `/lesson-videos/${f}`, "bytes=0-7");
      assert.equal(r.status, 206, f);
      assert.equal(Buffer.from(await r.arrayBuffer()).subarray(4, 8).toString("latin1"), "ftyp");
    }
  });
});

test("static route, flag off: the videos are not served at all, as before the feature", async () => {
  await withFlag(false, async (base) => {
    for (const range of [undefined, "bytes=0-99"]) {
      const r = await get(base, `/lesson-videos/${SAMPLE}`, range);
      assert.equal(r.status, 404);
      assert.deepEqual(await r.json(), { error: "not_found" });
    }
  });
});
