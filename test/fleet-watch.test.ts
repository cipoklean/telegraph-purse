import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The fleet engine must be safe to import: no purse import, no wallet and no
// request. Replace fetch before importing it; every tick below injects ask().
const networkCalls: string[] = [];
globalThis.fetch = ((input: any) => {
  networkCalls.push(String(input?.url ?? input));
  throw new Error("network access is not allowed in this test");
}) as typeof fetch;

const fleet = await import("../scripts/fleet-watch.js");

const dirs: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "purse-fleet-test-"));
  dirs.push(dir);
  return dir;
}
function writePack(dir: string, pack: any) {
  const file = path.join(dir, "pack.json");
  fs.writeFileSync(file, JSON.stringify({ state: path.join(dir, "state.json"), ...pack }));
  return file;
}
function readState(file: string) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const NOW = new Date("2026-12-01T12:00:00Z");

function paid(result: any, miner: string, name = "miner", receipt = "0xaaaa") {
  return {
    result,
    receipt: { miner_id: miner, miner_name: name, cost_usd: 0.01, receipt_hash: receipt, epoch_id: 90 },
  };
}

/** Scriptable ask fake: keys are "intent:miner", values are results or Error objects. */
function fakeAsk(script: Record<string, any>, calls: any[] = []) {
  return async (input: any) => {
    await Promise.resolve();
    calls.push(input);
    const v = script[`${input.intent}:${input.miner}`] ?? script[input.intent] ?? script["*"];
    if (v instanceof Error) throw v;
    if (v === undefined) throw new Error(`no scripted answer for ${input.intent} via ${input.miner}`);
    return typeof v === "function" ? v(input) : paid(v, input.miner, `name-${input.miner}`, `0x${input.miner}receipt`);
  };
}

function thresholdPack(dir: string, extraCheck: any = {}, extraPack: any = {}) {
  return writePack(dir, {
    name: "test-pack",
    label: "Test pack",
    quietHours: null,
    timezone: "UTC",
    cooldownHours: 0,
    maxBuysPerTick: 9,
    checks: [
      {
        id: "gas", type: "threshold", label: "gas price", intent: "GAS_PRICE_GENERAL",
        params: { chain: "ethereum" }, field: "gas_price_gwei", thresholdPct: 25, maxSpreadPct: 10,
        miners: ["m1", "m2"], ...extraCheck,
      },
    ],
    ...extraPack,
  });
}

const deps = (ask: any, now: Date = NOW) => ({ ask, now: () => now, nodeUrl: "https://node.example" });

test("importing the fleet engine makes no network call and loads no purse", () => {
  assert.deepEqual(networkCalls, []);
});

test("parseArgs requires --config and validates days", () => {
  assert.throws(() => fleet.parseArgs([]), /--config/);
  assert.throws(() => fleet.parseArgs(["--config", "x", "--days", "0"]), /--days/);
  const o = fleet.parseArgs(["--config=pack.json", "--hermes", "--days=30"]);
  assert.equal(o.config, "pack.json");
  assert.equal(o.hermes, true);
  assert.equal(o.days, 30);
});

test("loadPack rejects bad configs before money is involved", () => {
  const dir = tempDir();
  assert.throws(() => fleet.loadPack(path.join(dir, "missing.json")), /cannot read/);
  const bad = (pack: any, pattern: RegExp) => {
    const file = path.join(dir, `bad-${Math.random()}.json`);
    fs.writeFileSync(file, JSON.stringify(pack));
    assert.throws(() => fleet.loadPack(file), pattern);
  };
  bad({}, /name/);
  bad({ name: "x", checks: [] }, /checks/);
  bad({ name: "x", checks: [{ id: "a", type: "nonsense", intent: "I", params: {}, miners: ["1", "2"] }] }, /type/);
  bad({ name: "x", checks: [{ id: "a", type: "threshold", intent: "I", params: {}, field: "f", thresholdPct: 5, miners: ["1"] }] }, /at least two miners/);
  bad({ name: "x", checks: [{ id: "a", type: "threshold", intent: "I", params: {}, field: "f", miners: ["1", "2"] }] }, /thresholdPct/);
  bad({ name: "x", checks: [
    { id: "a", type: "bool", intent: "I", params: {}, field: "f", miners: ["1", "2"] },
    { id: "a", type: "bool", intent: "I", params: {}, field: "f", miners: ["1", "2"] },
  ] }, /duplicate/);
});

test("first threshold reading is a quiet baseline with one buy", async () => {
  const dir = tempDir();
  const config = thresholdPack(dir);
  const pack = fleet.loadPack(config);
  const calls: any[] = [];
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk({ "GAS_PRICE_GENERAL": { gas_price_gwei: 10 } }, calls)));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(tick.wake, false);
  assert.equal(calls.length, 1);
  const state = readState(pack.state);
  assert.equal(state.checks.gas.reference.value, 10);
  assert.equal(state.meta.spent_usd, 0.01);
});

