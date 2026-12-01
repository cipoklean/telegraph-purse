#!/usr/bin/env node
/**
 * Price watch: one bounded, opt-in tick.
 *
 * Buys one live price through the purse, compares it with the last reference,
 * and only then buys independent second opinions from other miners. There is no
 * loop here: Hermes cron (or any cron) schedules individual ticks, and every
 * tick is capped at three paid asks.
 *
 * Importing this file buys nothing and loads no wallet. The purse is imported
 * inside the CLI only after argument parsing, and only for a real tick.
 *
 *   node scripts/watcher.js --dry-run
 *   node scripts/watcher.js --symbol BTC --threshold 1
 *   node scripts/watcher.js --report --days 7
 *   node scripts/watcher.js --help
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Miner- and node-supplied strings are untrusted: strip control characters and
 * newlines (which can forge alert lines Hermes relays verbatim) and cap the length. */
export function clean(s, max = 60) {
  const flat = String(s ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, max).join("");
}

export function safeId(v, max = 100) {
  const s = String(v ?? "");
  return s.length <= max && /^[A-Za-z0-9][\w.:-]*$/.test(s) ? s : "";
}

export function safeEpoch(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === "string" && /^\d{1,15}$/.test(v)) return v;
  return undefined;
}

export const DEFAULT_VERIFY_MINERS = ["190069", "9107", "190070", "190064"];
// The first three have answered paid asks for this wallet in November; 190064
// is a code-mapped CRYPTO_PRICE_USD miner.

export const DEFAULTS = {
  symbol: "BTC",
  threshold: 1,
  maxSpread: 0.5,
  verifyMiners: DEFAULT_VERIFY_MINERS,
  state: path.join(os.homedir(), ".telegraph-purse", "watch-state.json"),
  webhook: [],
  hermes: false,
  report: false,
  days: 7,
  cooldown: 0,
  quietHours: null,
  timezone: "UTC",
  dryRun: false,
  help: false,
};

const MAX_BUYS = 3;
const STATE_VERSION = 1;

export const USAGE = `Telegraph Purse price watch: one opt-in testnet tick, at most three paid asks.

Usage:
  node scripts/watcher.js [options]

Options:
  --symbol <SYM>             Symbol for CRYPTO_PRICE_USD (default: ${DEFAULTS.symbol})
  --threshold <pct>          Significant move versus the reference, percent (default: ${DEFAULTS.threshold})
  --max-spread <pct>         Maximum miner disagreement for VERIFIED, percent (default: ${DEFAULTS.maxSpread})
  --verify-miners <ids>      Comma-separated miner ids for recovery and second opinions
                             (default: ${DEFAULT_VERIFY_MINERS.join(",")})
  --state <path>             Watch state file (default: ${DEFAULTS.state})
  --cooldown <hours>         Do not repeat an alert within this many hours unless the price
                             moves another threshold percent from the last alert (default: 0, off)
  --quiet-hours <HH:MM-HH:MM> Hold alerts in this local window; may wrap midnight (default: off)
  --timezone <IANA>          Timezone for quiet hours (default: UTC)
  --webhook <targets>        Notify discord, telegram, or discord,telegram. Webhook secrets
                             are read only from the environment, never from arguments.
  --hermes                   Print {"wakeAgent":true|false} as the final line and always exit 0
  --report [--days N]        Offline spend report from the ledger; N is 1..90 (default: 7)
  --dry-run                  Print the plan. No dist import, no request, no wallet, no spend.
  --help, -h                 Show this help and exit.
  --flag=value               Any value flag also accepts the = form.

Examples:
  node scripts/watcher.js --dry-run
  node scripts/watcher.js --symbol BTC --threshold 1
  node scripts/watcher.js --webhook discord,telegram
  node scripts/watcher.js --report --days 7

Every ask pays about $0.01 in Telegraph test USDC on Ethereum Sepolia and is
inside the purse's normal per-call, daily and rolling-window caps. Exit codes:
0 tick/report/help/dry-run completed, 1 tick failed, 2 bad arguments. With
--hermes, even a failed tick exits 0 so cron can read the machine line.
`;

const VALUE_FLAGS = {
  "--symbol": "symbol",
  "--threshold": "threshold",
  "--max-spread": "maxSpread",
  "--verify-miners": "verifyMiners",
  "--state": "state",
  "--cooldown": "cooldown",
  "--quiet-hours": "quietHours",
  "--timezone": "timezone",
  "--webhook": "webhook",
  "--days": "days",
};
const BOOL_FLAGS = {
  "--hermes": "hermes",
  "--report": "report",
  "--dry-run": "dryRun",
  "--help": "help",
  "-h": "help",
};
const NUMBER_FLAGS = new Set(["threshold", "maxSpread", "days", "cooldown"]);
const WEBHOOK_TARGETS = new Set(["discord", "telegram"]);

