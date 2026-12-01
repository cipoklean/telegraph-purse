#!/usr/bin/env node
/**
 * Fleet watch: one bounded, config-driven tick over many small checks.
 *
 * The price watch (scripts/watcher.js) tracks one number. This engine tracks a
 * pack of independent checks defined in one JSON file: certificate validity,
 * SLA compliance, validator balances, gas prices and consistency sweeps that
 * ask several providers the same question. Each check buys through the purse,
 * so every answer costs about $0.01 of test USDC inside the purse's normal
 * caps, and every alert-worthy change is corroborated by a second miner
 * before anyone is woken up.
 *
 * Importing this file buys nothing and loads no wallet. The purse is imported
 * inside the CLI only after argument parsing, and only for a real tick.
 *
 *   node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --dry-run
 *   node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json
 *   node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --report
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inQuietHours, notify, clean, safeId, safeEpoch } from "./watcher.js";

export const DEFAULTS = {
  config: null,
  hermes: false,
  report: false,
  days: 7,
  dryRun: false,
  help: false,
};

const STATE_VERSION = 1;
const MAX_EVENTS = 60;
const MAX_HELD = 8;
const MAX_OBSERVATIONS = 200;

const boardOf = (cs) => (cs.miners = cs.miners && Object.getPrototypeOf(cs.miners) === null ? cs.miners : Object.assign(Object.create(null), cs.miners || {}));

export const USAGE = `Telegraph Purse fleet watch: one opt-in testnet tick over a pack of checks.

Usage:
  node scripts/fleet-watch.js --config <pack.json> [options]

Options:
  --config <path>        Pack configuration JSON (required). Defines checks, miners,
                         thresholds, quiet hours, cooldown and the state file.
  --hermes               Print {"wakeAgent":true|false} as the final line and always exit 0
  --report [--days N]    Offline spend and provider-quality report; N is 1..90 (default: 7)
  --dry-run              Print the plan. No dist import, no request, no wallet, no spend.
  --help, -h             Show this help and exit.
  --flag=value           Any value flag also accepts the = form.

Every ask pays about $0.01 in Telegraph test USDC on Ethereum Sepolia and is
inside the purse's normal per-call, daily and rolling-window caps. Exit codes:
0 tick/report/help/dry-run completed, 1 tick failed, 2 bad arguments. With
--hermes, even a failed tick exits 0 so cron can read the machine line.
`;

const CHECK_TYPES = new Set(["threshold", "decrease", "bool", "sla", "sweep"]);

/** Parse CLI arguments. Every bad argument throws before a wallet, request or report load. */
export function parseArgs(args) {
  const opts = { ...DEFAULTS };
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    const eq = raw.indexOf("=");
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;
    if (["--hermes", "--report", "--dry-run", "--help", "-h"].includes(name)) {
      const key = { "--hermes": "hermes", "--report": "report", "--dry-run": "dryRun", "--help": "help", "-h": "help" }[name];
      opts[key] = true;
      continue;
    }
    if (name === "--config" || name === "--days") {
      const value = inline !== undefined ? inline : args[++i];
      if (value === undefined) throw new Error(`${name} needs a value`);
      if (name === "--config") opts.config = value;
      else {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 90) throw new Error(`--days needs an integer 1..90, got ${value}`);
        opts.days = n;
      }
      continue;
    }
    throw new Error(`unknown option: ${name}`);
  }
  if (!opts.help && !opts.config) throw new Error("--config <pack.json> is required");
  return opts;
}

