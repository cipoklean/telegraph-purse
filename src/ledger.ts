import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

export interface Entry {
  ts: string;
  status: "paid" | "blocked" | "failed" | "failed_paid" | "pending";
  intent?: string;
  query?: string;
  params?: Record<string, unknown>;
  why?: string;
  miner_id?: string;
  miner_name?: string;
  cost_usd?: number;
  duration_ms?: number;
  signal_hash?: string;
  receipt_hash?: string;
  tx_hash?: string;
  epoch_id?: number;
  rail?: string;
  settlement?: string;
  reason?: string;
  /** true when the ask named its miner (pin or `miner`), false when the node auto-routed it. */
  pinned?: boolean;
  /** What the node claimed the call cost; informational only — caps count the signed price. */
  reported_cost_usd?: number;
  /** Set when the node's claimed cost and the signed price disagree. */
  mismatch?: string;
}

export function record(e: Entry) {
  fs.mkdirSync(path.dirname(config.ledgerPath), { recursive: true });
  fs.appendFileSync(config.ledgerPath, JSON.stringify(e) + "\n");
}

export interface LedgerRead { entries: Entry[]; corrupt: number; missing: boolean }

/** Reads the ledger and counts corrupt rows instead of dropping them silently:
 * a corrupt paid row that stopped counting would make the caps fail open. */
export function readLedger(): LedgerRead {
  if (!fs.existsSync(config.ledgerPath)) return { entries: [], corrupt: 0, missing: true };
  let corrupt = 0;
  const entries: Entry[] = [];
  for (const line of fs.readFileSync(config.ledgerPath, "utf8").split("\n").filter(Boolean)) {
    try { entries.push(JSON.parse(line) as Entry); } catch { corrupt++; }
  }
  return { entries, corrupt, missing: false };
}

export function readAll(): Entry[] {
  return readLedger().entries;
}

/** True when the ledger cannot be fully trusted; paid asks must fail closed then. */
export function ledgerUntrustworthy(): string | null {
  let read: LedgerRead;
  try { read = readLedger(); } catch (e) { return `ledger unreadable: ${(e as Error).message}`; }
  if (read.corrupt) return `ledger has ${read.corrupt} corrupt row(s); caps would undercount, refusing paid asks until it is repaired`;
  return null;
}

const p2 = (n: number) => String(n).padStart(2, "0");
/** UTC timestamp built by hand so it is ISO 8601 on every runtime. */
export function isoNow(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}Z`;
}
const today = () => isoNow().slice(0, 10);

const spent = (e: Entry) => e.status === "paid" || e.status === "failed_paid";

export function spentTodayUsd(): number {
  return readAll().filter((e) => spent(e) && e.ts.startsWith(today())).reduce((s, e) => s + Math.max(0, e.cost_usd || 0), 0);
}

/** Spend (paid + failed_paid) inside the last `windowMs`, rolling — not tied to the calendar day. */
export function spentInWindowUsd(windowMs: number, now = Date.now()): number {
  return readAll().filter((e) => spent(e) && now - Date.parse(e.ts) < windowMs).reduce((s, e) => s + Math.max(0, e.cost_usd || 0), 0);
}

export function summary() {
  const all = readAll();
  const paid = all.filter((e) => e.status === "paid");
  const byIntent: Record<string, { calls: number; usd: number; avg_ms: number }> = {};
  for (const e of paid) {
    const k = e.intent || "auto";
    byIntent[k] ??= { calls: 0, usd: 0, avg_ms: 0 };
    const b = byIntent[k];
    b.avg_ms = (b.avg_ms * b.calls + (e.duration_ms || 0)) / (b.calls + 1);
    b.calls++;
    b.usd += e.cost_usd || 0;
  }
  return {
    spent_today_usd: +spentTodayUsd().toFixed(6),
    daily_cap_usd: config.dailyCapUsd,
    max_per_call_usd: config.maxPerCallUsd,
    window_cap_usd: config.windowCapUsd,
    window_minutes: config.windowMinutes,
    spent_in_window_usd: +spentInWindowUsd(config.windowMinutes * 60_000).toFixed(6),
    paid_calls: paid.length,
    blocked_calls: all.filter((e) => e.status === "blocked").length,
    failed_calls: all.filter((e) => e.status === "failed").length,
    failed_paid_calls: all.filter((e) => e.status === "failed_paid").length,
    total_usd: +all.filter(spent).reduce((s, e) => s + (e.cost_usd || 0), 0).toFixed(6),
    by_intent: byIntent,
  };
}

/**
 * Settlement-layer failures are not the miner's fault — a facilitator outage
 * or an escrow refusal can produce a failed_paid row while the miner was
 * healthy — so they never feed the quarantine count.
 */
const SETTLEMENT_FAILURE = /facilitator|settle|insufficient escrow|payment required/i;

/**
 * Paid failures in the last `windowMs` for one target: a named miner, or (when no miner is named)
 * the auto-routed asks for an intent. Returns their timestamps, oldest first.
 * Rows written before the `pinned` field existed count for neither target.
 */
export function recentPaidFailures(target: { miner?: string; intent?: string }, windowMs: number, now = Date.now()): number[] {
  return readAll()
    .filter((e) => e.status === "failed_paid")
    .filter((e) => !SETTLEMENT_FAILURE.test(e.reason ?? ""))
    .filter((e) => target.miner ? e.miner_id === target.miner : e.pinned === false && e.intent === target.intent)
    .map((e) => Date.parse(e.ts))
    .filter((t) => !isNaN(t) && now - t < windowMs)
    .sort((a, b) => a - b);
}

/**
 * Cross-process mutual exclusion for cap-check → sign → record. Without it the
 * MCP server and the cron scripts each pass the same cap at the same time
 * (they share nothing but the ledger file). O_EXCL lockfile with a stale
 * breaker: a holder killed mid-ask cannot deadlock the others.
 */
export async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockPath = config.ledgerPath + ".lock";
  const staleMs = 5 * 60_000;
  const deadline = Date.now() + 3 * 60_000;
  fs.mkdirSync(path.dirname(config.ledgerPath), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath); // holder died; take over
          // A process that dies mid-ask may have signed a payment it never recorded.
          // The exact cost is unknowable here, but the incident must not be silent.
          try { record({ ts: isoNow(), status: "failed", reason: "broke a stale purse lock: a previous process died mid-ask, so one signed payment may be unrecorded; check the wallet" }); } catch { /* best effort */ }
        }
      } catch { /* raced removal is fine */ }
      if (Date.now() > deadline) throw new Error("could not take the purse lock within 3 minutes", { cause: e });
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 200));
    }
  }
  try { return await fn(); } finally { try { fs.unlinkSync(lockPath); } catch { /* already gone */ } }
}

/** Rewrites one row in place by rewriting the file — small enough that this is fine, and atomic via rename. */
export function rewriteRows(fn: (entries: Entry[]) => Entry[]) {
  const read = readLedger();
  const tmp = config.ledgerPath + ".tmp";
  fs.writeFileSync(tmp, fn(read.entries).map((e) => JSON.stringify(e)).join("\n") + "\n", { mode: 0o600 });
  fs.renameSync(tmp, config.ledgerPath);
}