function positiveNumber(value, flag) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} needs a positive number, got ${value}`);
  return n;
}

/** Parse CLI arguments. Every bad argument throws before a wallet, request or report load. */
export function parseArgs(args) {
  const opts = { ...DEFAULTS, verifyMiners: [...DEFAULT_VERIFY_MINERS], webhook: [] };
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    const eq = raw.indexOf("=");
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;

    if (name in BOOL_FLAGS) {
      if (inline !== undefined) throw new Error(`${name} does not take a value`);
      opts[BOOL_FLAGS[name]] = true;
      continue;
    }
    if (!(name in VALUE_FLAGS)) {
      throw new Error(raw.startsWith("-")
        ? `unknown option ${raw}. Run with --help to see the valid options.`
        : `unexpected argument ${raw}. Run with --help to see the valid options.`);
    }

    const key = VALUE_FLAGS[name];
    const value = inline !== undefined ? inline : args[++i];
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new Error(`${name} needs a value, for example ${name} ${key === "symbol" ? DEFAULTS.symbol : DEFAULTS[key]}`);
    }
    if (NUMBER_FLAGS.has(key)) {
      const n = key === "days" ? Number(value) : positiveNumber(value, name);
      if (key === "days" && (!Number.isInteger(n) || n < 1 || n > 90)) throw new Error(`${name} must be a whole number from 1 to 90, got ${value}`);
      opts[key] = n;
    } else if (key === "quietHours") {
      if (!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(value) || value.slice(0, 5) === value.slice(6)) {
        throw new Error(`${name} needs HH:MM-HH:MM with different start and end times, got ${value}`);
      }
      opts.quietHours = value;
    } else if (key === "timezone") {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
      } catch {
        throw new Error(`${name} needs an IANA zone such as Africa/Lagos, got ${value}`);
      }
      opts.timezone = value;
    } else if (key === "verifyMiners") {
      const miners = value.split(",").map((s) => s.trim()).filter(Boolean);
      if (!miners.length) throw new Error(`${name} needs at least one miner id`);
      opts.verifyMiners = miners;
    } else if (key === "webhook") {
      const targets = value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!targets.length || targets.some((t) => !WEBHOOK_TARGETS.has(t))) {
        throw new Error(`${name} accepts only discord, telegram, or discord,telegram`);
      }
      opts.webhook = [...new Set(targets)];
    } else {
      opts[key] = value;
    }
  }
  return opts;
}

function fmtPrice(n) {
  if (!Number.isFinite(n)) return "unknown";
  if (Math.abs(n) >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return Number(n.toPrecision(8)).toString();
}
const money = (n) => `$${fmtPrice(n)}`;
const costFmt = (n) => `$${(Math.round(n * 1e6) / 1e6).toFixed(2)}`;
const pctFmt = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const absPctFmt = (n) => `${Math.abs(n).toFixed(2)}%`;
const utcMinute = (ts) => {
  const d = new Date(ts);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
};
const minerLabel = (r) => `miner ${r?.miner_name || "unknown"}${r?.miner_id ? ` #${r.miner_id}` : ""}`;

/** Whether `nowMs` is inside a local HH:MM-HH:MM window; start inclusive, end exclusive, wrapping midnight. */
export function inQuietHours(nowMs, quietHours, timeZone = "UTC") {
  if (!quietHours) return false;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const at = hour * 60 + minute;
  const start = Number(quietHours.slice(0, 2)) * 60 + Number(quietHours.slice(3, 5));
  const end = Number(quietHours.slice(6, 8)) * 60 + Number(quietHours.slice(9, 11));
  return start < end ? at >= start && at < end : at >= start || at < end;
}

function emptyState() {
  return { version: STATE_VERSION, watches: {} };
}

function loadState(file) {
  try {
    if (!fs.existsSync(file)) return { state: emptyState(), warning: null };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || !parsed.watches || typeof parsed.watches !== "object") throw new Error("bad shape");
    return { state: { version: STATE_VERSION, watches: parsed.watches }, warning: null };
  } catch {
    return { state: emptyState(), warning: "state file unreadable; starting a new baseline" };
  }
}

function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function validPrice(res) {
  const n = Number(res?.result?.price_usd);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function receiptOf(res) {
  const r = res?.receipt || {};
  return {
    miner_id: safeId(r.miner_id),
    miner_name: clean(r.miner_name || "miner"),
    cost_usd: Number(r.cost_usd) || 0,
    receipt_hash: safeId(r.receipt_hash),
    epoch_id: safeEpoch(r.epoch_id),
    signal_hash: safeId(r.signal_hash),
  };
}

function askShape(symbol, miner, why) {
  const input = { intent: "CRYPTO_PRICE_USD", params: { symbol }, why };
  if (miner) input.miner = miner;
  return input;
}

async function attemptAsk(deps, symbol, role, miner, why, attempts) {
  try {
    const res = await deps.ask(askShape(symbol, miner, why));
    const receipt = receiptOf(res);
    const price = validPrice(res);
    const attempt = {
      role,
      miner: miner || receipt.miner_id || "auto",
      ok: price !== null,
      cost_usd: receipt.cost_usd,
      receipt_hash: receipt.receipt_hash,
    };
    if (price === null) attempt.kind = "incomplete";
    attempts.push(attempt);
    return { res, receipt, price, attempt };
  } catch (e) {
    const kind = deps.classify(e);
    attempts.push({ role, miner: miner || "auto", ok: false, kind, error: clean(String(e?.message || e), 300) });
    return { error: e, kind, attempt: attempts[attempts.length - 1] };
  }
}

function firstCandidate(candidates, excluded) {
  return candidates.find((id) => !excluded.has(String(id)));
}

function updateReferenceValue(reference, receipt, price, ts, verified, extraHashes = []) {
  return {
    value: price,
    ts,
    miner_id: receipt.miner_id,
    miner_name: receipt.miner_name,
    verified,
    receipt_hashes: [...new Set([receipt.receipt_hash, ...extraHashes].filter(Boolean))],
  };
}

/**
 * Run one bounded tick. `deps` supplies the paid ask, error classification, a
 * clock and the node URL, so tests are fully offline and the CLI alone touches
 * the real purse.
 */
export async function runTick(opts, deps) {
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const iso = new Date(nowMs).toISOString();
  const symbol = String(opts.symbol || DEFAULTS.symbol).toUpperCase();
  const threshold = Number(opts.threshold ?? DEFAULTS.threshold);
  const maxSpread = Number(opts.maxSpread ?? DEFAULTS.maxSpread);
  const candidates = (opts.verifyMiners || DEFAULT_VERIFY_MINERS).map(String);
  const attempts = [];
  const usedMiners = new Set();
  const paidReceipts = [];
  let buys = 0;

  const loaded = loadState(opts.state || DEFAULTS.state);
  const state = loaded.state;
  const key = `CRYPTO_PRICE_USD:${symbol}`;
  const prior = state.watches[key] || {};
  const oldReference = prior.reference;
  if (oldReference) {
    oldReference.miner_name = clean(oldReference.miner_name || "");
    oldReference.miner_id = safeId(oldReference.miner_id);
    oldReference.receipt_hashes = (oldReference.receipt_hashes || []).map(safeId).filter(Boolean);
  }
  const held = Array.isArray(prior.held) ? [...prior.held] : [];
  const events = Array.isArray(prior.events) ? [...prior.events] : [];
  let lastAlert = prior.last_alert ? { ...prior.last_alert } : null;

  const tick = {
    status: "FAILED",
    verdict: null,
    symbol,
    threshold,
    maxSpread,
    attempts,
    totalCostUsd: 0,
    paidCount: 0,
    failedPaidCount: 0,
    failStreak: 0,
    wake: false,
    nodeUrl: deps.nodeUrl || "",
    now: iso,
    paidReceipts,
    stateWarning: loaded.warning,
    reference: oldReference,
    oldReference,
    changePct: 0,
    recovered: false,
    recoveryReason: null,
    notice: null,
    sinceAlertPct: null,
    released: [],
    quietHours: opts.quietHours || null,
    timezone: opts.timezone || "UTC",
    cooldown: Number(opts.cooldown || 0),
  };

  const pushHeld = (entry) => {
    held.push(entry);
    while (held.length > 5) held.shift();
  };
  const pushEvent = (event) => {
    events.push(event);
    while (events.length > 50) events.shift();
  };
  const noticeEvent = (kind) => ({ ts: iso, kind, verdict: tick.verdict || null, price: tick.price ?? null });

  const finish = () => {
    for (const a of attempts) {
      if (a.cost_usd) {
        tick.totalCostUsd += a.cost_usd;
        tick.paidCount++;
      }
      if (a.kind === "paid_failure") tick.failedPaidCount++;
    }
    tick.totalCostUsd = Math.round(tick.totalCostUsd * 1e6) / 1e6;
    tick.failStreak = tick.status === "FAILED" ? (prior.fail_streak || 0) + 1 : 0;

    const quiet = inQuietHours(nowMs, tick.quietHours, tick.timezone);
    tick.quiet = quiet;

    if (tick.status === "REJECTED") {
      pushEvent({
        ts: iso,
        kind: "rejected",
        miner_id: tick.primary?.receipt?.miner_id || "",
        miner_name: tick.primary?.receipt?.miner_name || "miner",
        price: tick.price,
        change_pct: tick.changePct,
        verifier_miner_id: tick.verifier?.receipt?.miner_id || "",
        verifier_miner_name: tick.verifier?.receipt?.miner_name || "miner",
        verifier_price: tick.verifierPrice,
        verifier_change_pct: tick.verifierChangePct,
        receipt_hashes: [tick.primary?.receipt?.receipt_hash, tick.verifier?.receipt?.receipt_hash].filter(Boolean),
      });
    }

    if (tick.status === "ALERT") {
      const cooldownMs = Number(opts.cooldown || 0) * 3600_000;
      const lastTs = lastAlert ? Date.parse(lastAlert.ts) : NaN;
      const sinceLast = lastAlert ? ((tick.price - Number(lastAlert.price)) / Number(lastAlert.price)) * 100 : 0;
      if (cooldownMs > 0 && lastAlert && Number.isFinite(lastTs) && nowMs - lastTs < cooldownMs && Math.abs(sinceLast) < threshold) {
        tick.notice = "COOLDOWN";
        tick.sinceAlertPct = sinceLast;
        tick.lastAlertBefore = { ...lastAlert };
        pushEvent(noticeEvent("cooldown"));
      } else if (quiet) {
        tick.notice = "HOLD";
        pushHeld({ ts: iso, kind: "alert", verdict: tick.verdict, price: tick.price, text: renderAlert(tick) });
        lastAlert = { ts: iso, price: tick.price, verdict: tick.verdict };
        pushEvent(noticeEvent("held"));
      } else {
        tick.notice = "SEND";
        lastAlert = { ts: iso, price: tick.price, verdict: tick.verdict };
        pushEvent(noticeEvent("sent"));
      }
    }

    if (tick.status === "FAILED" && tick.failStreak === 1) {
      if (quiet) {
        pushHeld({ ts: iso, kind: "failed", verdict: null, price: null, text: renderFailureLine(tick) });
        pushEvent(noticeEvent("held"));
      } else {
        pushEvent(noticeEvent("sent"));
      }
    }

    if (!quiet && held.length) {
      tick.released = [...held];
      held.length = 0;
      if (lastAlert) lastAlert = { ...lastAlert, ts: iso };
      pushEvent({ ts: iso, kind: "released", count: tick.released.length });
    }

    tick.wake = tick.notice === "SEND" || tick.released.length > 0 || (tick.status === "FAILED" && tick.failStreak === 1 && !quiet);

    const watch = {
      ...prior,
      ...(tick.reference ? { reference: tick.reference } : {}),
      last_check: { ts: iso, value: tick.price ?? null, status: tick.status },
      fail_streak: tick.failStreak,
      held,
      ...(lastAlert ? { last_alert: lastAlert } : {}),
      events,
    };
    state.watches[key] = watch;
    saveState(opts.state || DEFAULTS.state, state);
    return tick;
  };

  const buy = async (role, miner, why) => {
    buys++;
    const out = await attemptAsk(deps, symbol, role, miner, why, attempts);
    if (out.receipt?.receipt_hash) paidReceipts.push(out.receipt);
    if (out.receipt?.miner_id) usedMiners.add(out.receipt.miner_id);
    if (miner) usedMiners.add(String(miner));
    return out;
  };

  const primaryWhy = `Watcher: live ${symbol} price for a price-move alert; prices change continuously.`;
  let primary = await buy("primary", undefined, primaryWhy);
  if (primary.kind === "budget") {
    tick.reason = primary.attempt.error || "blocked by budget";
    return finish();
  }

  if (!primary.price) {
    const firstReason = primary.attempt?.kind === "incomplete"
      ? "the first answer carried no usable price"
      : (primary.attempt?.error || "the first answer failed");
    const excluded = new Set(usedMiners);
    const recoveryMiner = firstCandidate(candidates, excluded);
    if (!recoveryMiner) {
      tick.reason = `${firstReason}; no recovery miner remains`;
      return finish();
    }
    const recoveryWhy = `Watcher: recover the ${symbol} price after the first answer was missing or failed (miner ${recoveryMiner}).`;
    const recovered = await buy("recovery", recoveryMiner, recoveryWhy);
    if (!recovered.price) {
      tick.reason = recovered.attempt?.kind === "budget"
        ? (recovered.attempt.error || "blocked by budget")
        : `${firstReason}; recovery did not return a usable price`;
      return finish();
    }
    tick.recovered = true;
    tick.recoveryReason = firstReason;
    // eslint-disable-next-line require-atomic-updates -- the recovery ask has fully settled before it replaces the failed primary
    primary = recovered;
  }

  tick.price = primary.price;
  tick.primary = primary;
  const reference = oldReference;
  if (!reference || !Number.isFinite(Number(reference.value)) || Number(reference.value) <= 0) {
    tick.status = "BASELINE";
    tick.reference = updateReferenceValue(reference, primary.receipt, primary.price, iso, false);
    return finish();
  }

  const refValue = Number(reference.value);
  tick.changePct = ((primary.price - refValue) / refValue) * 100;
  if (Math.abs(tick.changePct) < threshold) {
    tick.status = "NO_ALERT";
    tick.reference = reference;
    return finish();
  }

  tick.status = "ALERT";
  tick.reference = reference;
  let verifier = null;
  while (buys < MAX_BUYS) {
    const candidate = firstCandidate(candidates, usedMiners);
    if (!candidate) break;
    usedMiners.add(String(candidate));
    const verifyWhy = `Watcher: second-opinion check of a ${absPctFmt(tick.changePct)} ${symbol} move from an independent miner (${candidate}).`;
    const out = await buy("verify", candidate, verifyWhy);
    if (out.kind === "budget") break;
    if (out.price) {
      verifier = out;
      break;
    }
  }

  const applyVerification = () => {
    if (!verifier) {
      tick.verdict = "UNVERIFIED";
      return;
    }
    tick.verifier = verifier;
    tick.verifierPrice = verifier.price;
    tick.spreadPct = Math.abs((primary.price - verifier.price) / verifier.price) * 100;
    tick.verdict = tick.spreadPct <= maxSpread ? "VERIFIED" : "DISPUTED";
    if (tick.verdict === "VERIFIED") {
      tick.reference = updateReferenceValue(reference, primary.receipt, primary.price, iso, true,
        verifier.receipt?.receipt_hash ? [verifier.receipt.receipt_hash] : []);
    } else {
      tick.verifierChangePct = ((verifier.price - refValue) / refValue) * 100;
      if (Math.abs(tick.verifierChangePct) < threshold) tick.status = "REJECTED";
    }
  };
  applyVerification();
  return finish();
}

function costLine(tick) {
  let line = `cost ${costFmt(tick.totalCostUsd)}`;
  if (tick.failedPaidCount) line += ` + ${tick.failedPaidCount} failed_paid ask(s), recorded in the ledger`;
  return line;
}

function proofLines(tick) {
  const lines = [];
  const seen = new Set();
  for (const r of tick.paidReceipts || [tick.primary?.receipt, tick.verifier?.receipt]) {
    if (!r?.receipt_hash || r.epoch_id === undefined || r.epoch_id === null) continue;
    const key = `${r.epoch_id}:${r.receipt_hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`Proof: ${tick.nodeUrl}/v1/blocks/${r.epoch_id}/deliveries/${r.receipt_hash}`);
  }
  return lines;
}