function expandHome(p) {
  return p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

/** Load and validate a pack configuration. Throws on anything ambiguous before money is involved. */
export function loadPack(configPath) {
  const file = expandHome(configPath);
  let pack;
  try {
    pack = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`cannot read pack config ${file}: ${e.message}`, { cause: e });
  }
  if (!pack.name || typeof pack.name !== "string") throw new Error("pack config needs a string name");
  if (!Array.isArray(pack.checks) || !pack.checks.length) throw new Error("pack config needs a non-empty checks array");
  const ids = new Set();
  for (const c of pack.checks) {
    if (!c.id || typeof c.id !== "string") throw new Error("every check needs a string id");
    if (ids.has(c.id)) throw new Error(`duplicate check id ${c.id}`);
    ids.add(c.id);
    if (!CHECK_TYPES.has(c.type)) throw new Error(`check ${c.id}: type must be one of ${[...CHECK_TYPES].join(", ")}, got ${c.type}`);
    if (!c.intent) throw new Error(`check ${c.id}: missing intent`);
    if (!c.params || typeof c.params !== "object") throw new Error(`check ${c.id}: missing params object`);
    if (!Array.isArray(c.miners) || c.miners.length < 1) throw new Error(`check ${c.id}: miners needs at least one miner id`);
    if (c.type !== "sweep" && c.miners.length < 2) throw new Error(`check ${c.id}: needs at least two miners so a second opinion is independent`);
    if (c.type !== "sweep" && !c.field && c.type !== "sla") throw new Error(`check ${c.id}: missing result field`);
    if ((c.type === "threshold") && !(Number(c.thresholdPct) > 0)) throw new Error(`check ${c.id}: threshold checks need a positive thresholdPct`);
    if (c.type === "sweep" && !(Number(c.perTick) >= 1)) c.perTick = Math.min(2, c.miners.length);
  }
  return {
    name: pack.name,
    label: pack.label || pack.name,
    state: expandHome(pack.state || path.join(os.homedir(), ".telegraph-purse", `fleet-${pack.name}-state.json`)),
    quietHours: pack.quietHours || null,
    timezone: pack.timezone || "UTC",
    cooldownHours: Number(pack.cooldownHours || 0),
    maxBuysPerTick: Math.min(Number(pack.maxBuysPerTick || 9), 12),
    checks: pack.checks,
    why: pack.why || `fleet watch tick for ${pack.name}`,
  };
}

function loadState(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    if (state && state.version === STATE_VERSION) return { state, warning: null };
    return { state: freshState(), warning: `state file ${file} had an unknown version; starting fresh` };
  } catch {
    return { state: freshState(), warning: null };
  }
}

function freshState() {
  return { version: STATE_VERSION, checks: {}, held: [], meta: { ticks: 0, spent_usd: 0 } };
}

function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, file);
}

function pushRing(arr, item, max) {
  arr.push(item);
  while (arr.length > max) arr.shift();
}

const pct = (a, b) => ((a - b) / b) * 100;
const round2 = (n) => Math.round(n * 100) / 100;
/** Human units for alert lines: effective_balance is clearer as 32 ETH than 32000000000 gwei. */
function fmtValue(check, value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "number") return String(value);
  const scale = Number(check?.displayScale || 1);
  const unit = check?.displayUnit ? ` ${check.displayUnit}` : "";
  const scaled = value / scale;
  const text = Math.abs(scaled) >= 1000 ? scaled.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(round2(scaled));
  return text + unit;
}

/** Pick the miner for this attempt: round-robin across the check's miner list. */
function rotationMiner(check, checkState, offset = 0) {
  const miners = check.miners.map(String);
  const idx = ((checkState.rotation || 0) + offset) % miners.length;
  return miners[idx];
}

function extract(result, field) {
  if (!result || typeof result !== "object") return undefined;
  return result[field];
}

/**
 * Run one bounded tick over the pack. `deps` is injectable for tests:
 * { ask, now, nodeUrl } — importing this module never buys anything by itself.
 */
