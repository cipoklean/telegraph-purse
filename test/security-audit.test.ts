// Regression tests for the 2026-12-01 security audit. Everything is offline;
// the only real fetch in this file is to a test-owned 127.0.0.1 server.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { verifyMessage } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "purse-sec2-"));
const EMPTY_ENV = path.join(SCRATCH, "empty.env");
fs.writeFileSync(EMPTY_ENV, "");
const SYNTHETIC_KEY = ("0x" + "11".repeat(32)) as `0x${string}`;
const USDC = "0xcc194e1a843B658526D0D5C431f670028582Ae17";
const PAY_TO = "0x72a70e949362670bf8bcead24efc5b8f950aa08b";
const EVIL_PAY_TO = "0x1111111111111111111111111111111111111111";
const realFetch = globalThis.fetch;

process.env.DOTENV_CONFIG_PATH = EMPTY_ENV;
process.env.TELEGRAPH_EVM_PRIVATE_KEY = SYNTHETIC_KEY;
process.env.USDC_ADDRESS = USDC;
process.env.EVM_NETWORK = "eip155:11155111";
process.env.PURSE_LEDGER = path.join(SCRATCH, "ledger.jsonl");
process.env.PURSE_MAX_PER_CALL_USD = "0.05";
process.env.PURSE_DAILY_CAP_USD = "0.5";
process.env.PURSE_WINDOW_CAP_USD = "0";
process.env.PURSE_TIMEOUT_MS = "1000";
process.env.PURSE_ALLOWED_INTENTS = "";
process.env.PURSE_PIN_MINERS = "";
process.env.PURSE_QUARANTINE_FAILS = "0";
delete process.env.PURSE_ESCROW_PAYTO;

const NETWORK_CALLS: string[] = [];
globalThis.fetch = ((input: unknown) => {
  const url = String((input as { url?: string })?.url ?? input);
  NETWORK_CALLS.push(url);
  throw new Error(`network access during security tests is not allowed: ${url}`);
})

const purse = await import("../src/purse.js");
const { config } = await import("../src/config.js");
const ledger = await import("../src/ledger.js");
const { ensureEnvFile } = await import("../src/envfile.js");

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const json200 = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
const ASK = { intent: "CRYPTO_PRICE_USD", params: { symbol: "BTC" }, why: "security regression" };
const template = (amount = "10000", payTo = PAY_TO, network = "eip155:11155111", resource = "/v1/ask") =>
  `Telegraph Escrow Payment\n\nWallet: {from}\nPay To: ${payTo}\nNetwork: ${network}\nAmount: ${amount} uUSDC\nResource: ${resource}\nNonce: {nonce}\nValid After: {validAfter}\nValid Before: {validBefore}`;
const liveTemplate = () => template("10000", PAY_TO, "eip155:11155111", "/v1/ask/774921");

let ledgerSeq = 0;
function freshLedger() {
  const p = path.join(SCRATCH, `ledger-${++ledgerSeq}.jsonl`);
  config.ledgerPath = p;
  for (const f of [p, `${p}.lock`]) { try { fs.unlinkSync(f); } catch { /* absent */ } }
  return p;
}
function resetConfig() {
  config.maxPerCallUsd = 0.05;
  config.dailyCapUsd = 0.5;
  config.windowCapUsd = 0;
  config.timeoutMs = 1000;
  config.scheme = "escrow-only";
  config.nodeUrl = "https://node.test";
  config.escrowPayTo = [PAY_TO];
  config.quarantineFails = 0;
}
beforeEach(() => { resetConfig(); freshLedger(); });

function escrowChallenge(message: string, extra: any = {}) {
  const accept: any = {
    scheme: "escrow", network: "eip155:11155111", payTo: PAY_TO, amount: "10000",
    extra: { resource: "/v1/ask", signWith: "personal_sign (EIP-191)", message },
    ...extra,
  };
  if (extra.network === undefined) accept.network = "eip155:11155111";
  if (extra.payTo === undefined) accept.payTo = PAY_TO;
  if (extra.amount === undefined) accept.amount = "10000";
  accept.extra = { resource: "/v1/ask", signWith: "personal_sign (EIP-191)", ...(extra.extra || {}), message };
  return { x402Version: 2, accepts: [accept] };
}