/** Render the alert block exactly as notifications and Hermes should carry it. */
export function renderAlert(tick) {
  const oldRef = tick.oldReference || {};
  const newTs = tick.now;
  const oldMiner = oldRef.miner_name
    ? `miner ${oldRef.miner_name}${oldRef.miner_id ? ` #${oldRef.miner_id}` : ""}`
    : "";
  const oldLabel = [oldMiner, oldRef.verified ? "verified" : "baseline, unverified"].filter(Boolean).join(", ");
  const lines = [
    `[TESTNET] Telegraph Purse watch · ${tick.symbol} · ${tick.verdict}`,
    `What changed: ${tick.symbol} price moved ${pctFmt(tick.changePct)} (alert threshold ${tick.threshold}%)`,
    `Old: ${money(Number(oldRef.value))} at ${utcMinute(oldRef.ts)} (${oldLabel})`,
    `New: ${money(tick.price)} at ${utcMinute(newTs)}`,
  ];
  if (tick.verdict === "VERIFIED") {
    lines.push(`Check: VERIFIED: two Telegraph miners agree within ${tick.spreadPct.toFixed(2)}% (limit ${tick.maxSpread}%)`);
  } else if (tick.verdict === "DISPUTED") {
    lines.push(`Check: DISPUTED: the two miners differ by ${tick.spreadPct.toFixed(2)}% (limit ${tick.maxSpread}%); reference not updated`);
  } else {
    lines.push("Check: UNVERIFIED: no second miner answered; reference not updated");
  }
  if (tick.primary?.receipt) {
    const r = tick.primary.receipt;
    lines.push(`Miner 1: ${r.miner_name} (#${r.miner_id}) ${money(tick.price)} · ${costFmt(r.cost_usd)} · receipt ${r.receipt_hash} · epoch ${r.epoch_id}`);
  }
  if (tick.verifier?.receipt) {
    const r = tick.verifier.receipt;
    lines.push(`Miner 2: ${r.miner_name} (#${r.miner_id}) ${money(tick.verifierPrice)} · ${costFmt(r.cost_usd)} · receipt ${r.receipt_hash} · epoch ${r.epoch_id}`);
  }
  if (tick.verdict === "DISPUTED" && Math.sign(tick.changePct) * tick.verifierChangePct < tick.threshold) {
    lines.push(`Second miner sees ${pctFmt(tick.verifierChangePct)} vs the old value, which does not confirm the move: the first answer may be wrong.`);
  }
  if (tick.recovered) {
    lines.push(`Note: the first answer failed (${tick.recoveryReason}); recovered from miner #${tick.primary.receipt.miner_id}.`);
  }
  const paidWord = tick.paidCount === 1 ? "ask" : "asks";
  let total = `Total cost: ${costFmt(tick.totalCostUsd)} test USDC (${tick.paidCount} paid ${paidWord}) · Ethereum Sepolia testnet`;
  if (tick.failedPaidCount) total += ` · + ${tick.failedPaidCount} failed_paid ask(s), recorded in the ledger`;
  lines.push(total);
  lines.push(...proofLines(tick));
  return lines.join("\n");
}