test("a move under the threshold stays quiet and moves the reference", async () => {
  const dir = tempDir();
  const config = thresholdPack(dir);
  const pack = fleet.loadPack(config);
  const script: Record<string, any> = { "GAS_PRICE_GENERAL": { gas_price_gwei: 10 } };
  await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  script["GAS_PRICE_GENERAL"] = { gas_price_gwei: 11 }; // +10% < 25%
  const calls: any[] = [];
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script, calls)));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(calls.length, 1);
  assert.equal(readState(pack.state).checks.gas.reference.value, 11);
});

test("a corroborated threshold move alerts and moves the reference", async () => {
  const dir = tempDir();
  const config = thresholdPack(dir);
  const pack = fleet.loadPack(config);
  await fleet.runTick(pack, {}, deps(fakeAsk({ "GAS_PRICE_GENERAL": { gas_price_gwei: 10 } })));
  const calls: any[] = [];
  const script = {
    "GAS_PRICE_GENERAL:m1": { gas_price_gwei: 13.2 }, // rotation: m2 primary this time — see below
    "GAS_PRICE_GENERAL:m2": { gas_price_gwei: 13 },
    "GAS_PRICE_GENERAL": { gas_price_gwei: 13 },
  };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script, calls)));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.wake, true);
  assert.equal(tick.alerts.length, 1);
  assert.equal(tick.alerts[0].verdict.kind, "VERIFIED");
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].miner, calls[1].miner);
  assert.equal(readState(pack.state).checks.gas.reference.value, 13);
});

test("an uncorroborated spike is rejected, logged with both receipts and never alerts", async () => {
  const dir = tempDir();
  const config = thresholdPack(dir);
  const pack = fleet.loadPack(config);
  await fleet.runTick(pack, {}, deps(fakeAsk({ "GAS_PRICE_GENERAL": { gas_price_gwei: 10 } })));
  const script = {
    "GAS_PRICE_GENERAL:m2": { gas_price_gwei: 90 }, // primary (rotation index 1)
    "GAS_PRICE_GENERAL:m1": { gas_price_gwei: 10.1 }, // verifier sees nothing
  };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(tick.wake, false);
  assert.equal(tick.rejected.length, 1);
  const events = readState(pack.state).checks.gas.events;
  const rejected = events.find((e: any) => e.kind === "rejected");
  assert.ok(rejected, "rejection is logged");
  assert.equal(rejected.receipt_hashes.length, 2);
  // The reference must not follow the bad print.
  assert.equal(readState(pack.state).checks.gas.reference.value, 10);
  // Both asks were paid for even though nothing alerted.
  assert.equal(tick.totalCostUsd, 0.02);
});

test("bool check: first bad reading corroborated alerts; steady bad state does not repeat", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "certs", label: "certs",
    checks: [{
      id: "cert", type: "bool", label: "example cert", intent: "SSL_VERIFICATION_CERT",
      params: { host: "expired.badssl.com" }, field: "certificate_valid", badWhen: false, miners: ["c1", "c2"],
    }],
  });
  const pack = fleet.loadPack(config);
  const script = { "SSL_VERIFICATION_CERT": { certificate_valid: false } };
  const first = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(first.status, "ALERT");
  assert.equal(first.alerts[0].verdict.kind, "VERIFIED");
  // Same bad state on the next tick: no repeat alert, one quiet buy.
  const calls: any[] = [];
  const second = await fleet.runTick(pack, {}, deps(fakeAsk(script, calls)));
  assert.equal(second.status, "NO_ALERT");
  assert.equal(calls.length, 1);
});

test("bool check: a verifier that disagrees rejects the finding", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "certs", label: "certs",
    checks: [{
      id: "cert", type: "bool", label: "example cert", intent: "SSL_VERIFICATION_CERT",
      params: { host: "expired.badssl.com" }, field: "certificate_valid", badWhen: false, miners: ["c1", "c2"],
    }],
  });
  const pack = fleet.loadPack(config);
  const script = {
    "SSL_VERIFICATION_CERT:c1": { certificate_valid: false },
    "SSL_VERIFICATION_CERT:c2": { certificate_valid: true },
  };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(tick.rejected.length, 1);
});