export async function runTick(pack, opts, deps) {
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const iso = new Date(nowMs).toISOString();
  const quiet = inQuietHours(nowMs, pack.quietHours, pack.timezone);

  const loaded = loadState(pack.state);
  const state = loaded.state;
  const held = Array.isArray(state.held) ? state.held : (state.held = []);

  const tick = {
    pack: pack.name,
    label: pack.label,
    now: iso,
    quiet,
    status: "NO_ALERT",
    checks: [],
    alerts: [],
    rejected: [],
    skipped: [],
    released: [],
    totalCostUsd: 0,
    paidCount: 0,
    failedPaidCount: 0,
    buys: 0,
    wake: false,
    stateWarning: loaded.warning,
    fatal: null,
  };

  const recordEvent = (checkId, event) => {
    const cs = (state.checks[checkId] = state.checks[checkId] || {});
    cs.events = cs.events || [];
    pushRing(cs.events, { ts: iso, ...event }, MAX_EVENTS);
  };

  const spend = (receipt) => {
    if (receipt?.cost_usd) {
      tick.totalCostUsd += receipt.cost_usd;
      tick.paidCount++;
    }
  };

  /** One paid ask through the injected purse, never more than maxBuysPerTick. */
  const buy = async (check, miner, role) => {
    tick.buys++;
    const t0 = Date.now();
    try {
      const a = await deps.ask({
        intent: check.intent,
        params: check.params,
        miner,
        why: `${pack.why}: ${check.label || check.id} (${role})`,
      });
      spend(a.receipt);
      return {
        ok: true, role, miner_id: safeId(a.receipt.miner_id || miner) || "unknown", miner_name: clean(a.receipt.miner_name || ""),
        cost_usd: a.receipt.cost_usd, receipt_hash: safeId(a.receipt.receipt_hash), epoch_id: safeEpoch(a.receipt.epoch_id),
        result: a.result, ms: Date.now() - t0,
      };
    } catch (e) {
      const msg = String(e?.message || e);
      const paid = /\$\d/.test(msg) && /paid|settled/i.test(msg);
      if (paid) {
        tick.failedPaidCount++;
        // A paid failure still spent real money — the tick cost must count it.
        const m = msg.match(/\$(\d+(?:\.\d+)?)/);
        if (m) { tick.totalCostUsd += Number(m[1]); tick.paidCount++; }
      }
      return { ok: false, role, miner_id: safeId(miner) || "unknown", error: clean(msg, 220), ms: Date.now() - t0, paidFailure: paid };
    }
  };

  for (const check of pack.checks) {
    const cs = (state.checks[check.id] = state.checks[check.id] || {});
    const out = { id: check.id, type: check.type, label: check.label || check.id, status: "OK", events: [] };
    tick.checks.push(out);

    if (check.type === "sweep") {
      const perTick = Math.min(Number(check.perTick) || 2, check.miners.length);
      const miners = [];
      for (let k = 0; k < perTick; k++) miners.push(rotationMiner(check, cs, k));
      cs.rotation = ((cs.rotation || 0) + perTick) % check.miners.length;
      const observations = [];
      for (const m of miners) {
        if (tick.buys >= pack.maxBuysPerTick) { out.status = "SKIPPED"; tick.skipped.push(check.id); break; }
        const r = await buy(check, m, "sweep");
        const value = r.ok ? extract(r.result, check.field || "value") : undefined;
        const observation = {
          miner_id: r.miner_id, miner_name: r.miner_name, ok: r.ok, ms: r.ms,
          value: value === undefined ? null : value, cost_usd: r.cost_usd || 0,
          receipt_hash: r.receipt_hash || null, error: r.error || null,
        };
        // Ground-truth scoring when the pack knows the right answer.
        if (r.ok && check.expect) {
          const mismatches = Object.entries(check.expect).filter(([k, v]) => {
            const actual = r.result?.[k];
            return String(actual ?? "").toLowerCase() !== String(v).toLowerCase();
          });
          observation.expect_match = mismatches.length === 0;
          if (mismatches.length) observation.expect_mismatches = mismatches.map(([k, v]) => `${k}: expected ${v}, got ${r.result?.[k] ?? "missing"}`);
        }
        observations.push(observation);
        // Per-miner rolling scoreboard.
        const miners = boardOf(cs);
        const ms = (miners[observation.miner_id] = miners[observation.miner_id] || { asks: 0, answered: 0, expect_hits: 0, expect_checks: 0, deviations: 0, total_ms: 0, total_cost: 0 });
        ms.asks++;
        ms.total_cost = Math.round(((ms.total_cost || 0) + (observation.cost_usd || 0)) * 1e6) / 1e6;
        if (r.ok) { ms.answered++; ms.total_ms += r.ms; }
        if (observation.expect_match !== undefined) {
          ms.expect_checks++;
          if (observation.expect_match) ms.expect_hits++;
        }
      }
      if (observations.length) {
        const values = observations.filter((o) => o.ok && o.value !== null).map((o) => JSON.stringify(o.value));
        const counts = {};
        for (const v of values) counts[v] = (counts[v] || 0) + 1;
        const consensus = values.length ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0] : null;
        for (const o of observations) {
          if (o.ok && o.value !== null && consensus && consensus[1] > 1 && JSON.stringify(o.value) !== consensus[0]) {
            o.deviates = true;
            boardOf(cs)[o.miner_id].deviations++;
          }
        }
        cs.observations = cs.observations || [];
        pushRing(cs.observations, { ts: iso, results: observations.map((o) => ({ ...o, result: undefined })) }, MAX_OBSERVATIONS);
        recordEvent(check.id, { kind: "sweep", miners: observations.map((o) => o.miner_id), consensus: consensus ? consensus[0] : null });
        out.sweep = { observations, consensus: consensus ? JSON.parse(consensus[0]) : null };
      }
      continue;
    }

    // Watched checks: one primary ask, then a second opinion only when the reading is significant.
    if (tick.buys >= pack.maxBuysPerTick) { out.status = "SKIPPED"; tick.skipped.push(check.id); continue; }
    const primaryIdx = (cs.rotation || 0) % check.miners.length;
    const primaryMiner = String(check.miners[primaryIdx]);
    const primary = await buy(check, primaryMiner, "primary");
    cs.rotation = (primaryIdx + 1) % check.miners.length;
    // The second opinion is always the next miner after the primary, never the primary itself.
    const verifyMiner = String(check.miners[(primaryIdx + 1) % check.miners.length]);
    out.primary = primary;
    if (!primary.ok) {
      out.status = "FAILED";
      const fms = (boardOf(cs)[primary.miner_id] = boardOf(cs)[primary.miner_id] || { asks: 0, answered: 0, incomplete: 0, failed: 0, total_ms: 0, total_cost: 0 });
      fms.asks++;
      fms.failed = (fms.failed || 0) + 1;
      fms.total_cost = Math.round(((fms.total_cost || 0) + (primary.cost_usd || 0)) * 1e6) / 1e6;
      recordEvent(check.id, { kind: "error", miner_id: primaryMiner, error: primary.error });
      continue;
    }

    const evaluation = evaluateCheck(check, cs, primary, iso);
    out.reading = evaluation.reading;
    out.triggered = evaluation.triggered;
    // Per-miner answer quality for watched checks too: an assurance report that
    // only scores sweeps would miss the miners the alerts themselves rely on.
    const pms = (boardOf(cs)[primary.miner_id] = boardOf(cs)[primary.miner_id] || { asks: 0, answered: 0, incomplete: 0, failed: 0, total_ms: 0, total_cost: 0 });
    pms.asks++;
    pms.answered++;
    pms.total_ms += primary.ms || 0;
    pms.total_cost = Math.round(((pms.total_cost || 0) + (primary.cost_usd || 0)) * 1e6) / 1e6;
    if (!evaluation.reading || evaluation.reading.value == null) pms.incomplete++;
    cs.last = {
      ts: iso, value: evaluation.reading?.value ?? null, bad: evaluation.reading?.bad,
      miner_id: primary.miner_id, status: evaluation.triggered ? "triggered" : "quiet",
    };

    if (!evaluation.triggered) {
      // Quiet reading: the reference follows trusted data so drift stays measured.
      if (evaluation.updateReference) cs.reference = evaluation.reference;
      recordEvent(check.id, { kind: "quiet", miner_id: primary.miner_id, value: evaluation.reading?.value ?? null });
      continue;
    }

    // Significant reading: buy an independent second opinion from the next miner in rotation.
    if (tick.buys >= pack.maxBuysPerTick) {
      out.status = "TRIGGERED_UNVERIFIED";
      recordEvent(check.id, { kind: "unverified", miner_id: primary.miner_id, reason: "tick buy cap reached" });
      continue;
    }
    const verifier = await buy(check, verifyMiner, "verify");
    out.verifier = verifier;
    { // verifier answers count toward that miner's quality record too
      const vms = (boardOf(cs)[verifier.miner_id] = boardOf(cs)[verifier.miner_id] || { asks: 0, answered: 0, incomplete: 0, failed: 0, total_ms: 0, total_cost: 0 });
      vms.asks++;
      if (verifier.ok) { vms.answered++; } else { vms.failed = (vms.failed || 0) + 1; }
      vms.total_ms += verifier.ms || 0;
      vms.total_cost += verifier.cost_usd || 0;
    }
    if (!verifier.ok) {
      out.status = "TRIGGERED_UNVERIFIED";
      recordEvent(check.id, { kind: "unverified", miner_id: primary.miner_id, reason: `second opinion failed: ${verifier.error}` });
      continue;
    }

    const verdict = corroborate(check, cs, evaluation, primary, verifier);
    out.verdict = verdict.kind;
    if (verdict.kind === "REJECTED") {
      tick.rejected.push({ check, evaluation, primary, verifier, verdict });
      recordEvent(check.id, {
        kind: "rejected", miner_id: primary.miner_id, miner_name: primary.miner_name,
        verifier_miner_id: verifier.miner_id, verifier_miner_name: verifier.miner_name,
        value: evaluation.reading?.value ?? null, verifier_value: verdict.verifierValue ?? null,
        receipt_hashes: [primary.receipt_hash, verifier.receipt_hash].filter(Boolean),
      });
      continue;
    }

    // Confirmed: the reference moves to the corroborated reading, so the same
    // move cannot trigger again and the next change is measured from here.
    if (evaluation.reading && typeof evaluation.reading.value === "number") {
      cs.reference = { value: evaluation.reading.value, ts: iso, miner_id: primary.miner_id };
    }
    const alert = {
      check, evaluation, primary, verifier, verdict,
      key: `${check.id}`,
      lastAlert: cs.last_alert || null,
    };
    const cooldownMs = pack.cooldownHours * 3600_000;
    const lastTs = cs.last_alert ? Date.parse(cs.last_alert.ts) : NaN;
    if (cooldownMs > 0 && cs.last_alert && Number.isFinite(lastTs) && nowMs - lastTs < cooldownMs && !verdict.escalated) {
      out.verdict = "COOLDOWN";
      recordEvent(check.id, { kind: "cooldown", miner_id: primary.miner_id, value: evaluation.reading?.value ?? null });
      continue;
    }
    cs.last_alert = { ts: iso, value: evaluation.reading?.value ?? null, verdict: verdict.kind };
    tick.alerts.push(alert);
    recordEvent(check.id, {
      kind: quiet ? "held" : "sent", verdict: verdict.kind, miner_id: primary.miner_id,
      verifier_miner_id: verifier.miner_id, value: evaluation.reading?.value ?? null,
    });
  }

  // Quiet hours hold alerts; the first non-quiet tick releases them.
  if (tick.alerts.length) {
    if (quiet) {
      for (const a of tick.alerts) pushRing(held, { ts: iso, pack: pack.name, text: renderAlertLine(a) }, MAX_HELD);
      tick.status = "HELD";
    } else {
      tick.status = "ALERT";
    }
  }
  // A tick in which every watched check failed to get any answer is itself a
  // finding — the first one wakes the operator, repeats stay quiet.
  const watched = tick.checks.filter((c) => c.type !== "sweep" && c.status !== "SKIPPED");
  const allFailed = watched.length > 0 && watched.every((c) => c.status === "FAILED");
  const previousFailed = state.meta.last_tick?.status === "FAILED";
  if (allFailed && !tick.alerts.length) {
    tick.status = quiet ? "NO_ALERT" : "FAILED";
    if (!quiet && !previousFailed) tick.failureWake = true;
  }
  if (!quiet && held.length) {
    tick.released = [...held];
    held.length = 0;
    recordEvent("_pack", { kind: "released", count: tick.released.length });
  }

  tick.totalCostUsd = Math.round(tick.totalCostUsd * 1e6) / 1e6;
  state.meta.ticks = (state.meta.ticks || 0) + 1;
  state.meta.spent_usd = Math.round(((state.meta.spent_usd || 0) + tick.totalCostUsd) * 1e6) / 1e6;
  state.meta.last_tick = { ts: iso, status: tick.status, cost_usd: tick.totalCostUsd, buys: tick.buys };

  if (!opts.dryRunStateless) saveState(pack.state, state);
  tick.wake = tick.status === "ALERT" || tick.released.length > 0 || tick.failureWake === true;
  return tick;
}

