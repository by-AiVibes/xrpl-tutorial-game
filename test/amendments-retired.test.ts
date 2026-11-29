// Retired amendments: rippled reports long-standing amendments it has built in (Escrow, Checks,
// PayChan, Clawback, …) as enabled:false in the `feature` RPC, while their transactions work
// (a real Clawback on the reset devnet: tx 4030111E…53CF, tesSUCCESS). The live re-check must not
// turn Level 2 into "coming soon" because of that. Fixture: today's real devnet `feature`
// result (read-only capture, see its _source). Fully offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet } from "xrpl";

process.env.DCH_DATA_DIR = mkdtempSync(join(tmpdir(), "dch-retired-"));
const { Game } = await import("../src/game.ts");
const { loadConfig } = await import("../src/config.ts");
const { LEVELS, findLevel } = await import("../src/levels/index.ts");
const A = await import("../src/amendments.ts");
const copy: any = await import("../e2e/amendments.mjs" as string);

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/devnet-feature-20261129.json", import.meta.url), "utf8"));
const FEATURES = FIXTURE.result.features as Record<string, { name: string; enabled: boolean }>;
const byName = Object.fromEntries(Object.values(FEATURES).map((f) => [f.name, f]));

/** A fake devnet client whose `feature` answer is the captured fixture. */
function fakeClient(hash = "9C3F43BB4D4BB5EF52AD8DD6446820D499AF47C410020E4DAD546ABF7C06D772") {
  return {
    isConnected: () => true,
    async request(cmd: any) {
      if (cmd.command === "feature") return structuredClone(FIXTURE);
      if (cmd.command === "ledger") return { result: { ledger: { ledger_index: 2, ledger_hash: hash } } };
      if (cmd.command === "account_info") return { result: { account_data: { Balance: "1" } } };
      return { result: {} };
    },
  };
}

function fakeGame() {
  const g = new Game(loadConfig({}), () => {}, { maxWorlds: 100, minIdleMs: 3_600_000, newPerHour: 100, maxAwards: 100 });
  const any = g as any;
  const client = fakeClient();
  any.ledger = async () => client;
  any.fundAccounts = async () => Object.fromEntries(["issuer", "holder", "lender", "borrower", "auditor", "holderBot"].map((k) => {
    const w = Wallet.generate();
    return [k, { address: w.address, seed: w.seed as string }];
  }));
  return { g, any, client };
}

test("fixture shows the pattern: Clawback, Escrow, Checks, PayChan report false; AMMClawback true", () => {
  assert.ok(Object.keys(FEATURES).length > 100, "a full feature list");
  for (const n of ["Clawback", "Escrow", "Checks", "PayChan"]) assert.equal(byName[n]?.enabled, false, `${n} reports false (retired, built in)`);
  assert.equal(byName.AMMClawback?.enabled, true);
  const falseCount = Object.values(FEATURES).filter((f) => !f.enabled).length;
  assert.ok(falseCount >= 50, `about 60 long-standing amendments report false (${falseCount})`);
});

test("Clawback counts as live when Clawback or AMMClawback is enabled (both copies agree)", () => {
  assert.deepEqual(A.FEATURE_AMENDMENTS.Clawback, [["Clawback", "AMMClawback"]]);
  const report = { checkedAt: "x", network: "devnet", amendments: A.parseFeatures(FEATURES as any) };
  assert.equal(A.featureEnabled(report, "Clawback"), true);
  assert.equal(copy.featureEnabled(report, "Clawback"), true, "e2e copy agrees");
  const none = { checkedAt: "x", network: "devnet", amendments: {} };
  assert.equal(A.featureEnabled(none, "Clawback"), false, "still gated when neither is enabled");
  const only = (n: string) => ({ checkedAt: "x", network: "devnet", amendments: { [n]: { name: n, enabled: true, known: true } } });
  assert.equal(A.featureEnabled(only("Clawback"), "Clawback"), true, "a network where Clawback still votes");
  assert.equal(A.featureEnabled(only("AMMClawback"), "Clawback"), true);
});

test("on today's devnet feature result no level is gated off by a retired amendment", async () => {
  const { any, client } = fakeGame();
  const report = await A.checkAmendments(client as any, "devnet");
  for (const [feature, reqs] of Object.entries(A.FEATURE_AMENDMENTS)) {
    assert.equal(A.featureEnabled(report, feature), true, `${feature} (${JSON.stringify(reqs)}) is live on devnet`);
  }
  any.shared.amendments = report;
  for (const l of LEVELS) assert.equal(any.levelAvailable(l.id), true, `Level ${l.n} (${l.id}) playable`);
  // Every amendment the game names that reports false is covered by an "any of" alternative.
  const offNamed = Object.values(A.FEATURE_AMENDMENTS).flat(2).filter((n) => report.amendments[n]?.enabled !== true);
  for (const n of offNamed) {
    const covered = Object.values(A.FEATURE_AMENDMENTS).flat(1).some((r) => Array.isArray(r) && r.includes(n) && r.some((m) => report.amendments[m]?.enabled === true));
    assert.ok(covered, `${n} reports false and no alternative covers it`);
  }
});

test("after the auto re-check (stale cache + new fingerprint) Level 2 stays playable and counts toward graduation", async () => {
  const { g, any } = fakeGame();
  // The pre-reset cache: no fingerprint, so the first check re-runs `feature` against the fixture.
  any.shared.amendments = { network: "devnet", checkedAt: "2026-11-24T12:00:00.000Z", amendments: {} };
  const owner = Wallet.generate().address;
  await g.startWorld(owner);
  assert.notEqual(any.shared.amendments.checkedAt, "2026-11-24T12:00:00.000Z", "re-checked");
  assert.equal(any.shared.amendments.amendments.Clawback.enabled, false, "the raw flag is still recorded as reported");
  assert.equal(any.shared.amendments.amendments.AMMClawback.enabled, true);
  const freeze = (g.view(owner) as any).levels.find((l: any) => l.id === "freeze");
  assert.equal(freeze.available, true);
  assert.equal(freeze.playable, true);
  assert.ok(any.requiredLevels().some((l: any) => l.id === "freeze"), "Level 2 is required to graduate");
  assert.ok(any.unfinished(any.st(owner), owner).includes("Level 2"), "and counts: unfinished until played");
  const lv: any = findLevel("freeze");
  const saved = lv.runGoal;
  lv.runGoal = async () => ({ ok: true, message: "ok", results: [] });
  try {
    const r: any = await g.play("freeze", "goal", null, owner);
    assert.notEqual(r.comingSoon, true, "not coming soon");
    assert.equal(r.added, 10);
  } finally { lv.runGoal = saved; }
});
