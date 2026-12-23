import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";

export interface Entry {
  ts: string;
  status: "paid" | "blocked" | "failed" | "failed_paid" | "pending" | "reconciliation_required";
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
  epoch_id?: number | string;
  rail?: string;
  settlement?: string;
  reason?: string;
  /** true when the ask named its miner (pin or `miner`), false when the node auto-routed it. */
  pinned?: boolean;
  /** What the node claimed the call cost; informational only — caps count the signed price. */
  reported_cost_usd?: number;
  /** Set when the node's claimed cost and the signed price disagree. */
  mismatch?: string;
  /** Correlates the pending reservation and final row(s) of one ask. */
  reservation?: string;
  /** Informational: an escrow signature the node refused before x402 succeeded. Not counted as spend. */
  refused_escrow_usd?: number;
  /** The miner the caller asked to pin, if any. Never the actual answering miner — that is miner_id. */
  requested_miner?: string;
  /** The routing contract of the ask: telegraph_pinned or telegraph_ranked. */
  routing?: "telegraph_ranked" | "telegraph_pinned";
}

export function record(e: Entry) {
  fs.mkdirSync(path.dirname(config.ledgerPath), { recursive: true, mode: 0o700 });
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

const settled = (e: Entry) => e.status === "paid" || e.status === "failed_paid";

/** Latest pending row for every reservation that has no non-pending row yet. */
export function unresolvedPending(entries = readAll()): Entry[] {
  const resolved = new Set(entries.filter((e) => e.status !== "pending" && e.reservation).map((e) => e.reservation));
  const latest = new Map<string, Entry>();
  for (const e of entries) {
    if (e.status === "pending" && e.reservation && !resolved.has(e.reservation)) latest.set(e.reservation, e);
  }
  return [...latest.values()];
}

/** Receipts hide superseded pending rows but keep unresolved reservations visible. */
export function visibleRows(entries: Entry[]): Entry[] {
  const resolved = new Set(entries.filter((e) => e.status !== "pending" && e.reservation).map((e) => e.reservation));
  return entries.filter((e) => e.status !== "pending" || !e.reservation || !resolved.has(e.reservation));
}

const spendRows = (entries: Entry[]) => [
  ...entries.filter((e) => settled(e)),
  ...unresolvedPending(entries),
];

export function spentTodayUsd(): number {
  return spendRows(readAll()).filter((e) => e.ts.startsWith(today())).reduce((s, e) => s + Math.max(0, e.cost_usd || 0), 0);
}

/** Spend (settled plus unresolved reservations) inside the last `windowMs`, rolling. */
export function spentInWindowUsd(windowMs: number, now = Date.now()): number {
  return spendRows(readAll()).filter((e) => now - Date.parse(e.ts) < windowMs).reduce((s, e) => s + Math.max(0, e.cost_usd || 0), 0);
}

export function summary() {
  const all = readAll();
  const pending = unresolvedPending(all);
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
    reconciliation_required: all.filter((e) => e.status === "reconciliation_required").length,
    pending_unresolved: pending.length,
    pending_unresolved_usd: +pending.reduce((s, e) => s + Math.max(0, e.cost_usd || 0), 0).toFixed(6),
    total_usd: +all.filter(settled).reduce((s, e) => s + (e.cost_usd || 0), 0).toFixed(6),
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

/** Canonical lock path: ledger symlinks cannot evade mutual exclusion by spelling the file differently. */
export function lockPathFor(ledgerPath: string): string {
  const real = fs.existsSync(ledgerPath)
    ? fs.realpathSync(ledgerPath)
    : path.join(fs.realpathSync(path.dirname(ledgerPath)), path.basename(ledgerPath));
  return real + ".lock";
}

/**
 * Cross-process mutual exclusion for cap-check → sign → record. The owner token
 * makes break and release compare-and-delete; a pid that already exited on this
 * host is dead immediately, while an unresponsive or foreign-host holder falls
 * back to the lock's age.
 */
export async function withLock<T>(fn: () => Promise<T>, opts: { staleMs?: number; waitMs?: number } = {}): Promise<T> {
  fs.mkdirSync(path.dirname(config.ledgerPath), { recursive: true, mode: 0o700 });
  const lockPath = lockPathFor(config.ledgerPath);
  const staleMs = opts.staleMs ?? 4 * config.timeoutMs + 60_000;
  const waitMs = opts.waitMs ?? staleMs + 60_000;
  const deadline = Date.now() + waitMs;
  const own = `${os.hostname()} ${process.pid} ${randomUUID()}`;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      fs.writeSync(fd, own);
      fs.closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
      let content: string;
      try { content = fs.readFileSync(lockPath, "utf8"); } catch { continue; } // removed in a race
      const [host, pidText] = content.split(" ");
      const pid = Number(pidText);
      let dead = false;
      if (host === os.hostname() && Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); } catch (err) {
          dead = (err as NodeJS.ErrnoException)?.code !== "EPERM";
        }
      }
      let age: number;
      try { age = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { continue; }
      const stale = !dead && age > staleMs;
      if (dead || stale) {
        try {
          if (fs.readFileSync(lockPath, "utf8") === content) fs.unlinkSync(lockPath);
        } catch { /* raced removal is fine */ }
        try {
          record({
            ts: isoNow(), status: "failed",
            reason: `broke the purse lock left by ${dead ? "dead" : "unresponsive"} process ${pidText || "unknown"}; any payment it signed stays counted through its pending row`,
          });
        } catch { /* best effort */ }
        continue;
      }
      if (Date.now() > deadline) throw new Error(`could not take the purse lock within ${Math.round(waitMs / 1000)} s; held by process ${pidText || "unknown"}`, { cause: e });
      await new Promise((r) => setTimeout(r, 100 + Math.random() * 200));
    }
  }
  try {
    return await fn();
  } finally {
    try { if (fs.readFileSync(lockPath, "utf8") === own) fs.unlinkSync(lockPath); } catch { /* already gone or foreign */ }
  }
}
