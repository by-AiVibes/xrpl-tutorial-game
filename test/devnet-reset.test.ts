// Devnet-reset auto-rebuild: a world made before a test-network reset holds accounts that are
// gone (actNotFound). The game notices (ledger-2 fingerprint, actNotFound backstop), re-funds the
// missing accounts, clears memos, keeps scores and quizzes, and says so in plain words.
// Fully offline: the ledger client and the faucet are fakes; nothing here opens a socket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet } from "xrpl";

process.env.DCH_DATA_DIR = mkdtempSync(join(tmpdir(), "dch-devnet-reset-"));
const { Game } = await import("../src/game.ts");
const { loadConfig } = await import("../src/config.ts");
const { findLevel } = await import("../src/levels/index.ts");
const { load } = await import("../src/store.ts");
const D = await import("../src/devnet.ts");

const H1 = "9C3F43BB4D4BB5EF52AD8DD6446820D499AF47C410020E4DAD546ABF7C06D772"; // devnet ledger 2 after the Nov 25 2026 reset
const H0 = "A".repeat(64); // ledger 2 of the network's previous life
const notFound = () => Object.assign(new Error("Account not found."), { data: { error: "actNotFound", error_code: 19 } });

/** A fake test network: ledger 2's hash, the set of accounts that exist, request counters. */
function fakeNet(hash: string | null = H1) {
  const net = {
    hash, live: new Set<string>(), calls: [] as string[], autofilled: [] as string[],
    features: { SingleAssetVault: true, MPTokensV1: true, LendingProtocol: true, Credentials: true },
    client: null as any,
  };
  net.client = {
    isConnected: () => true,
    async request(cmd: any) {
      net.calls.push(cmd.command);
      if (cmd.command === "ledger") {
        if (!net.hash) throw Object.assign(new Error("ledgerNotFound"), { data: { error: "lgrNotFound" } });
        return { result: { ledger: { ledger_index: cmd.ledger_index, ledger_hash: net.hash } } };
      }
      if (cmd.command === "account_info") {
        if (!net.live.has(cmd.account)) throw notFound();
        return { result: { account_data: { Account: cmd.account, Balance: "100000000" } } };
      }
      if (cmd.command === "account_objects") {
        if (!net.live.has(cmd.account)) throw notFound();
        return { result: { account_objects: [] } };
      }
      if (cmd.command === "feature") {
        return { result: { features: Object.fromEntries(Object.entries(net.features).map(([n, e], i) => [`F${i}`, { name: n, enabled: e, supported: true }])) } };
      }
      if (cmd.command === "server_info") return { result: { info: { network_id: 2, validated_ledger: { reserve_base_xrp: 1 } } } };
      return { result: {} };
    },
    async autofill(tx: any) {
      net.autofilled.push(tx.Account);
      if (!net.live.has(tx.Account)) throw notFound(); // what xrpl.js does for a missing Account
      return { ...tx, Sequence: 1, Fee: "12", LastLedgerSequence: 99 };
    },
    async submitAndWait() {
      return { result: { hash: "B".repeat(64), validated: true, ledger_index: 50, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } } };
    },
  };
  return net;
}

/** A Game on the fake network. Faucet accounts are added to `net.live`; failFaucet makes it throw. */
function fakeGame(net: ReturnType<typeof fakeNet>) {
  const g = new Game(loadConfig({}), () => {}, { maxWorlds: 100, minIdleMs: 3_600_000, newPerHour: 100, maxAwards: 100 });
  const any = g as any;
  any.funded = 0;
  any.failFaucet = false;
  any.ledger = async () => net.client;
  const one = () => {
    if (any.failFaucet) throw new Error("Faucet faucet.devnet.rippletest.net failed: 503.");
    const w = Wallet.generate();
    net.live.add(w.address);
    any.funded++;
    return w;
  };
  any.fundOne = async () => one();
  any.fundAccounts = async () => Object.fromEntries(["issuer", "holder", "lender", "borrower", "auditor", "holderBot"].map((k) => {
    const w = one();
    return [k, { address: w.address, seed: w.seed as string }];
  }));
  return { g, any };
}

/** A world with progress: two levels scored, a passed quiz, memos holding now-gone object ids. */
async function worldWithProgress(g: any, any: any) {
  const owner = Wallet.generate().address;
  await g.startWorld(owner);
  const w = any.st(owner);
  w.scores.issue = { goal: true, shouldFail: true };
  w.scores.vault = { goal: false, shouldFail: true };
  w.quizzes = { issue: { answers: [{ choice: 0, correct: true }], attempts: 1, passed: true, points: 15 } };
  w.memos = { lend: { brokerId: "C".repeat(64) }, cred: { domainId: "D".repeat(64) } };
  any.persist(w);
  return { owner, w };
}