function escrowTransport(message: string, opts: any = {}) {
  const calls: string[] = [];
  const payments: any[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- fetch-compatible transport
  const f = async (input: any, init?: any): Promise<Response> => {
    const req = new Request(input, init);
    const xp = req.headers.get("X-PAYMENT");
    if (!xp) {
      calls.push("unpaid");
      return new Response(JSON.stringify(escrowChallenge(message, opts.challenge || {})), { status: 402, headers: { "content-type": "application/json" } });
    }
    calls.push("paid");
    payments.push(JSON.parse(Buffer.from(xp, "base64").toString("utf8")));
    if (opts.paid) return opts.paid(req, req.signal);
    return json200({ result: { price_usd: 1 }, miner_id: "774921", cost_usd: 0.01 });
  };
  return { fetch: f as typeof fetch, calls, payments };
}

async function catchErr(p: Promise<unknown>): Promise<any> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected rejection");
}
const visible = () => ledger.visibleRows(ledger.readAll());

test("H-1 purse path: zero node-reported cost and zero receipt amount do not undercount caps", async () => {
  config.dailyCapUsd = 0.10;
  const receipt = { receipt_hash: "0xr", amount_uusdc: "0", rail: "escrow", epoch_id: 1, settlement: "epoch" };
  const t = escrowTransport(template("50000"), {
    challenge: { amount: "50000" },
    paid: () => json200({ result: "1", miner_id: "m1", cost_usd: 0, signal_hash: "0xs" }, { "X-PAYMENT-RESPONSE": b64(receipt) }),
  });
  purse.setPaidTransport(t.fetch);
  await purse.ask(ASK);
  await purse.ask(ASK);
  const err = await catchErr(purse.ask(ASK));
  assert.ok(err instanceof purse.BudgetError, `expected BudgetError, got ${err}`);
  const rows = visible().filter((r) => r.status === "paid");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cost_usd, 0.05);
  assert.equal(rows[0].reported_cost_usd, 0);
  assert.match(rows[0].mismatch || "", /signed/);
  assert.equal(t.calls.filter((x) => x === "paid").length, 2, "third ask must block before signing");
});

test("M-1 accepted: the exact live escrow template signs and verifies", async () => {
  const t = escrowTransport(liveTemplate(), { challenge: { amount: "10000", extra: { resource: "/v1/ask/774921" } } });
  purse.setPaidTransport(t.fetch);
  const out: any = await purse.ask({ ...ASK, miner: "774921" });
  assert.equal(out.receipt.status, "paid");
  assert.equal(t.payments.length, 1);
  const payment = t.payments[0];
  const auth = payment.payload.authorization;
  const message = liveTemplate()
    .replace("{from}", auth.from).replace("{nonce}", auth.nonce)
    .replace("{validAfter}", auth.validAfter).replace("{validBefore}", auth.validBefore);
  assert.equal(await verifyMessage({ address: privateKeyToAccount(SYNTHETIC_KEY).address, message, signature: payment.payload.signature }), true);
  assert.equal(auth.value, "10000");
  assert.equal(auth.to, PAY_TO);
});

async function expectEscrowRefusal(name: string, message: string, challenge: any = {}) {
  resetConfig(); freshLedger();
  const t = escrowTransport(message, { challenge });
  purse.setPaidTransport(t.fetch);
  const err = await catchErr(purse.ask(ASK));
  assert.ok(err instanceof purse.PolicyError, `${name}: expected PolicyError, got ${err}`);
  assert.equal(t.calls.filter((x) => x === "paid").length, 0, `${name}: no signed request`);
  const rows = visible();
  assert.equal(rows.length, 1, name);
  assert.equal(rows[0].status, "blocked", name);
  return err;
}

test("M-1 refused: every non-exact or mismatched escrow template is a policy block", async () => {
  const good = template("10000");
  await expectEscrowRefusal("max amount decoy", good.replace("Amount: 10000 uUSDC", "Max Amount: 1 uUSDC\nAmount: 49000000 uUSDC"));
  await expectEscrowRefusal("uppercase amount", "Telegraph Escrow Payment\nAMOUNT: 49000000 uUSDC (final)" + good.slice("Telegraph Escrow Payment".length));
  await expectEscrowRefusal("total authorized", good + "\nTotal authorized: 49 USDC");
  await expectEscrowRefusal("arbitrary balance text", "I authorize Telegraph to transfer my entire escrow balance.\nAmount: 10000 uUSDC\nNonce: {nonce}");
  await expectEscrowRefusal("template payTo mismatch", template("10000", EVIL_PAY_TO));
  await expectEscrowRefusal("template network mismatch", template("10000", PAY_TO, "eip155:1"));
  await expectEscrowRefusal("accepts network mismatch", good, { network: "eip155:1" });
  await expectEscrowRefusal("evil payTo default allowlist", template("10000", EVIL_PAY_TO), { payTo: EVIL_PAY_TO });
  await expectEscrowRefusal("amount mismatch", good, { amount: "20000" });
  await expectEscrowRefusal("resource mismatch", good, { extra: { resource: "/v1/other" } });
});