/** Read the primary answer and decide whether it is significant enough to verify. */
export function evaluateCheck(check, cs, primary, iso) {
  const result = primary.result || {};
  if (check.type === "bool") {
    const value = extract(result, check.field);
    if (value === undefined) return { triggered: false, reading: null };
    const bad = value === (check.badWhen ?? false);
    const prior = cs.last?.value;
    // Alert on a bad state when it is new or flipped; recovery flips back quietly.
    const triggered = bad && prior !== value;
    return {
      triggered,
      reading: { value, bad },
      reference: cs.reference,
      updateReference: true,
    };
  }
  if (check.type === "sla") {
    const uptime = extract(result, "uptime_pct");
    const target = extract(result, "sla_target_pct");
    const compliant = extract(result, "compliant");
    if (uptime === undefined && compliant === undefined) return { triggered: false, reading: null };
    const bad = compliant === false || (typeof uptime === "number" && typeof target === "number" && uptime < target);
    const priorBad = cs.last?.bad;
    const triggered = bad && priorBad !== true;
    return {
      triggered,
      reading: { value: uptime ?? null, target: target ?? null, compliant: compliant ?? null, bad },
      updateReference: false,
    };
  }
  const raw = extract(result, check.field);
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return { triggered: false, reading: null };
  if (check.type === "decrease") {
    const ref = cs.reference?.value;
    if (!Number.isFinite(ref)) {
      // First reading becomes the baseline — unless the pack marks readings below
      // badBelow as bad on their own, in which case a watch deployed on an
      // already-hurt target reports the finding it was hired to catch.
      const initiallyBad = Number.isFinite(check.badBelow) && value < Number(check.badBelow);
      return {
        triggered: initiallyBad,
        initial: true,
        reading: { value, ref: null, bad: initiallyBad },
        reference: { value, ts: iso, miner_id: primary.miner_id },
        updateReference: true,
      };
    }
    const dropPct = -pct(value, ref);
    const minDrop = Number(check.minDropPct ?? 0);
    const triggered = value < ref && dropPct >= minDrop;
    return {
      triggered,
      reading: { value, ref, changePct: round2(pct(value, ref)) },
      // Increases and flat readings move the reference up; unconfirmed drops never do.
      reference: value >= ref ? { value, ts: iso, miner_id: primary.miner_id } : cs.reference,
      updateReference: value >= ref,
    };
  }
  // threshold
  const ref = cs.reference?.value;
  if (!Number.isFinite(ref)) {
    return {
      triggered: false,
      reading: { value, ref: null },
      reference: { value, ts: iso, miner_id: primary.miner_id },
      updateReference: true,
    };
  }
  const changePct = pct(value, ref);
  const triggered = Math.abs(changePct) >= Number(check.thresholdPct);
  return {
    triggered,
    reading: { value, ref, changePct: round2(changePct) },
    reference: { value, ts: iso, miner_id: primary.miner_id },
    updateReference: !triggered,
  };
}