function renderFailureLine(tick) {
  return `WATCH FAILED ${tick.symbol}: ${tick.reason || "no usable answer"} · ${tick.paidCount} paid ask(s) · testnet`;
}

function receiptHashes(tick) {
  const hashes = (tick.paidReceipts || []).map((r) => r.receipt_hash).filter(Boolean);
  return hashes.length ? hashes.join(", ") : "none";
}

function renderReleaseBlock(tick, includeTag = true) {
  const count = tick.released.length;
  const noun = count === 1 ? "alert" : "alerts";
  const quiet = tick.quietHours ? `${tick.quietHours} ${tick.timezone}` : "quiet hours";
  const lines = [];
  if (includeTag) lines.push("WATCH ALERT HELD");
  lines.push(`[TESTNET] Telegraph Purse watch · ${tick.symbol} · ${count} ${noun} held during quiet hours ${quiet}`);
  lines.push(Number.isFinite(tick.price)
    ? `Now: ${money(tick.price)} at ${utcMinute(tick.now)}`
    : `Now: no price this tick (${tick.status})`);
  tick.released.forEach((h, i) => {
    lines.push(`Held ${i + 1} of ${count} · raised ${utcMinute(h.ts)}`);
    lines.push(h.text);
  });
  return lines.join("\n");
}