/** Simulate the network reset: every account is gone and ledger 2 has a new hash. */
function resetNetwork(net: ReturnType<typeof fakeNet>, hash: string | null = H1) {
  net.live.clear();
  net.hash = hash;
}

test("fingerprint helpers: ledger 2's hash, unknown on errors, actNotFound detection", async () => {
  assert.equal(D.FINGERPRINT_LEDGER, 2);
  assert.equal(D.fingerprintFrom("devnet", { result: { ledger: { ledger_index: 2, ledger_hash: H1.toLowerCase() } } }), `devnet:2:${H1}`);
  assert.equal(D.fingerprintFrom("devnet", { result: { ledger: { ledger_index: 3, ledger_hash: H1 } } }), null, "a different ledger isn't the fingerprint");
  assert.equal(D.fingerprintFrom("devnet", { result: {} }), null);
  assert.equal(D.fingerprintFrom("devnet", {}), null);
  assert.equal(await D.fetchFingerprint({} as any, "devnet"), null, "a client without request() is unknown, not an error");
  const net = fakeNet(null);
  assert.equal(await D.fetchFingerprint(net.client, "devnet"), null, "lgrNotFound (no history) is unknown");
  assert.equal(D.isActNotFound(notFound()), true);
  assert.equal(D.isActNotFound(new Error("Account not found.")), true);
  assert.equal(D.isActNotFound(Object.assign(new Error("x"), { data: { error: "entryNotFound" } })), false);
  assert.equal(D.isActNotFound(new Error("timeout")), false);
  assert.equal(await D.accountExists(net.client, Wallet.generate().address), false);
  assert.equal(await D.accountExists({} as any, Wallet.generate().address), null);
});

test("a new world stores the network fingerprint", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const owner = Wallet.generate().address;
  await g.startWorld(owner);
  assert.equal(load("devnet", owner).fingerprint, `devnet:2:${H1}`, "saved with the world on disk");
  assert.equal((g.view(owner) as any).fingerprint, undefined, "not sent to the browser");
  assert.equal(any.shared.amendments.fingerprint, `devnet:2:${H1}`, "the amendment check is tied to the same network life");
});

test("matching fingerprint: no rebuild, no faucet, memos and accounts untouched", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  const before = structuredClone(any.st(owner));
  const funded = any.funded;
  net.calls.length = 0;
  const v: any = await g.startWorld(owner);
  assert.equal(any.funded, funded, "no faucet requests");
  assert.deepEqual(any.st(owner).accounts, before.accounts);
  assert.deepEqual(any.st(owner).memos, before.memos);
  assert.equal(v.devnetReset ?? null, null);
  assert.ok(!net.calls.includes("account_info"), "matching fingerprints need no account probe");
});

test("fingerprint mismatch on return: missing accounts re-funded, memos cleared, score and quizzes kept, message shown", async () => {
  const net = fakeNet(H0);
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  const before = structuredClone(any.st(owner));
  const scoreBefore = g.view(owner).score;
  resetNetwork(net, H1);
  any.fp = null; // the one-minute fingerprint cache would otherwise hide the reset until it expires
  const v: any = await g.startWorld(owner);
  const after = any.st(owner);
  assert.equal(after.world, before.world, "same world, not a fresh one");
  for (const k of Object.keys(before.accounts)) {
    assert.notEqual(after.accounts[k].address, before.accounts[k].address, `${k} re-funded`);
    assert.ok(net.live.has(after.accounts[k].address), `${k} exists on the new network`);
  }
  assert.deepEqual(after.memos, {}, "memos pointed at vaults/brokers that are gone");
  assert.deepEqual(after.scores, before.scores, "scores kept");
  assert.deepEqual(after.quizzes, before.quizzes, "quiz progress kept");
  assert.equal(v.score, scoreBefore);
  assert.equal(after.fingerprint, `devnet:2:${H1}`, "now tied to the new network");
  assert.equal(v.devnetReset.message, "Devnet was reset; your test accounts were rebuilt, your score is kept.");
  assert.deepEqual([...v.devnetReset.rebuilt].sort(), Object.keys(before.accounts).sort());
  assert.doesNotMatch(JSON.stringify(v), /Account not found/);
  for (const a of Object.values(v.accounts) as any[]) assert.equal(a.seed, undefined, "seeds never in the view");
  const disk = load("devnet", owner);
  assert.deepEqual(disk.scores, before.scores, "persisted");
  assert.equal(disk.accounts.lender.address, after.accounts.lender.address);
});