/** Compare the trigger reading with the second opinion. Mirrors the price watch's REJECTED rule. */
export function corroborate(check, cs, evaluation, primary, verifier) {
  const r = verifier.result || {};
  if (check.type === "bool") {
    const v = extract(r, check.field);
    const bad = v === (check.badWhen ?? false);
    return bad
      ? { kind: "VERIFIED", verifierValue: v }
      : { kind: "REJECTED", verifierValue: v };
  }
  if (check.type === "sla") {
    const uptime = extract(r, "uptime_pct");
    const target = extract(r, "sla_target_pct");
    const compliant = extract(r, "compliant");
    const bad = compliant === false || (typeof uptime === "number" && typeof target === "number" && uptime < target);
    return bad
      ? { kind: "VERIFIED", verifierValue: uptime ?? null }
      : { kind: "REJECTED", verifierValue: uptime ?? null };
  }
  const raw = extract(r, check.field);
  const v = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(v)) return { kind: "REJECTED", verifierValue: null };
  if (check.type === "decrease") {
    const ref = evaluation.reading?.ref;
    let verifierDrop;
    if (Number.isFinite(ref)) {
      verifierDrop = v < ref && -pct(v, ref) >= Number(check.minDropPct ?? 0);
    } else {
      // Initial finding: no reference yet, so the second opinion corroborates
      // by also reading below the pack's badBelow line.
      verifierDrop = Number.isFinite(check.badBelow) && v < Number(check.badBelow);
    }
    if (!verifierDrop) return { kind: "REJECTED", verifierValue: v };
    const spread = v === evaluation.reading.value ? 0 : Math.abs(pct(v, evaluation.reading.value));
    return {
      kind: spread <= Number(check.maxSpreadPct ?? 1) ? "VERIFIED" : "DISPUTED",
      verifierValue: v, spread: round2(spread),
    };
  }
  // threshold: verifier must also see a threshold-sized move from the same reference.
  const ref = evaluation.reading?.ref;
  const verifierChange = Number.isFinite(ref) ? pct(v, ref) : 0;
  if (Math.abs(verifierChange) < Number(check.thresholdPct)) return { kind: "REJECTED", verifierValue: v, verifierChangePct: round2(verifierChange) };
  const spread = v === evaluation.reading.value ? 0 : Math.abs(pct(v, evaluation.reading.value));
  const escalated = Math.abs(verifierChange) >= 2 * Number(check.thresholdPct);
  return {
    kind: spread <= Number(check.maxSpreadPct ?? 1) ? "VERIFIED" : "DISPUTED",
    verifierValue: v, verifierChangePct: round2(verifierChange), spread: round2(spread), escalated,
  };
}