test("decrease check: validator balance drop corroborated by a second miner alerts once", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "validators", label: "validators",
    checks: [{
      id: "val", type: "decrease", label: "validator balance", intent: "VALIDATOR_PERFORMANCE_VERIFY_GENERAL",
      params: { validator_index: 1 }, field: "effective_balance", miners: ["v1", "v2"], maxSpreadPct: 1,
    }],
  });
  const pack = fleet.loadPack(config);
  await fleet.runTick(pack, {}, deps(fakeAsk({ "VALIDATOR_PERFORMANCE_VERIFY_GENERAL": { effective_balance: 32000000000 } })));
  const script = { "VALIDATOR_PERFORMANCE_VERIFY_GENERAL": { effective_balance: 31000000000 } };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.alerts[0].verdict.kind, "VERIFIED");
  // Reference moved down, so the same reading does not alert again.
  const second = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(second.status, "NO_ALERT");
});

test("decrease check with badBelow reports an already-hurt target on the first tick", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "validators", label: "validators",
    checks: [{
      id: "val", type: "decrease", label: "validator balance", intent: "VALIDATOR_PERFORMANCE_VERIFY_GENERAL",
      params: { validator_index: 999 }, field: "effective_balance", badBelow: 32000000000, miners: ["v1", "v2"],
    }],
  });
  const pack = fleet.loadPack(config);
  const script = { "VALIDATOR_PERFORMANCE_VERIFY_GENERAL": { effective_balance: 0 } };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.alerts[0].verdict.kind, "VERIFIED");
});

test("decrease check: a junk primary that the verifier cannot confirm is rejected", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "validators", label: "validators",
    checks: [{
      id: "val", type: "decrease", label: "validator balance", intent: "VALIDATOR_PERFORMANCE_VERIFY_GENERAL",
      params: { validator_index: 1 }, field: "effective_balance", miners: ["v1", "v2"],
    }],
  });
  const pack = fleet.loadPack(config);
  await fleet.runTick(pack, {}, deps(fakeAsk({ "VALIDATOR_PERFORMANCE_VERIFY_GENERAL": { effective_balance: 32000000000 } })));
  const script = {
    "VALIDATOR_PERFORMANCE_VERIFY_GENERAL:v2": { effective_balance: 100 }, // junk print, rotation primary
    "VALIDATOR_PERFORMANCE_VERIFY_GENERAL:v1": { effective_balance: 32000000000 }, // verifier disagrees
  };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(tick.rejected.length, 1);
  assert.equal(readState(pack.state).checks.val.reference.value, 32000000000);
});

test("sla check: non-compliance corroborated alerts, compliant stays quiet", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "sla", label: "sla",
    checks: [{
      id: "sla-stripe", type: "sla", label: "stripe sla", intent: "SLA_COMPLIANCE_GENERAL",
      params: { service: "stripe.com", period: "30d" }, miners: ["s1", "s2"],
    }],
  });
  const pack = fleet.loadPack(config);
  const ok = { "SLA_COMPLIANCE_GENERAL": { uptime_pct: 100, sla_target_pct: 99.9, compliant: true } };
  const quiet = await fleet.runTick(pack, {}, deps(fakeAsk(ok)));
  assert.equal(quiet.status, "NO_ALERT");
  const bad = { "SLA_COMPLIANCE_GENERAL": { uptime_pct: 99.1, sla_target_pct: 99.9, compliant: false } };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(bad)));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.alerts[0].verdict.kind, "VERIFIED");
});

test("sweep check scores ground truth and consensus without alerting", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "rpc", label: "rpc",
    checks: [{
      id: "sweep-tx", type: "sweep", label: "first tx lookup", intent: "ONCHAIN_TX_LOOKUP_GENERAL",
      params: { tx_hash: "0xabc", chain: "ethereum" }, field: "block_number", perTick: 2,
      expect: { block_number: 46147 }, miners: ["r1", "r2"],
    }],
  });
  const pack = fleet.loadPack(config);
  const script = {
    "ONCHAIN_TX_LOOKUP_GENERAL:r1": { block_number: 46147, status: "success" },
    "ONCHAIN_TX_LOOKUP_GENERAL:r2": { block_number: 99999, status: "success" },
  };
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(tick.wake, false);
  const cs = readState(pack.state).checks["sweep-tx"];
  assert.equal(cs.miners.r1.expect_hits, 1);
  assert.equal(cs.miners.r2.expect_hits, 0);
  assert.equal(cs.miners.r1.expect_checks, 1);
});

test("the tick buy cap skips later checks", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "caps", label: "caps", maxBuysPerTick: 1,
    checks: [
      { id: "one", type: "bool", intent: "I1", params: {}, field: "ok", badWhen: false, miners: ["a", "b"], label: "first" },
      { id: "two", type: "bool", intent: "I2", params: {}, field: "ok", badWhen: false, miners: ["a", "b"], label: "second" },
    ],
  });
  const pack = fleet.loadPack(config);
  const calls: any[] = [];
  const tick = await fleet.runTick(pack, {}, deps(fakeAsk({ "I1": { ok: true }, "I2": { ok: true } }, calls)));
  assert.equal(calls.length, 1);
  assert.deepEqual(tick.skipped, ["two"]);
});