/** The exact notification body for a woken tick: current notice first, then held releases. */
export function renderNotification(tick) {
  const parts = [];
  if (tick.status === "ALERT" && tick.notice === "SEND") parts.push(renderAlert(tick));
  if (tick.status === "FAILED" && tick.failStreak === 1 && !tick.quiet) parts.push(renderFailureLine(tick));
  if (tick.released?.length) parts.push(renderReleaseBlock(tick, false));
  return parts.join("\n\n");
}

/** Render the machine-tagged tick output. */
export function renderTick(tick, notifyLines = [], hermes = false) {
  const lines = [];
  const receipt = tick.primary?.receipt;
  if (tick.status === "BASELINE") {
    lines.push(`WATCH BASELINE ${tick.symbol} ${money(tick.price)} (${minerLabel(receipt)}) · ${costLine(tick)} · receipt ${receipt?.receipt_hash || "none"} · testnet`);
  } else if (tick.status === "NO_ALERT") {
    lines.push(`WATCH NO_ALERT ${tick.symbol} ${money(tick.price)}, ${pctFmt(tick.changePct)} vs reference ${money(Number(tick.oldReference.value))} (threshold ${tick.threshold}%) · ${costLine(tick)} · miner ${receipt?.miner_name || "miner"} #${receipt?.miner_id || "unknown"} · receipt ${receipt?.receipt_hash || "none"} · testnet`);
  } else if (tick.status === "REJECTED") {
    const r = receipt || {};
    const v = tick.verifier?.receipt || {};
    lines.push(`WATCH REJECTED ${tick.symbol}: ${minerLabel(r)} said ${money(tick.price)} (${pctFmt(tick.changePct)} vs reference ${money(Number(tick.oldReference.value))}), ${minerLabel(v)} says ${money(tick.verifierPrice)} (${pctFmt(tick.verifierChangePct)}, under the ${tick.threshold}% threshold); first answer rejected, reference unchanged, no alert · ${costLine(tick)} · receipts ${r.receipt_hash || "none"}, ${v.receipt_hash || "none"} · testnet`);
  } else if (tick.status === "ALERT" && tick.notice === "HOLD") {
    lines.push(`WATCH HELD ${tick.verdict} (quiet hours ${tick.quietHours} ${tick.timezone}; sent on the first tick after ${tick.quietHours.slice(6)})`);
    lines.push(renderAlert(tick));
  } else if (tick.status === "ALERT" && tick.notice === "COOLDOWN") {
    const last = tick.lastAlertBefore || {};
    lines.push(`WATCH COOLDOWN ${tick.verdict} ${tick.symbol} ${money(tick.price)}: last alert ${utcMinute(last.ts)} at ${money(Number(last.price))}, ${pctFmt(tick.sinceAlertPct)} since (needs ${tick.threshold}% inside the ${tick.cooldown}h cooldown) · no alert · ${costLine(tick)} · receipts ${receiptHashes(tick)} · testnet`);
  } else if (tick.status === "ALERT") {
    lines.push(`WATCH ALERT ${tick.verdict}`);
    lines.push(renderAlert(tick));
  } else {
    lines.push(renderFailureLine(tick));
    if (tick.status === "FAILED" && tick.failStreak === 1 && tick.quiet) lines.push(`Held for quiet hours ${tick.quietHours} ${tick.timezone}.`);
  }
  if (tick.stateWarning) lines.push(tick.stateWarning);
  if (tick.released?.length) lines.push(renderReleaseBlock(tick, true));
  lines.push(...notifyLines);
  if (hermes) lines.push(JSON.stringify({ wakeAgent: tick.wake }));
  return lines.join("\n");
}