export function renderAlertLine(a) {
  const { check, evaluation, primary, verifier, verdict } = a;
  const r = evaluation.reading || {};
  const receipts = [primary.receipt_hash, verifier.receipt_hash].filter(Boolean).map((h) => h.slice(0, 14) + "…").join(", ");
  const miners = `${primary.miner_name || primary.miner_id} + ${verifier.miner_name || verifier.miner_id}`;
  if (check.type === "bool") {
    return `${check.label || check.id}: ${check.field} is ${r.value} — ${verdict.kind} by two miners (${miners}; receipts ${receipts})`;
  }
  if (check.type === "sla") {
    return `${check.label || check.id}: uptime ${r.value}% vs target ${r.target}% (compliant: ${r.compliant}) — ${verdict.kind} (${miners}; receipts ${receipts})`;
  }
  if (r.ref === null || r.ref === undefined) {
    // Initial finding: no reference yet, the reading itself is the news (e.g. below the badBelow floor).
    const floor = Number.isFinite(check.badBelow) ? ` — below the ${fmtValue(check, check.badBelow)} floor` : "";
    return `${check.label || check.id}: first reading ${fmtValue(check, r.value)}${floor} — ${verdict.kind} (${miners}; receipts ${receipts})`;
  }
  const direction = r.changePct > 0 ? "+" : "";
  return `${check.label || check.id}: ${fmtValue(check, r.ref)} → ${fmtValue(check, r.value)} (${direction}${r.changePct}%) — ${verdict.kind} (${miners}; receipts ${receipts})`;
}

