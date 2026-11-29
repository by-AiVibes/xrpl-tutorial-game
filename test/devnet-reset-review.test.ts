// Devnet-reset review follow-ups: rebuilt message styled as info, shared-world amendment
// writes go through the shared lock, recent results cleared on rebuild, the no-ledger-2 cost
// documented. Fully offline: fake ledger client and faucet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet } from "xrpl";

process.env.DCH_DATA_DIR = mkdtempSync(join(tmpdir(), "dch-reset-review-"));
const { Game } = await import("../src/game.ts");
const { loadConfig } = await import("../src/config.ts");
const { load } = await import("../src/store.ts");

const H0 = "A".repeat(64), H1 = "B".repeat(64);
const notFound = () => Object.assign(new Error("Account not found."), { data: { error: "actNotFound" } });

function fakeNet() {
  const net = { hash: H0 as string, live: new Set<string>(), featureCalls: 0, client: null as any };
  net.client = {
    isConnected: () => true,
    async request(cmd: any) {
      if (cmd.command === "ledger") return { result: { ledger: { ledger_index: 2, ledger_hash: net.hash } } };
      if (cmd.command === "account_info") { if (!net.live.has(cmd.account)) throw notFound(); return { result: { account_data: { Balance: "1" } } }; }
      if (cmd.command === "feature") { net.featureCalls++; return { result: { features: { F1: { name: "Credentials", enabled: true } } } }; }
      return { result: {} };
    },
  };
  return net;
}
function fakeGame(net: ReturnType<typeof fakeNet>) {
  const g = new Game(loadConfig({}), () => {}, { maxWorlds: 100, minIdleMs: 3_600_000, newPerHour: 100, maxAwards: 100 });
  const any = g as any;
  any.ledger = async () => net.client;
  const one = () => { const w = Wallet.generate(); net.live.add(w.address); return w; };
  any.fundOne = async () => one();
  any.fundAccounts = async () => Object.fromEntries(["issuer", "holder", "lender", "borrower", "auditor", "holderBot"].map((k) => { const w = one(); return [k, { address: w.address, seed: w.seed as string }]; }));
  return { g, any };
}

test("rebuild clears the dead pre-reset recent results; scores stay", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const owner = Wallet.generate().address;
  await g.startWorld(owner);
  const w = any.st(owner);
  w.scores.issue = { goal: true, shouldFail: true };
  w.recent = [{ hash: "C".repeat(64), engineResult: "tesSUCCESS", validated: true, type: "Payment", account: w.accounts.issuer.address, at: "2026-11-20T00:00:00.000Z", level: "issue" }];
  any.persist(w);
  net.live.clear(); net.hash = H1; any.fp = null;
  const v: any = await g.startWorld(owner);
  assert.equal(v.devnetReset.message, "Devnet was reset; your test accounts were rebuilt, your score is kept.");
  assert.deepEqual(v.recent, [], "old-network transactions are gone from the list");
  assert.deepEqual(load("devnet", owner).recent, []);
  assert.deepEqual(any.st(owner).scores.issue, { goal: true, shouldFail: true });
});

test("a player's amendment re-check waits for the shared lock (can't interleave with reset-world)", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  const owner = Wallet.generate().address;
  await g.startWorld(owner); // first start: no report yet -> one forced check
  assert.equal(net.featureCalls, 1);
  const before = any.shared.amendments;
  // Hold the shared lock, as reset-world would while it funds accounts.
  let release!: () => void;
  const held = any.exclusive(null, () => new Promise<void>((r) => { release = r; }));
  net.live.clear(); net.hash = H1; any.fp = null; // the network was reset
  const back = g.startWorld(owner);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(net.featureCalls, 1, "no shared-world amendment write while another holder has the shared lock");
  assert.equal(any.shared.amendments, before);
  release();
  await held;
  const v: any = await back;
  assert.equal(v.devnetReset.message, "Devnet was reset; your test accounts were rebuilt, your score is kept.");
  assert.ok(net.featureCalls >= 2, "re-checked once the lock was free");
  assert.equal(any.shared.amendments.fingerprint, `devnet:2:${H1}`);
});

test("shared-world runs re-check inline (already in the shared lock: no self-deadlock)", async () => {
  const net = fakeNet();
  const { g, any } = fakeGame(net);
  any.shared = { ...any.shared, world: 1, accounts: Object.fromEntries(["issuer", "holder", "lender", "borrower", "auditor", "holderBot"].map((k) => [k, (() => { const w = Wallet.generate(); return { address: w.address, seed: w.seed }; })()])), fingerprint: `devnet:2:${H0}` };
  any.shared.amendments = { network: "devnet", checkedAt: "x", amendments: {}, fingerprint: `devnet:2:${H0}` };
  net.hash = H1; any.fp = null; // the shared world's accounts aren't live: reset
  const r: any = await Promise.race([
    g.play("issue", "goal", null, null),
    new Promise((_, no) => setTimeout(() => no(new Error("deadlock")), 2000)),
  ]);
  assert.equal(r.rebuilt, true);
  assert.equal(any.shared.amendments.fingerprint, `devnet:2:${H1}`);
});

test("browser: a rebuilt result uses the neutral info style, not the red error style", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(app, /r\.rebuilt \? "info" : good \? "ok" : "bad"/);
  assert.match(css, /\.result\.info \{[^}]*border-color: var\(--glow\)/);
  assert.doesNotMatch(css, /\.result\.info \{[^}]*--warn/);
});

test("the no-ledger-2 cost is documented in code and README", () => {
  const game = readFileSync(new URL("../src/game.ts", import.meta.url), "utf8");
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(game, /Cost note: only a successful read is cached/);
  assert.match(readme, /can't serve ledger 2 \(no full history\)/);
});
