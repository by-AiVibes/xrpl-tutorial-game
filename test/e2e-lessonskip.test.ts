// The staging e2e has to get past the lesson-video card (DCH_GUIDE_PICKER on): it taps Skip, then Continue,
// and it does not score the aborted lesson-video request as a game failure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const E: any = await import("../e2e/lib.mjs" as string);
const fail = (route: string, error = "net::ERR_ABORTED", status = 0) => ({ route, method: "GET", status, error });

test("an aborted lesson video or guide picture request is not an e2e failure", () => {
  assert.equal(E.lessonMediaAbort(fail("/lesson-videos/issue-guide-a-v3.mp4")), true);
  assert.equal(E.lessonMediaAbort(fail("/lesson-videos/issue-guide-a-v3.vtt")), true);
  assert.equal(E.lessonMediaAbort(fail("/guides/a.jpg")), true);
  assert.equal(E.lessonMediaAbort(fail("https://game.example/lesson-videos/x.mp4")), true, "absolute URL");
});

test("every other failure still counts, including other errors on those paths", () => {
  assert.equal(E.lessonMediaAbort(fail("/lesson-videos/x.mp4", "net::ERR_CONNECTION_RESET")), false);
  assert.equal(E.lessonMediaAbort(fail("/lesson-videos/x.mp4", "request failed")), false);
  assert.equal(E.lessonMediaAbort(fail("/lesson-videos/x.mp4", "net::ERR_ABORTED", 404)), false, "an HTTP error");
  assert.equal(E.lessonMediaAbort(fail("/api/state")), false);
  assert.equal(E.lessonMediaAbort(fail("/api/jobs/job-a/stream")), false, "the job stream has its own filter");
  assert.equal(E.lessonMediaAbort(fail("/x/lesson-videos/y.mp4")), false, "only paths that start there");
  assert.equal(E.lessonMediaAbort(fail("/lesson-videos-evil/y.mp4")), false);
  assert.equal(E.lessonMediaAbort(null), false);
  assert.equal(E.lessonMediaAbort({}), false);
});

test("the e2e scorer taps lesson-skip before the Continue steps and filters the media abort", () => {
  const play = readFileSync(new URL("../e2e/play.mjs", import.meta.url), "utf8");
  assert.match(play, /lessonMediaAbort\(a\)/);
  assert.match(play, /finishedStreamAbort\(a, jobsDone\)/, "the stream filter from #22 is still there");
  const skip = play.indexOf('[data-pt="lesson-skip"]');
  assert.ok(skip > 0, "play.mjs looks for the Skip button");
  assert.ok(skip < play.indexOf('s.cont === "run" || s.cont === "level"'), "skip comes before the Continue step");
  assert.match(play, /click\("lesson-skip"\)/);
});