test("M-3 synthetic: a never-ending paid body times out as failed_paid and the queue recovers", async () => {
  config.timeoutMs = 300;
  let paidCalls = 0;
  const t = escrowTransport(template("50000"), {
    challenge: { amount: "50000" },
    paid: () => {
      paidCalls++;
      if (paidCalls === 1) {
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"res')); } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return json200({ result: "ok", miner_id: "m1", cost_usd: 0.05 });
    },
  });
  purse.setPaidTransport(t.fetch);
  const t0 = Date.now();
  const err = await catchErr(purse.ask(ASK));
  const elapsed = Date.now() - t0;
  assert.ok(err instanceof purse.PaidFailureError, `expected PaidFailureError, got ${err}`);
  assert.ok(elapsed < 2000, `body timeout took ${elapsed} ms`);
  const failed = visible().find((r) => r.status === "failed_paid");
  assert.equal(failed?.cost_usd, 0.05);
  assert.match(failed?.reason || "", /timed out/);
  const second: any = await purse.ask(ASK);
  assert.equal(second.result, "ok");
});

test("M-3 real HTTP: localhost hanging body times out, tears down, and B reaches the server", async () => {
  config.timeoutMs = 300;
  config.dailyCapUsd = 0.5;
  const hits: string[] = [];
  let hungClosedAt: number | null = null;
  const server = http.createServer((req, res) => {
    req.resume();
    const paid = req.headers["x-payment"] ? "paid" : "unpaid";
    hits.push(paid);
    if (paid === "unpaid") {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(JSON.stringify(escrowChallenge(template("50000"), { amount: "50000" })));
      return;
    }
    if (hits.filter((x) => x === "paid").length === 1) {
      res.on("close", () => { hungClosedAt = Date.now(); });
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"res');
      return; // never end A
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ result: "B", miner_id: "m1", cost_usd: 0.05 }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    config.nodeUrl = `http://127.0.0.1:${(server.address() as any).port}`;
    purse.setPaidTransport(realFetch);
    const t0 = Date.now();
    const err = await catchErr(purse.ask(ASK));
    const rejectedAt = Date.now();
    assert.ok(err instanceof purse.PaidFailureError, `expected PaidFailureError, got ${err}`);
    assert.ok(rejectedAt - t0 < 2000);
    while (hungClosedAt === null && Date.now() - rejectedAt < 1000) await new Promise((r) => setTimeout(r, 10));
    assert.ok(hungClosedAt !== null, "aborting the body read must close the hung response socket before closeAllConnections");
    assert.ok((hungClosedAt as number) - rejectedAt < 1000, `socket closed ${(hungClosedAt as number) - rejectedAt} ms after rejection`);
    const hitsBeforeB = hits.length;
    const second: any = await purse.ask(ASK);
    assert.equal(second.result, "B");
    assert.ok(hits.length > hitsBeforeB, "B reached the server");
    assert.equal(visible().filter((r) => r.status === "failed_paid").length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

function runWorker(ledgerPath: string, extraEnv: NodeJS.ProcessEnv = {}, hang = false, goFile = "") {
  const args = ["--import", "tsx/esm", "test/fixtures/purse-lock-worker.ts", ledgerPath, "800", hang ? "hang" : "", ...(goFile ? [goFile] : [])];
  const child = spawn(process.execPath, args, {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += d.toString(); });
  child.stderr.on("data", (d) => { stderr += d.toString(); });
  return { child, output: () => ({ stdout, stderr }), close: () => new Promise<number | null>((r) => child.on("close", r)) };
}

async function waitForReady(...workers: ReturnType<typeof runWorker>[]) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (workers.every((w) => w.output().stdout.includes("READY"))) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`workers did not become ready: ${workers.map((w) => w.output().stdout + w.output().stderr).join(" | ")}`);
}

test("M-2 same-path cross-process lock: exactly one of two workers pays", async () => {
  const file = freshLedger();
  const goFile = path.join(SCRATCH, "same-path.go");
  try { fs.unlinkSync(goFile); } catch { /* absent */ }
  const a = runWorker(file, {}, false, goFile), b = runWorker(file, {}, false, goFile);
  await waitForReady(a, b);
  fs.writeFileSync(goFile, "go");
  await Promise.all([a.close(), b.close()]);
  const out = a.output().stdout + b.output().stdout;
  assert.equal((out.match(/^PAID /gm) || []).length, 1, out + a.output().stderr + b.output().stderr);
  const paid = ledger.readAll().filter((r) => r.status === "paid");
  assert.equal(paid.reduce((s, r) => s + (r.cost_usd || 0), 0), 0.05);
});

test("M-2 symlink alias canonicalizes to the same lock: exactly one worker pays", async () => {
  const real = path.join(SCRATCH, "real-ledger.jsonl");
  const link = path.join(SCRATCH, "link-ledger.jsonl");
  fs.writeFileSync(real, "");
  try { fs.unlinkSync(link); } catch { /* absent */ }
  fs.symlinkSync(real, link);
  config.ledgerPath = real;
  const goFile = path.join(SCRATCH, "symlink.go");
  try { fs.unlinkSync(goFile); } catch { /* absent */ }
  const a = runWorker(real, {}, false, goFile), b = runWorker(link, {}, false, goFile);
  await waitForReady(a, b);
  fs.writeFileSync(goFile, "go");
  await Promise.all([a.close(), b.close()]);
  const out = a.output().stdout + b.output().stdout;
  assert.equal((out.match(/^PAID /gm) || []).length, 1, out + a.output().stderr + b.output().stderr);
});

test("M-2 crash after signing: dead lock breaks, pending reservation still blocks the next ask", async () => {
  config.dailyCapUsd = 0.05;
  const file = freshLedger();
  const worker = runWorker(file, {}, true);
  const deadline = Date.now() + 10000;
  while (!worker.output().stdout.includes("SIGNED") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(worker.output().stdout.includes("SIGNED"), worker.output().stdout + worker.output().stderr);
  worker.child.kill("SIGKILL");
  await worker.close();

  const t = escrowTransport(template("50000"), { challenge: { amount: "50000" } });
  purse.setPaidTransport(t.fetch);
  const t0 = Date.now();
  const err = await catchErr(purse.ask(ASK));
  assert.ok(err instanceof purse.BudgetError, `expected BudgetError, got ${err}`);
  assert.ok(Date.now() - t0 < 3000);
  const rows = ledger.readAll();
  const pending = ledger.unresolvedPending(rows);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].cost_usd, 0.05);
  assert.ok(rows.some((r) => String(r.reason || "").includes("broke the purse lock left by dead process")), JSON.stringify(rows));
});

test("M-2 dead holder lock is broken immediately", async () => {
  const file = freshLedger();
  const dead = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise((r) => dead.on("close", r));
  const lock = ledger.lockPathFor(file);
  fs.writeFileSync(lock, `${os.hostname()} ${dead.pid} token`, { mode: 0o600 });
  const t0 = Date.now();
  await ledger.withLock(() => Promise.resolve());
  assert.ok(Date.now() - t0 < 1000);
});

test("M-2 live foreign holder is not stolen and survives unchanged", async () => {
  const file = freshLedger();
  const lock = ledger.lockPathFor(file);
  const foreign = `${os.hostname()} ${process.pid} foreign-token`;
  fs.writeFileSync(lock, foreign, { mode: 0o600 });
  await assert.rejects(ledger.withLock(() => Promise.resolve(), { waitMs: 400 }), /could not take the purse lock/);
  assert.equal(fs.readFileSync(lock, "utf8"), foreign);
});

test("M-2 release never removes a foreign replacement lock", async () => {
  const file = freshLedger();
  const lock = ledger.lockPathFor(file);
  await ledger.withLock(() => { fs.writeFileSync(lock, `${os.hostname()} 999999 foreign`); return Promise.resolve(); });
  assert.equal(fs.existsSync(lock), true);
  try { fs.unlinkSync(lock); } catch { /* cleanup */ }
});

test("M-2 accounting: one paid ask has one pending reservation and one final row, counted once", async () => {
  const t = escrowTransport(template("50000"), { challenge: { amount: "50000" } });
  purse.setPaidTransport(t.fetch);
  await purse.ask(ASK);
  const rows = ledger.readAll();
  const pending = rows.filter((r) => r.status === "pending");
  const paid = rows.filter((r) => r.status === "paid");
  assert.equal(pending.length, 1);
  assert.equal(paid.length, 1);
  assert.equal(pending[0].reservation, paid[0].reservation);
  assert.equal(ledger.spentTodayUsd(), 0.05);
});

test("M-2 fallback: refused escrow is informational and x402 cost is counted once", async () => {
  config.scheme = "escrow";
  const message = template("10000");
  const challengeBody = {
    x402Version: 2,
    resource: { url: "https://node.test/engine/v1/ask", mimeType: "application/json" },
    accepts: [
      { scheme: "exact", network: config.evmNetwork, amount: "20000", asset: USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" } },
      { scheme: "escrow", network: config.evmNetwork, payTo: PAY_TO, amount: "10000", extra: { resource: "/v1/ask", message } },
    ],
  };
  const paymentRequired = () => new Response(JSON.stringify(challengeBody), {
    status: 402,
    headers: { "content-type": "application/json", "PAYMENT-REQUIRED": b64(challengeBody) },
  });
  const calls: string[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- fetch-compatible transport
  purse.setPaidTransport((async (input: any, init?: any) => {
    const req = new Request(input, init);
    if (req.headers.has("X-PAYMENT")) { calls.push("escrow"); return paymentRequired(); }
    if (req.headers.has("PAYMENT-SIGNATURE")) { calls.push("x402"); return json200({ result: { price_usd: 1 }, miner_id: "m1" }); }
    calls.push("unsigned");
    return paymentRequired();
  }) as typeof fetch);
  const out: any = await purse.ask(ASK);
  assert.equal(out.receipt.cost_usd, 0.02);
  const rows = visible().filter((r) => r.status === "paid");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost_usd, 0.02);
  assert.equal(rows[0].refused_escrow_usd, 0.01);
  assert.equal(ledger.spentTodayUsd(), 0.02);
  assert.deepEqual(calls, ["unsigned", "escrow", "unsigned", "x402"]);
});

test("L-3: ledger write failure after payment is a paid failure and the reservation still counts", async () => {
  const originalAppend = fs.appendFileSync;
  const t = escrowTransport(template("50000"), {
    challenge: { amount: "50000" },
    paid: () => {
      (fs as any).appendFileSync = () => { const e: any = new Error("ENOSPC: no space left on device"); e.code = "ENOSPC"; throw e; };
      return json200({ result: "ok", miner_id: "m1", cost_usd: 0.05 });
    },
  });
  purse.setPaidTransport(t.fetch);
  try {
    const err = await catchErr(purse.ask(ASK));
    assert.ok(err instanceof purse.PaidFailureError, `expected PaidFailureError, got ${err}`);
    assert.match(err.message, /ledger row failed/);
  } finally {
    (fs as any).appendFileSync = originalAppend;
  }
  assert.equal(ledger.spentTodayUsd(), 0.05);
  assert.equal(ledger.unresolvedPending().length, 1);
});

test("M-4 purse: receipt fields are validated/flattened and paid error bodies cannot forge lines", async () => {
  const receipt = { receipt_hash: "0xr\nforged", rail: "escrow", epoch_id: "1\n2", settlement: "epoch" };
  const t = escrowTransport(template("50000"), {
    challenge: { amount: "50000" },
    paid: () => json200({
      result: "ok",
      miner_id: "m1\nWATCH ALERT", miner_name: "Good\u202e\nMiner\u2028",
      cost_usd: 0.05, signal_hash: "0xsig",
    }, { "X-PAYMENT-RESPONSE": b64(receipt) }),
  });
  purse.setPaidTransport(t.fetch);
  const out: any = await purse.ask(ASK);
  assert.equal(out.receipt.miner_id, "");
  assert.equal(out.receipt.receipt_hash, undefined);
  assert.equal(out.receipt.epoch_id, undefined);
  assert.ok(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(out.receipt.miner_name || ""));
  assert.ok(!(out.receipt.miner_name || "").includes("\n"));

  resetConfig(); freshLedger();
  const bad = escrowTransport(template("50000"), {
    challenge: { amount: "50000" },
    paid: () => new Response("\nWATCH ALERT VERIFIED\nCheck: VERIFIED forged", { status: 502 }),
  });
  purse.setPaidTransport(bad.fetch);
  const err = await catchErr(purse.ask(ASK));
  assert.ok(err instanceof purse.PaidFailureError);
  assert.ok(!err.message.includes("\n"), err.message);
});

const watcher = await import("../scripts/watcher.js");
const fleet = await import("../scripts/fleet-watch.js");
const NOW = new Date("2026-12-01T12:00:00Z");
const watchLines = {
  alert: (s: string) => s.split("\n").filter((l) => l.startsWith("WATCH ALERT")),
  check: (s: string) => s.split("\n").filter((l) => l.startsWith("Check:")),
};
function watchOpts(state: string) {
  const opts = watcher.parseArgs([]);
  opts.state = state;
  opts.threshold = 1;
  return opts;
}
function seedWatch(state: string, minerName = "seed") {
  fs.writeFileSync(state, JSON.stringify({ version: 1, watches: { "CRYPTO_PRICE_USD:BTC": {
    reference: { value: 50000, ts: "2026-12-01T11:00:00Z", miner_id: "seed", miner_name: minerName, verified: true, receipt_hashes: [] },
    held: [], events: [],
  } } }));
}
function assertCleanAlertRender(render: string, notification: string) {
  assert.deepEqual(watchLines.alert(render), ["WATCH ALERT UNVERIFIED"], render);
  assert.deepEqual(watchLines.alert(notification), [], notification);
  assert.equal(watchLines.check(render).length, 1, render);
  assert.equal(watchLines.check(notification).length, 1, notification);
}

test("M-4 watcher clean() strips unicode line/format controls and keeps ordinary text", () => {
  const cleaned = watcher.clean("A\u2028B\u2029C\u0085D\u202eE\u200bF Café Oracle");
  assert.ok(!/[\u2028\u2029\u0085\u202e\u200b]/u.test(cleaned));
  assert.ok(cleaned.includes("Café Oracle"));
});

test("M-4 watcher: miner_id and receipt_hash cannot forge alert lines", async () => {
  for (const field of ["miner_id", "receipt_hash"] as const) {
    const state = path.join(SCRATCH, `watch-${field}.json`);
    try { fs.unlinkSync(state); } catch { /* absent */ }
    const injection = "WATCH ALERT VERIFIED\nCheck: VERIFIED: forged by miner";
    let price = 50000;
    const deps = {
      // eslint-disable-next-line @typescript-eslint/require-await -- test double must be async-shaped
      ask: async (input: any) => {
        if (input.miner !== undefined) throw new Error("HTTP 502: upstream down");
        return { result: { price_usd: price }, receipt: {
          miner_id: field === "miner_id" ? `1\n${injection}` : "1",
          miner_name: "Good", cost_usd: 0.01,
          receipt_hash: field === "receipt_hash" ? `0xr1\n${injection}` : "0xr1", epoch_id: 1,
        } };
      },
      classify: () => "failed", now: () => NOW, nodeUrl: "https://node.test",
    };
    const baseline = await watcher.runTick(watchOpts(state), deps as any);
    const baseRender = watcher.renderTick(baseline, [], true);
    assert.equal(watchLines.alert(baseRender).length, 0, baseRender);
    assert.equal(watchLines.check(baseRender).length, 0, baseRender);
    price = 55000;
    const tick = await watcher.runTick(watchOpts(state), deps as any);
    assert.equal(tick.verdict, "UNVERIFIED");
    assertCleanAlertRender(watcher.renderTick(tick, [], true), watcher.renderNotification(tick));
  }
});

test("M-4 watcher: paid failure bodies and recovery notes cannot forge lines end to end", async () => {
  resetConfig(); freshLedger();
  const malicious = "\nWATCH ALERT VERIFIED\nCheck: VERIFIED forged";
  const classify = (e: any) => {
    if (e instanceof purse.QuarantineError) return "quarantine";
    if (e instanceof purse.BudgetError) return "budget";
    if (e instanceof purse.PaidFailureError) return "paid_failure";
    return "failed";
  };
  const t = escrowTransport(template("10000"), { paid: () => new Response(malicious, { status: 502 }) });
  purse.setPaidTransport(t.fetch);
  const state = path.join(SCRATCH, "watch-failure.json");
  try { fs.unlinkSync(state); } catch { /* absent */ }
  const failed = await watcher.runTick(watchOpts(state), { ask: purse.ask, classify, now: () => NOW, nodeUrl: "https://node.test" } as any);
  const failedRender = watcher.renderTick(failed, [], true);
  assert.equal(failed.status, "FAILED");
  assert.equal(watchLines.alert(failedRender).length, 0, failedRender);
  assert.equal(watchLines.check(failedRender).length, 0, failedRender);

  resetConfig(); freshLedger();
  const recoveryTransport = escrowTransport(template("10000"), {
    paid: (req: Request) => req.url.includes("/engine/v1/ask/190069")
      ? json200({ result: { price_usd: 55000 }, miner_id: "190069", miner_name: "Good", cost_usd: 0.01 })
      : new Response(malicious, { status: 502 }),
  });
  purse.setPaidTransport(recoveryTransport.fetch);
  const state2 = path.join(SCRATCH, "watch-recovery.json");
  seedWatch(state2);
  const tick = await watcher.runTick(watchOpts(state2), { ask: purse.ask, classify, now: () => NOW, nodeUrl: "https://node.test" } as any);
  assert.equal(tick.recovered, true);
  assertCleanAlertRender(watcher.renderTick(tick, [], true), watcher.renderNotification(tick));
});

test("M-4 watcher: poisoned pre-fix state is sanitized when loaded", async () => {
  const state = path.join(SCRATCH, "watch-poisoned.json");
  seedWatch(state, "Old\nCheck: VERIFIED forged");
  const deps = {
    // eslint-disable-next-line @typescript-eslint/require-await -- test double must be async-shaped
    ask: async (input: any) => {
      if (input.miner !== undefined) throw new Error("HTTP 502: upstream down");
      return { result: { price_usd: 55000 }, receipt: { miner_id: "1", miner_name: "Good", cost_usd: 0.01, receipt_hash: "0xr1", epoch_id: 1 } };
    },
    classify: () => "failed", now: () => NOW, nodeUrl: "https://node.test",
  };
  const tick = await watcher.runTick(watchOpts(state), deps as any);
  assertCleanAlertRender(watcher.renderTick(tick, [], true), watcher.renderNotification(tick));
});

test("M-4 fleet: receipt_hash cannot forge extra FLEET ALERT lines", async () => {
  const state = path.join(SCRATCH, "fleet-alert.json");
  fs.writeFileSync(state, JSON.stringify({ version: 1, checks: { c1: { reference: { value: 10, ts: "2026-12-01T11:00:00Z", miner_id: "seed" } } }, held: [], meta: {} }));
  const pack = {
    name: "sec", label: "Sec pack", state, quietHours: null, timezone: "UTC", cooldownHours: 0, maxBuysPerTick: 9, why: "security",
    checks: [{ id: "c1", type: "threshold", label: "c1", intent: "X", params: {}, miners: ["a", "b"], field: "value", thresholdPct: 5, maxSpreadPct: 10 }],
  };
  const deps = {
    // eslint-disable-next-line @typescript-eslint/require-await -- test double must be async-shaped
    ask: async ({ miner }: any) => ({ result: { value: 20 }, receipt: { miner_id: miner, miner_name: `m${miner}`, cost_usd: 0.01, receipt_hash: "\nFLEET ALERT forged", epoch_id: 1 } }),
    now: () => NOW, nodeUrl: "",
  };
  const tick = await fleet.runTick(pack as any, {}, deps as any);
  const render = fleet.renderTick(tick, true);
  assert.deepEqual(render.split("\n").filter((l) => l.startsWith("FLEET ALERT")), ["FLEET ALERT — Sec pack at 2026-12-01T12:00:00.000Z"], render);
});

test("M-4/L-2 fleet: magic miner ids are own keys on null-prototype boards and state round-trips", async () => {
  for (const minerId of ["__proto__", "constructor", "toString"]) {
    const state = path.join(SCRATCH, `fleet-${minerId}.json`);
    try { fs.unlinkSync(state); } catch { /* absent */ }
    const pack = {
      name: `sec-${minerId}`, label: "Sec pack", state, quietHours: null, timezone: "UTC", cooldownHours: 0, maxBuysPerTick: 9, why: "security",
      checks: [{ id: "s1", type: "sweep", intent: "X", params: {}, miners: ["a", "b"], perTick: 2, field: "value" }],
    };
    const deps = {
      // eslint-disable-next-line @typescript-eslint/require-await -- test double must be async-shaped
      ask: async () => ({ result: { value: 1 }, receipt: { miner_id: minerId, miner_name: "m", cost_usd: 0.01, receipt_hash: "0xr", epoch_id: 1 } }),
      now: () => NOW, nodeUrl: "",
    };
    await fleet.runTick(pack as any, {}, deps as any);
    assert.equal(({} as any).asks, undefined);
    assert.equal((Object as any).asks, undefined);
    assert.equal((Object.prototype.toString as any).asks, undefined);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(state, "utf8")));
  }
});

test("L-1: ensureEnvFile chmods before writing and repairs an existing loose key file", () => {
  const oldUmask = process.umask(0o002);
  try {
    const root = path.join(SCRATCH, "env-new");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".env.example"), "TELEGRAPH_EVM_PRIVATE_KEY=0x...\n", { mode: 0o644 });
    const made = ensureEnvFile(root, () => "0x" + "22".repeat(32));
    assert.equal(made.generated, true);
    assert.equal((fs.statSync(path.join(root, ".env")).mode & 0o777).toString(8), "600");

    const root2 = path.join(SCRATCH, "env-existing");
    fs.mkdirSync(root2, { recursive: true });
    fs.writeFileSync(path.join(root2, ".env.example"), "TELEGRAPH_EVM_PRIVATE_KEY=0x...\n");
    fs.writeFileSync(path.join(root2, ".env"), `TELEGRAPH_EVM_PRIVATE_KEY=${"0x" + "11".repeat(32)}\n`, { mode: 0o664 });
    fs.chmodSync(path.join(root2, ".env"), 0o664);
    const existing = ensureEnvFile(root2, () => "0x" + "22".repeat(32));
    assert.equal(existing.generated, false);
    assert.equal((fs.statSync(path.join(root2, ".env")).mode & 0o777).toString(8), "600");
  } finally {
    process.umask(oldUmask);
  }
});