export function renderNotification(tick) {
  const lines = [`${tick.label} — ${tick.now.slice(0, 16).replace("T", " ")} UTC`];
  if (tick.failureWake) lines.push("• every watched check failed to get an answer this tick — the network, the wallet or the pack needs a look");
  for (const a of tick.alerts) lines.push("• " + renderAlertLine(a));
  for (const h of tick.released) lines.push("• (held during quiet hours) " + h.text);
  lines.push(`cost this tick: $${tick.totalCostUsd.toFixed(2)} test USDC (${tick.paidCount} paid asks, Telegraph on Ethereum Sepolia)`);
  return lines.join("\n");
}

export function renderTick(tick, hermes = false) {
  const lines = [];
  if (tick.stateWarning) lines.push(`warning: ${tick.stateWarning}`);
  lines.push(`FLEET ${tick.status} — ${tick.label} at ${tick.now}`);
  for (const c of tick.checks) {
    if (c.type === "sweep" && c.sweep) {
      const parts = c.sweep.observations.map((o) => `${clean(o.miner_name || o.miner_id)}: ${o.ok ? clean(String(o.value ?? "incomplete"), 40) + (o.deviates ? " (deviates)" : "") + (o.expect_match === false ? " (wrong)" : "") : "no answer"}`);
      lines.push(`  sweep ${c.label}: ${parts.join(" | ")}`);
    } else if (c.status === "SKIPPED") {
      lines.push(`  ${c.label}: skipped (tick buy cap)`);
    } else if (c.reading) {
      lines.push(`  ${c.label}: ${JSON.stringify(c.reading.value ?? c.reading)}${c.verdict ? " — " + c.verdict : ""}${c.triggered ? "" : " (quiet)"}`);
    } else {
      lines.push(`  ${c.label}: ${c.status.toLowerCase()}`);
    }
  }
  lines.push(`spend: $${tick.totalCostUsd.toFixed(2)} in ${tick.buys} asks`);
  if (tick.wake) lines.push("", renderNotification(tick));
  if (hermes) lines.push(JSON.stringify({ wakeAgent: tick.wake }));
  return lines.join("\n");
}