test("quiet hours hold corroborated alerts and the morning tick releases them", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "quiet", label: "quiet", quietHours: "23:00-07:00", timezone: "UTC",
    checks: [{
      id: "cert", type: "bool", intent: "SSL", params: { host: "x" }, field: "certificate_valid", badWhen: false, miners: ["c1", "c2"], label: "cert",
    }],
  });
  const pack = fleet.loadPack(config);
  const night = new Date("2026-12-01T23:30:00Z");
  const bad = { "SSL": { certificate_valid: false } };
  const held = await fleet.runTick(pack, {}, deps(fakeAsk(bad), night));
  assert.equal(held.status, "HELD");
  assert.equal(held.wake, false);
  // A quiet morning tick with no new alert still releases the held one.
  const morning = new Date("2026-12-02T07:30:00Z");
  const calls: any[] = [];
  const released = await fleet.runTick(pack, {}, deps(fakeAsk(bad, calls), morning));
  assert.equal(released.released.length, 1);
  assert.equal(released.wake, true);
  assert.equal(released.status, "NO_ALERT");
});

test("cooldown suppresses repeat alerts inside the window", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "cool", label: "cool", cooldownHours: 6,
    checks: [{
      id: "cert", type: "bool", intent: "SSL", params: { host: "x" }, field: "certificate_valid", badWhen: false, miners: ["c1", "c2"], label: "cert",
    }],
  });
  const pack = fleet.loadPack(config);
  const bad = { "SSL": { certificate_valid: false } };
  const good = { "SSL": { certificate_valid: true } };
  const first = await fleet.runTick(pack, {}, deps(fakeAsk(bad), new Date("2026-12-01T12:00:00Z")));
  assert.equal(first.status, "ALERT");
  // Flap back to good then bad again within the cooldown window: no second alert.
  await fleet.runTick(pack, {}, deps(fakeAsk(good), new Date("2026-12-01T13:00:00Z")));
  const again = await fleet.runTick(pack, {}, deps(fakeAsk(bad), new Date("2026-12-01T14:00:00Z")));
  assert.equal(again.status, "NO_ALERT");
  const events = readState(pack.state).checks.cert.events;
  assert.ok(events.some((e: any) => e.kind === "cooldown"));
});

test("a tick where every watched check fails wakes once then stays quiet", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "fail", label: "fail",
    checks: [{
      id: "cert", type: "bool", intent: "SSL", params: { host: "x" }, field: "certificate_valid", badWhen: false, miners: ["c1", "c2"], label: "cert",
    }],
  });
  const pack = fleet.loadPack(config);
  const script = { "SSL": new Error("HTTP 503: no compatible miner") };
  const first = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(first.status, "FAILED");
  assert.equal(first.wake, true);
  const second = await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  assert.equal(second.status, "FAILED");
  assert.equal(second.wake, false);
});

test("renderReport summarises per-miner quality and events", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "rpc", label: "rpc",
    checks: [{
      id: "sweep-tx", type: "sweep", label: "first tx lookup", intent: "ONCHAIN_TX_LOOKUP_GENERAL",
      params: { tx_hash: "0xabc", chain: "ethereum" }, field: "block_number", perTick: 2,
      expect: { block_number: 46147 }, miners: ["r1", "r2"],
    }],
  });
  const pack = fleet.loadPack(config);
  const script = {
    "ONCHAIN_TX_LOOKUP_GENERAL:r1": { block_number: 46147 },
    "ONCHAIN_TX_LOOKUP_GENERAL:r2": { block_number: 46147 },
  };
  await fleet.runTick(pack, {}, deps(fakeAsk(script)));
  const state = readState(pack.state);
  const text = fleet.renderReport(state, { pack, ledgerEntries: [], days: 7, now: NOW });
  assert.match(text, /first tx lookup/);
  assert.match(text, /\| r1 \| 1 \| 1 \|/);
  assert.match(text, /testnet/);
});

test("rotation spreads primary asks across the miner list", async () => {
  const dir = tempDir();
  const config = writePack(dir, {
    name: "rot", label: "rot",
    checks: [{
      id: "cert", type: "bool", intent: "SSL", params: { host: "x" }, field: "certificate_valid", badWhen: false, miners: ["c1", "c2", "c3"], label: "cert",
    }],
  });
  const pack = fleet.loadPack(config);
  const good = { "SSL": { certificate_valid: true } };
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    const calls: any[] = [];
    await fleet.runTick(pack, {}, deps(fakeAsk(good, calls), new Date(NOW.getTime() + i * 3600_000)));
    seen.push(calls[0].miner);
  }
  assert.deepEqual(seen, ["c1", "c2", "c3"]);
});

test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