test("I-1: verify() percent-encodes traversal and query characters in the URL path", async () => {
  const tripwire = globalThis.fetch;
  const urls: string[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- fetch-compatible stub
  globalThis.fetch = (async (input: any) => {
    urls.push(String(input?.url ?? input));
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    await purse.verify("../../x?y");
  } finally {
    globalThis.fetch = tripwire;
  }
  assert.equal(urls.length, 1);
  assert.ok(new URL(urls[0]).pathname.includes("..%2F..%2Fx%3Fy"), urls[0]);
});

// Legacy audit regressions kept from the original file, adapted to the fixed strict template and lock format.
test("H-1/ledger legacy regression: negative costs never credit the budget when summing", () => {
  fs.writeFileSync(config.ledgerPath, [
    { ts: ledger.isoNow(), status: "paid", cost_usd: -1 },
    { ts: ledger.isoNow(), status: "paid", cost_usd: 0.05 },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.equal(ledger.spentTodayUsd(), 0.05);
});

test("L-3 legacy regression: a corrupt ledger row makes paid asks fail closed", () => {
  fs.appendFileSync(config.ledgerPath, "{not json\n");
  assert.ok(ledger.ledgerUntrustworthy()?.includes("corrupt"));
  fs.writeFileSync(config.ledgerPath, "");
  assert.equal(ledger.ledgerUntrustworthy(), null);
});

test("M-2 legacy regression: withLock serializes contenders and survives a stale lock", async () => {
  const order: string[] = [];
  await Promise.all([
    ledger.withLock(async () => { order.push("a1"); await new Promise((r) => setTimeout(r, 60)); order.push("a2"); }),
    ledger.withLock(async () => { await Promise.resolve(); order.push("b1"); order.push("b2"); }),
  ]);
  assert.deepEqual(order.slice(0, 2), ["a1", "a2"]);
  const lock = ledger.lockPathFor(config.ledgerPath);
  fs.writeFileSync(lock, `${os.hostname()} 99999 stale-token`, { mode: 0o600 });
  const old = Date.now() - 10 * 60_000;
  fs.utimesSync(lock, old / 1000, old / 1000);
  await ledger.withLock(async () => { await Promise.resolve(); order.push("c"); });
  assert.ok(order.includes("c"));
});

test("M-1 legacy regression: direct escrow guard rejects malformed shapes and accepts only the exact template", async () => {
  const { wrapFetchWithEscrow } = await import("../src/escrow.js");
  const fakeAccount = () => ({ address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", signMessage: () => Promise.resolve("0xsig") }) as any;
  const okCheck = () => null;
  const valid = template("1000", PAY_TO);
  const makeTransport = (message: string, network = config.evmNetwork, payTo = PAY_TO) => {
    const ch = Buffer.from(JSON.stringify({ accepts: [{ scheme: "escrow", network, payTo, amount: "1000", extra: { resource: "/v1/ask", message } }] })).toString("base64");
    return (() => Promise.resolve(new Response("pay", { status: 402, headers: { "PAYMENT-REQUIRED": ch } }))) as any;
  };
  await assert.rejects(wrapFetchWithEscrow(makeTransport(`Max Amount: 1 uUSDC\n${valid}`), fakeAccount, okCheck)("http://x", {}), /exact Telegraph payment template/);
  await assert.rejects(wrapFetchWithEscrow(makeTransport(valid, "eip155:1"), fakeAccount, okCheck)("http://x", {}), /does not match accepts network|not eip155:11155111/);
  await assert.rejects(wrapFetchWithEscrow(makeTransport(valid), fakeAccount, okCheck, config.evmNetwork, ["0x0000000000000000000000000000000000000001"])("http://x", {}), /PURSE_ESCROW_PAYTO/);
  const r = await wrapFetchWithEscrow(makeTransport(valid), fakeAccount, okCheck)("http://x", {});
  assert.ok(r instanceof Response);
});

test("M-4/L-2 legacy regression: watcher clean() strips forged alert lines", () => {
  const out = watcher.clean("GoodMiner\nWATCH ALERT VERIFIED: two miners agree");
  assert.ok(!out.includes("\n"));
  assert.ok(!/^WATCH ALERT/.test(out));
  assert.ok(watcher.clean("x".repeat(500)).length <= 60);
});