/**
 * Send a finished alert/failure text to the requested notification targets.
 * Secrets come only from `env`; returned lines never contain a URL, token,
 * chat id or network error message.
 */
export async function notify(text, targets, { env = process.env, fetch = globalThis.fetch } = {}) {
  const lines = [];
  for (const target of targets) {
    if (target === "discord") {
      const url = env.PURSE_DISCORD_WEBHOOK_URL;
      if (!url) {
        lines.push("notify discord: skipped (PURSE_DISCORD_WEBHOOK_URL is not set)");
        continue;
      }
      if (!/^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\//.test(url)) {
        lines.push("notify discord: skipped (PURSE_DISCORD_WEBHOOK_URL is not a Discord webhook URL)");
        continue;
      }
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: text.slice(0, 1990), allowed_mentions: { parse: [] } }),
          signal: AbortSignal.timeout(10000),
        });
        lines.push(res.ok ? "notify discord: sent" : `notify discord: failed (HTTP ${res.status})`);
      } catch {
        lines.push("notify discord: failed (network error)");
      }
    } else if (target === "telegram") {
      const token = env.PURSE_TELEGRAM_BOT_TOKEN;
      const chatId = env.PURSE_TELEGRAM_CHAT_ID;
      if (!token) {
        lines.push("notify telegram: skipped (PURSE_TELEGRAM_BOT_TOKEN is not set)");
        continue;
      }
      if (!chatId) {
        lines.push("notify telegram: skipped (PURSE_TELEGRAM_CHAT_ID is not set)");
        continue;
      }
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
          signal: AbortSignal.timeout(10000),
        });
        lines.push(res.ok ? "notify telegram: sent" : `notify telegram: failed (HTTP ${res.status})`);
      } catch {
        lines.push("notify telegram: failed (network error)");
      }
    }
  }
  return lines;
}

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** Render an offline ledger spend report, including zero-spend UTC days. */
export function renderReport(entries, { days = 7, now = new Date(), ledgerPath = "", caps = {}, watch = {} } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const todayUtc = Date.parse(`${dayKey(nowMs)}T00:00:00Z`);
  const startMs = todayUtc - (days - 1) * 86400_000;
  const endMs = Math.min(todayUtc + 86400_000 - 1, nowMs);
  const rows = entries
    .filter((e) => {
      const t = Date.parse(e.ts);
      return Number.isFinite(t) && t >= startMs && t <= endMs;
    })
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));

  const lines = [
    "# Telegraph Purse spend report [TESTNET: Ethereum Sepolia test USDC]",
    `Ledger: ${ledgerPath}`,
    `Window: ${dayKey(startMs)} through ${dayKey(todayUtc)} UTC (${days} day${days === 1 ? "" : "s"})`,
    "",
    "| Day | Paid | Failed-paid | Blocked | Spend $ | Watcher $ |",
    "|---|---:|---:|---:|---:|---:|",
  ];

  const totals = { paid: 0, failedPaid: 0, blocked: 0, spend: 0, watcher: 0 };
  for (let d = 0; d < days; d++) {
    const day = dayKey(startMs + d * 86400_000);
    const es = rows.filter((e) => e.ts.startsWith(day));
    const paid = es.filter((e) => e.status === "paid").length;
    const failedPaid = es.filter((e) => e.status === "failed_paid").length;
    const blocked = es.filter((e) => e.status === "blocked").length;
    const spend = es.filter((e) => e.status === "paid" || e.status === "failed_paid").reduce((s, e) => s + (Number(e.cost_usd) || 0), 0);
    const watcher = es.filter((e) => (e.status === "paid" || e.status === "failed_paid") && String(e.why || "").startsWith("Watcher:"))
      .reduce((s, e) => s + (Number(e.cost_usd) || 0), 0);
    totals.paid += paid;
    totals.failedPaid += failedPaid;
    totals.blocked += blocked;
    totals.spend += spend;
    totals.watcher += watcher;
    lines.push(`| ${day} | ${paid} | ${failedPaid} | ${blocked} | ${spend.toFixed(2)} | ${watcher.toFixed(2)} |`);
  }
  lines.push(`| Totals | ${totals.paid} | ${totals.failedPaid} | ${totals.blocked} | ${totals.spend.toFixed(2)} | ${totals.watcher.toFixed(2)} |`);

  const paidRows = rows.filter((e) => e.status === "paid");
  const byIntent = new Map();
  for (const e of paidRows) {
    const k = e.intent || "auto";
    if (!byIntent.has(k)) byIntent.set(k, { calls: 0, usd: 0, duration: 0 });
    const b = byIntent.get(k);
    b.calls++;
    b.usd += Number(e.cost_usd) || 0;
    b.duration += Number(e.duration_ms) || 0;
  }
  lines.push("", "By intent (paid):");
  if (!byIntent.size) lines.push("- none");
  for (const [intent, b] of [...byIntent.entries()].sort()) {
    lines.push(`- ${intent}: ${b.calls} call${b.calls === 1 ? "" : "s"}, $${b.usd.toFixed(2)}, avg ${Math.round(b.duration / b.calls)} ms`);
  }

  const watcherRows = rows.filter((e) => (e.status === "paid" || e.status === "failed_paid") && String(e.why || "").startsWith("Watcher:"));
  const watcherUsd = watcherRows.reduce((s, e) => s + (Number(e.cost_usd) || 0), 0);
  const verifyCount = watcherRows.filter((e) => String(e.why || "").includes("second-opinion")).length;
  const recoveryCount = watcherRows.filter((e) => String(e.why || "").includes("recover")).length;
  lines.push(`Watcher: ${watcherRows.length} paid ask${watcherRows.length === 1 ? "" : "s"}, $${watcherUsd.toFixed(2)}; ${verifyCount} verify, ${recoveryCount} recovery`);

  const watchEvents = Object.values(watch || {})
    .flatMap((w) => Array.isArray(w?.events) ? w.events : [])
    .filter((e) => {
      const t = Date.parse(e.ts);
      return Number.isFinite(t) && t >= startMs && t <= endMs;
    })
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  if (watchEvents.length) {
    const count = (kind) => watchEvents.filter((e) => e.kind === kind).length;
    const released = watchEvents.filter((e) => e.kind === "released").reduce((sum, e) => sum + (Number(e.count) || 1), 0);
    lines.push(`Watch notices: ${count("sent")} sent, ${count("held")} held, ${released} released, ${count("cooldown")} cooldown, ${count("rejected")} rejected`);
    for (const e of watchEvents.filter((e) => e.kind === "rejected")) {
      const receipts = (e.receipt_hashes || []).join(", ");
      lines.push(`- Rejected ${utcMinute(e.ts)}: miner ${e.miner_name} #${e.miner_id} said ${money(Number(e.price))} (${pctFmt(Number(e.change_pct))}), second miner ${e.verifier_miner_name} #${e.verifier_miner_id} said ${money(Number(e.verifier_price))} (${pctFmt(Number(e.verifier_change_pct))}); receipts ${receipts}`);
    }
  }

  const spendRows = entries.filter((e) => e.status === "paid" || e.status === "failed_paid");
  const today = dayKey(nowMs);
  const spentToday = spendRows.filter((e) => e.ts.startsWith(today)).reduce((s, e) => s + (Number(e.cost_usd) || 0), 0);
  const windowMinutes = Number(caps.windowMinutes) || 0;
  const windowMs = windowMinutes * 60_000;
  const spentWindow = spendRows.filter((e) => nowMs - Date.parse(e.ts) < windowMs).reduce((s, e) => s + (Number(e.cost_usd) || 0), 0);
  lines.push(`Caps: daily $${Number(caps.dailyCapUsd || 0).toFixed(2)}, spent today $${spentToday.toFixed(2)}; rolling $${Number(caps.windowCapUsd || 0).toFixed(2)} per ${windowMinutes} min, spent in window $${round6(spentWindow).toFixed(2)}`);
  return lines.join("\n");
}

