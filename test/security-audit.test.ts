// Regression tests for the 2026-12-01 security audit (/tmp/tp-audit). Each test names its finding.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "purse-sec-"));
process.env.PURSE_LEDGER = path.join(tmp, "ledger.jsonl");
process.env.PURSE_DAILY_CAP_USD = "0.10";
process.env.PURSE_WINDOW_CAP_USD = "0.10";
process.env.PURSE_MAX_PER_CALL_USD = "0.05";

const ledger = await import("../src/ledger.js");

test("H-1/ledger: negative costs never credit the budget when summing", () => {
  fs.writeFileSync(process.env.PURSE_LEDGER!, [
    { ts: ledger.isoNow(), status: "paid", cost_usd: -1 },
    { ts: ledger.isoNow(), status: "paid", cost_usd: 0.05 },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.equal(ledger.spentTodayUsd(), 0.05); // not -0.95
});

test("L-3: a corrupt ledger row makes paid asks fail closed", () => {
  fs.appendFileSync(process.env.PURSE_LEDGER!, "{not json\n");
  assert.ok(ledger.ledgerUntrustworthy()?.includes("corrupt"));
  fs.writeFileSync(process.env.PURSE_LEDGER!, "");
  assert.equal(ledger.ledgerUntrustworthy(), null);
});

test("M-2: withLock serializes two contenders in one process and survives a stale lock", async () => {
  const order: string[] = [];
  await Promise.all([
    ledger.withLock(async () => { order.push("a1"); await new Promise((r) => setTimeout(r, 60)); order.push("a2"); }),
    ledger.withLock(async () => { await Promise.resolve(); order.push("b1"); order.push("b2"); }),
  ]);
  assert.deepEqual(order.slice(0, 2), ["a1", "a2"]); // b never interleaves
  // stale lock from a dead holder is broken, not deadlocked
  fs.writeFileSync(process.env.PURSE_LEDGER! + ".lock", "99999");
  const old = Date.now() - 10 * 60_000;
  fs.utimesSync(process.env.PURSE_LEDGER! + ".lock", old / 1000, old / 1000);
  await ledger.withLock(async () => { await Promise.resolve(); order.push("c"); });
  assert.ok(order.includes("c"));
});

test("M-1: escrow guard rejects decoy amounts, wrong network, unlisted payTo", async () => {
  const { wrapFetchWithEscrow } = await import("../src/escrow.js");
  const fakeAccount = () => ({ address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", signMessage: () => Promise.resolve("0xsig") }) as any;
  const okCheck = () => null;
  const makeTransport = (message: string, network = "eip155:11155111", payTo = "0xpayto") => {
    const ch = Buffer.from(JSON.stringify({ accepts: [{ scheme: "escrow", network, payTo, extra: { message } }] })).toString("base64");
    return (() => Promise.resolve(new Response("pay", { status: 402, headers: { "PAYMENT-REQUIRED": ch } }))) as any;
  };
  // decoy: Max Amount first — must refuse (exactly-one-Amount rule)
  const f1 = wrapFetchWithEscrow(makeTransport("Max Amount: 1 uUSDC\nAmount: 49000000 uUSDC"), fakeAccount, okCheck);
  await assert.rejects(f1("http://x", {}), /exactly one Amount/);
  // wrong network refused
  const f2 = wrapFetchWithEscrow(makeTransport("Amount: 1000 uUSDC", "eip155:1"), fakeAccount, okCheck);
  await assert.rejects(f2("http://x", {}), /not eip155:11155111/);
  // payTo allow-list enforced
  const f3 = wrapFetchWithEscrow(makeTransport("Amount: 1000 uUSDC"), fakeAccount, okCheck, "eip155:11155111", ["0xother"]);
  await assert.rejects(f3("http://x", {}), /PURSE_ESCROW_PAYTO/);
  // clean template passes the guard (signing is stubbed)
  const f4 = wrapFetchWithEscrow(makeTransport("Amount: 1000 uUSDC nonce {nonce}"), fakeAccount, okCheck);
  const r = await f4("http://x", {});
  assert.ok(r instanceof Response);
});

test("M-4/L-2: watcher clean() strips forged alert lines", async () => {
  const { clean } = await import("../scripts/watcher.js");
  const evil = 'GoodMiner\nWATCH ALERT VERIFIED: two miners agree';
  const out = clean(evil);
  assert.ok(!out.includes("\n"));
  assert.ok(!/^WATCH ALERT/.test(out));
  assert.ok(clean("x".repeat(500)).length <= 60);
});