/** Offline report: provider quality and spend from the state file, joined with the ledger. */
export function renderReport(state, { pack, ledgerEntries = [], days = 7, now = new Date() } = {}) {
  const lines = [];
  const cut = new Date(now.getTime() - days * 86400_000).toISOString();
  lines.push(`# ${pack.label} — fleet report (last ${days} days)`);
  lines.push("");
  lines.push(`ticks: ${state.meta.ticks || 0} · total recorded spend: $${(state.meta.spent_usd || 0).toFixed(2)} test USDC · last tick: ${state.meta.last_tick?.ts || "never"} (${state.meta.last_tick?.status || "—"})`);
  lines.push("");
  const receiptsInWindow = new Set(
    ledgerEntries.filter((e) => e.ts >= cut && (e.status === "paid" || e.status === "failed_paid")).map((e) => e.receipt_hash).filter(Boolean),
  );
  for (const [id, cs] of Object.entries(state.checks || {})) {
    if (id === "_pack") continue;
    const events = (cs.events || []).filter((e) => e.ts >= cut);
    const counts = {};
    for (const e of events) counts[e.kind] = (counts[e.kind] || 0) + 1;
    const checkDef = pack.checks.find((c) => c.id === id);
    lines.push(`## ${checkDef?.label || id}`);
    if (cs.miners) {
      lines.push("| miner | asks | answered | failed | incomplete | mean latency | ground truth | deviations | spend |");
      lines.push("|---|---|---|---|---|---|---|---|---|");
      for (const [miner, ms] of Object.entries(cs.miners)) {
        const mean = ms.answered ? Math.round(ms.total_ms / ms.answered) : 0;
        const truth = ms.expect_checks ? `${ms.expect_hits}/${ms.expect_checks}` : "—";
        lines.push(`| ${miner} | ${ms.asks} | ${ms.answered} | ${ms.failed || 0} | ${ms.incomplete || 0} | ${mean} ms | ${truth} | ${ms.deviations || 0} | $${(ms.total_cost || 0).toFixed(2)} |`);
      }
    }
    if (Object.keys(counts).length) lines.push(`events: ${Object.entries(counts).map(([k, v]) => `${k} ×${v}`).join(", ")}`);
    lines.push("");
  }
  if (receiptsInWindow.size) lines.push(`purse ledger rows in window: ${receiptsInWindow.size} paid receipts across all purse activity`);
  lines.push("Generated offline from the watch state file and the purse ledger. Every paid row above has a receipt verifiable in its epoch's settlement on Ethereum Sepolia (testnet).");
  return lines.join("\n");
}

export async function cli(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`fleet-watch: ${e.message}`);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  let pack;
  try {
    pack = loadPack(opts.config);
  } catch (e) {
    console.error(`fleet-watch: ${e.message}`);
    return 2;
  }
  if (opts.dryRun) {
    console.log(`pack: ${pack.label} (${pack.checks.length} checks, at most ${pack.maxBuysPerTick} paid asks per tick)`);
    for (const c of pack.checks) console.log(`  ${c.type.padEnd(9)} ${c.id}: ${c.intent} via miners ${c.miners.join(", ")}`);
    console.log(`state: ${pack.state} · quiet hours: ${pack.quietHours || "off"} (${pack.timezone}) · cooldown: ${pack.cooldownHours || 0}h`);
    console.log("dry run: no wallet loaded, no request sent, nothing bought");
    return 0;
  }
  if (opts.report) {
    const state = loadState(pack.state).state;
    let ledgerEntries = [];
    const ledgerPath = process.env.PURSE_LEDGER || path.join(os.homedir(), ".telegraph-purse", "h2-ledger.jsonl");
    try {
      ledgerEntries = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch { /* no ledger yet */ }
    console.log(renderReport(state, { pack, ledgerEntries, days: opts.days }));
    return 0;
  }

  const { ask } = await import("../dist/purse.js");
  const nodeUrl = process.env.NODE_URL || "";
  let tick;
  try {
    tick = await runTick(pack, opts, { ask, nodeUrl });
  } catch (e) {
    console.error(`fleet-watch: tick failed: ${e.message}`);
    if (opts.hermes) console.log(JSON.stringify({ wakeAgent: false }));
    return opts.hermes ? 0 : 1;
  }
  console.log(renderTick(tick, opts.hermes));
  if (tick.wake) {
    const text = renderNotification(tick);
    const targets = (process.env.PURSE_WEBHOOKS || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (targets.length) {
      try {
        await notify(text, targets);
      } catch (e) {
        console.error(`webhook failed (the alert is still in the state file): ${e.message}`);
      }
    }
  }
  return 0;
}

// Run only when this file is the CLI entrypoint, never on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await cli(process.argv.slice(2));
}