function renderWatchPlan(opts) {
  return [
    "# Telegraph Purse price watch plan",
    "",
    "DRY RUN: no request was made, no wallet was loaded and no USDC was spent.",
    `Tick: buy CRYPTO_PRICE_USD for ${opts.symbol}, auto-routed, then compare with the reference in ${opts.state}.`,
    `Move threshold: ${opts.threshold}%; second-opinion spread limit: ${opts.maxSpread}%.`,
    `Recovery/verification candidates: ${opts.verifyMiners.join(", ")}.`,
    "Hard cap: at most 3 paid asks in this tick. Quiet ticks cost about $0.01; verified/disputed alerts cost about $0.02.",
    ...(opts.cooldown ? [`Cooldown: no repeated alert within ${opts.cooldown}h unless the price moves another ${opts.threshold}% from the last alert.`] : []),
    ...(opts.quietHours ? [`Quiet hours: ${opts.quietHours} ${opts.timezone}; alerts are held and released on the first tick after they end.`] : []),
    "A first answer the second miner does not confirm is rejected quietly.",
    "Every buy is still inside the purse's normal per-call, daily and rolling-window caps.",
  ].join("\n");
}

/**
 * The CLI itself. Returns the exit code so tests can drive it in-process:
 * 0 completed, 1 tick failed, 2 bad arguments. `--hermes` collapses failures to
 * 0 because cron needs the machine-readable final line.
 */