test("play(): a reset found at the start rebuilds, keeps the score, and runs nothing on its own", async () => {
  const net = fakeNet(H0);
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  const scores = structuredClone(any.st(owner).scores);
  resetNetwork(net, H1);
  any.fp = null;
  const lv: any = findLevel("vault"); // its goal isn't scored yet, so only the reset check can stop it
  const saved = lv.runGoal;
  let ran = 0;
  lv.runGoal = async () => { ran++; return { ok: true, message: "ok", results: [] }; };
  try {
    const r: any = await g.play("vault", "goal", null, owner);
    assert.equal(ran, 0, "the level didn't run: the player taps the step again");
    assert.equal(r.ok, false);
    assert.equal(r.rebuilt, true);
    assert.equal(r.added, 0);
    assert.match(r.message, /^Devnet was reset; your test accounts were rebuilt, your score is kept\./);
    assert.deepEqual(any.st(owner).scores, scores);
    assert.equal(r.view.devnetReset.message, D.RESET_MESSAGE, "the map banner gets the message too");
    // Tapping again plays normally on the rebuilt accounts and clears the notice.
    const r2: any = await g.play("vault", "goal", null, owner);
    assert.equal(ran, 1);
    assert.equal(r2.ok, true);
    assert.equal(r2.view.devnetReset, null);
  } finally { lv.runGoal = saved; }
});

test("replay: autofill throws actNotFound for a stored account mid-level (Level 6 lender) -> rebuilt, score survives, raw error hidden", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  any.st(owner).memos.lend = { brokerId: "C".repeat(64) };
  const before = structuredClone(any.st(owner));
  const scoreBefore = g.view(owner).score;
  // The fingerprint still matches (e.g. cached a moment before the wipe), so only the backstop can see it.
  net.live.clear();
  const r: any = await g.play("vault", "goal", null, owner);
  assert.ok(net.autofilled.includes(before.accounts.lender.address), "Level 6 autofilled the stored lender (the reported failure)");
  assert.doesNotMatch(r.message, /Account not found/, "never the raw error");
  assert.match(r.message, /^Devnet was reset; your test accounts were rebuilt, your score is kept\./);
  assert.equal(r.rebuilt, true);
  assert.equal(r.added, 0);
  const after = any.st(owner);
  assert.deepEqual(after.scores, before.scores, "score survives");
  assert.deepEqual(after.quizzes, before.quizzes, "quizzes survive");
  assert.equal(g.view(owner).score, scoreBefore);
  assert.deepEqual(after.memos, {}, "memos cleared");
  assert.notEqual(after.accounts.lender.address, before.accounts.lender.address, "lender re-funded");
  assert.ok(net.live.has(after.accounts.lender.address));
  assert.equal(after.devnetReset.message, D.RESET_MESSAGE);
  // The next tap runs the level on the new accounts: the vault is created again, no actNotFound.
  const r2: any = await g.play("vault", "goal", null, owner);
  assert.doesNotMatch(r2.message, /Account not found|Devnet was reset/);
  assert.equal(any.st(owner).devnetReset, null, "notice cleared once the player played on");
});

test("actNotFound on an account that isn't the world's: friendly copy, no rebuild", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  const before = structuredClone(any.st(owner));
  const lv: any = findLevel("vault");
  const saved = lv.runGoal;
  lv.runGoal = async () => ({ ok: false, message: "Account not found.", results: [] });
  try {
    const r: any = await g.play("vault", "goal", null, owner);
    assert.equal(r.rebuilt, false);
    assert.equal(r.message, D.MISSING_ACCOUNT_MESSAGE);
    assert.deepEqual(any.st(owner).accounts, before.accounts);
    assert.deepEqual(any.st(owner).memos.lend, before.memos.lend, "memos kept when nothing was reset");
    assert.deepEqual(any.st(owner).memos.cred, before.memos.cred);
  } finally { lv.runGoal = saved; }
});

test("old worlds without a fingerprint: still live -> stamped; gone -> rebuilt", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const live = await worldWithProgress(g, any);
  delete any.st(live.owner).fingerprint;
  any.persist(any.st(live.owner));
  const funded = any.funded;
  await g.startWorld(live.owner);
  assert.equal(any.funded, funded, "no rebuild for a live world");
  assert.equal(any.st(live.owner).fingerprint, `devnet:2:${H1}`, "stamped with the current network");

  const old = await worldWithProgress(g, any);
  const w = any.st(old.owner);
  delete w.fingerprint;
  for (const a of Object.values(w.accounts) as any[]) net.live.delete(a.address); // made before the reset
  any.persist(w);
  const v: any = await g.startWorld(old.owner);
  assert.equal(v.devnetReset.message, D.RESET_MESSAGE);
  assert.deepEqual(any.st(old.owner).scores, old.w.scores);
});

