// Test-network reset detection. Devnet (and, less often, testnet) is wiped from time to time:
// every account, vault and broker is gone and the ledger restarts at index 1. A world made
// before a reset then holds addresses that return actNotFound. This module gives the game a
// cheap, read-only way to notice that and the player-facing copy for it.
//
// Fingerprint choice: the hash of ledger 2.
// - Ledger 1 is the genesis ledger. It is built with close_time 0 and a zero parent hash, so
//   it carries no information about WHEN the network started and can repeat across resets.
// - Ledger 2 is the first ledger closed with a real close time (after the Nov 25 2026 devnet
//   reset: 2026-11-26T01:16:00Z, hash 9C3F43BB…D772). Its hash commits to that close time and to
//   the genesis hash, so it differs after every reset and never changes during a network's life.
// - It is one small `ledger` request (no transactions, no account data), cached for a minute.
// A server that doesn't keep ledger 2 (lgrNotFound) or any other error gives `null`: unknown.
// Unknown never triggers a rebuild on its own; the game then probes one of the world's own
// accounts with account_info, and actNotFound there is the backstop signal.

import type { Client } from "xrpl";

/** Ledger whose hash identifies one "life" of a test network (see the comment above). */
export const FINGERPRINT_LEDGER = 2;
/** How long a fetched fingerprint is reused before asking the server again. */
export const FINGERPRINT_TTL_MS = 60_000;

/** Shown when a world's accounts were rebuilt after a network reset. */
export const RESET_MESSAGE = "Devnet was reset; your test accounts were rebuilt, your score is kept.";
/** Level 0: the player's own browser wallet is gone after a reset. */
export const LEVEL0_RESET_PROMPT = "Devnet was reset — tap Fund again.";
/** actNotFound on an account that is not one of this world's (e.g. a typo'd destination). */
export const MISSING_ACCOUNT_MESSAGE = "An account this step needs isn't on the ledger right now. Try again in a minute.";

/** True when an xrpl.js / rippled error means "this account does not exist on this ledger". */
export function isActNotFound(err: unknown): boolean {
  const e = err as { data?: { error?: string; error_code?: number }; message?: string } | null;
  if (e?.data?.error === "actNotFound" || e?.data?.error_code === 19) return true;
  const s = `${e?.message ?? ""} ${String(err)}`;
  return /actNotFound|Account not found\./.test(s);
}

/** Pure: "<network>:<ledger>:<hash>" from a `ledger` response, or null when it isn't one. */
export function fingerprintFrom(network: string, res: unknown): string | null {
  const l = (res as { result?: { ledger?: { ledger_hash?: unknown; hash?: unknown; ledger_index?: unknown } } } | null)?.result?.ledger;
  const hash = typeof l?.ledger_hash === "string" ? l.ledger_hash : typeof l?.hash === "string" ? l.hash : null;
  if (!hash || !/^[0-9A-Fa-f]{64}$/.test(hash)) return null;
  if (l?.ledger_index !== undefined && Number(l.ledger_index) !== FINGERPRINT_LEDGER) return null;
  return `${network}:${FINGERPRINT_LEDGER}:${hash.toUpperCase()}`;
}

/** Read-only: the current network fingerprint, or null when it can't be read (never throws). */
export async function fetchFingerprint(client: Client, network: string): Promise<string | null> {
  try {
    if (typeof (client as { request?: unknown })?.request !== "function") return null;
    const res = await client.request({ command: "ledger", ledger_index: FINGERPRINT_LEDGER } as never);
    return fingerprintFrom(network, res);
  } catch {
    return null;
  }
}

/**
 * Read-only: does this address exist on the validated ledger? true / false, or null when the
 * answer is unknown (connection trouble, a fake client, any non-actNotFound error).
 */
export async function accountExists(client: Client, address: string): Promise<boolean | null> {
  try {
    if (typeof (client as { request?: unknown })?.request !== "function") return null;
    await client.request({ command: "account_info", account: address, ledger_index: "validated" });
    return true;
  } catch (e) {
    return isActNotFound(e) ? false : null;
  }
}