export async function cli(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`watcher: ${e.message}`);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (opts.dryRun) {
    console.log(renderWatchPlan(opts));
    return 0;
  }

  if (opts.report) {
    const [{ readAll }, { config }] = await Promise.all([import("../dist/ledger.js"), import("../dist/config.js")]);
    const watchState = loadState(opts.state).state.watches;
    console.log(renderReport(readAll(), {
      days: opts.days,
      now: new Date(),
      ledgerPath: config.ledgerPath,
      caps: { dailyCapUsd: config.dailyCapUsd, windowCapUsd: config.windowCapUsd, windowMinutes: config.windowMinutes },
      watch: watchState,
    }));
    return 0;
  }

  // Only now, on a real tick, are the purse and wallet loaded. config.js runs
  // dotenv first, so notification secrets are available after this import too.
  const purse = await import("../dist/purse.js");
  const { config } = await import("../dist/config.js");
  const classify = (e) => {
    if (e instanceof purse.QuarantineError) return "quarantine";
    if (e instanceof purse.BudgetError) return "budget";
    if (e instanceof purse.PaidFailureError) return "paid_failure";
    return "failed";
  };
  const tick = await runTick(opts, { ask: purse.ask, classify, now: () => new Date(), nodeUrl: config.nodeUrl });

  let notifyLines = [];
  if (opts.webhook.length && tick.wake) {
    notifyLines = await notify(renderNotification(tick), opts.webhook, { env: process.env, fetch: globalThis.fetch });
  }
  console.log(renderTick(tick, notifyLines, opts.hermes));
  if (opts.hermes) return 0;
  return tick.status === "FAILED" ? 1 : 0;
}

// Run only when this file is the CLI entrypoint, never on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await cli(process.argv.slice(2));
}