test("server without ledger 2 (unknown fingerprint): the account probe still catches a reset", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const { owner, w } = await worldWithProgress(g, any);
  resetNetwork(net, null);
  any.fp = null;
  const v: any = await g.startWorld(owner);
  assert.equal(v.devnetReset.message, D.RESET_MESSAGE);
  assert.deepEqual(any.st(owner).scores, w.scores);
});

test("faucet failure during a rebuild: friendly error, the world and score are unchanged", async () => {
  const net = fakeNet(H0);
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  const before = structuredClone(any.st(owner));
  resetNetwork(net, H1);
  any.fp = null;
  any.failFaucet = true;
  await assert.rejects(g.startWorld(owner), (e: Error) => /^Devnet was reset/.test(e.message) && /score is kept/.test(e.message) && !/Account not found/.test(e.message));
  assert.deepEqual(load("devnet", owner).accounts, before.accounts, "nothing replaced");
  assert.deepEqual(load("devnet", owner).scores, before.scores);
  any.failFaucet = false;
  const v: any = await g.startWorld(owner);
  assert.equal(v.devnetReset.message, D.RESET_MESSAGE, "retrying later rebuilds");
});

test("amendments: a reset re-checks the cached report; a stale pre-fingerprint report is refreshed", async () => {
  const net = fakeNet(H0);
  const { g, any } = fakeGame(net);
  // The production cache as reported: taken 2026-11-24, before the reset, no fingerprint.
  any.shared.amendments = { network: "devnet", checkedAt: "2026-11-24T12:00:00.000Z", amendments: { SingleAssetVault: { name: "SingleAssetVault", enabled: false, known: true } } };
  const { owner } = await worldWithProgress(g, any);
  assert.notEqual(any.shared.amendments.checkedAt, "2026-11-24T12:00:00.000Z", "stale report re-checked");
  assert.equal(any.shared.amendments.fingerprint, `devnet:2:${H0}`);
  assert.equal(any.shared.amendments.amendments.SingleAssetVault.enabled, true);
  // After the reset the network turned an amendment off; the rebuild re-checks it.
  resetNetwork(net, H1);
  any.fp = null;
  net.features.LendingProtocol = false;
  await g.startWorld(owner);
  assert.equal(any.shared.amendments.fingerprint, `devnet:2:${H1}`);
  assert.equal(any.shared.amendments.amendments.LendingProtocol.enabled, false);
  assert.equal(g.levelAvailable("lend"), false, "availability follows the fresh check");
  assert.equal(load("devnet").amendments?.fingerprint, `devnet:2:${H1}`, "saved in the shared world file");
});

test("Level 0: a player whose own wallet is gone after a reset is told to fund again", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any); // the player's wallet address keys the world
  const r: any = await g.account(owner);
  assert.equal(r.funded, false);
  assert.equal(r.resetPrompt, "Devnet was reset — tap Fund again.");
  assert.equal(r.devnetReset, true);
  const newcomer: any = await g.account(Wallet.generate().address);
  assert.equal(newcomer.funded, false);
  assert.equal(newcomer.resetPrompt, undefined, "a brand-new wallet just isn't funded yet");
  net.live.add(owner);
  const ok: any = await g.account(owner);
  assert.equal(ok.funded, true);
  assert.equal(ok.resetPrompt, undefined);
});

test("objects(): accounts gone after a reset are skipped, not an error", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const { owner } = await worldWithProgress(g, any);
  net.live.clear();
  const r: any = await g.objects(owner);
  assert.deepEqual(r.objects, []);
});

test("browser copy: reset banner and the Level 0 Fund again prompt are wired", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /state\.devnetReset\?\.message/);
  assert.match(app, /l0\.bal\.resetPrompt \|\| "Not funded yet\."/);
  assert.match(app, /l0\.bal\?\.resetPrompt \|\| "Not on the ledger yet/);
  const devnet = readFileSync(new URL("../src/devnet.ts", import.meta.url), "utf8");
  assert.match(devnet, /Devnet was reset; your test accounts were rebuilt, your score is kept\./);
  assert.match(devnet, /Devnet was reset — tap Fund again\./);
});
