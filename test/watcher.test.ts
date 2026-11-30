import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The watcher must be safe to import: no purse import, no wallet and no
// request. Replace fetch before importing it; every tick below injects ask().
const networkCalls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: any) => {
  networkCalls.push(String(input?.url ?? input));
  throw new Error("network access is not allowed in this test");
}) as typeof fetch;

const watcher = await import("../scripts/watcher.js");

const dirs: string[] = [];
function tempState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "purse-watch-test-"));
  dirs.push(dir);
  return path.join(dir, "watch-state.json");
}
function readState(file: string) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
function res(price: number | null, miner = "190069", name = "Cp Coinbase", receipt = "0xaaaa") {
  return {
    result: price === null ? {} : { price_usd: price },
    receipt: { miner_id: miner, miner_name: name, cost_usd: 0.01, receipt_hash: receipt, epoch_id: 85, signal_hash: "0xsignal" },
  };
}
function err(kind: string, message = kind) {
  const e = new Error(message) as Error & { kind?: string };
  e.kind = kind;
  return e;
}
const classify = (e: any) => e.kind || "failed";
const opts = (state: string, extra: Record<string, unknown> = {}) => ({
  symbol: "BTC", threshold: 1, maxSpread: 0.5, verifyMiners: ["190069", "9107", "190070", "190064"], state, ...extra,
});
const deps = (ask: any) => ({ ask, classify, now: () => new Date("2026-11-30T12:00:00Z"), nodeUrl: "https://node.example" });
async function capture(fn: () => Promise<number>) {
  const lines: string[] = [];
  const realLog = console.log;
  const realErr = console.error;
  console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
  console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try {
    return { code: await fn(), text: lines.join("\n") };
  } finally {
    console.log = realLog;
    console.error = realErr;
  }
}

test("importing the watcher makes no network call and loads no purse", () => {
  assert.deepEqual(networkCalls, []);
});

test("parseArgs defaults and = forms match the documented watch", () => {
  const o = watcher.parseArgs([]);
  assert.equal(o.symbol, "BTC");
  assert.equal(o.threshold, 1);
  assert.equal(o.maxSpread, 0.5);
  assert.deepEqual(o.verifyMiners, watcher.DEFAULT_VERIFY_MINERS);
  assert.equal(o.days, 7);
  assert.deepEqual(o.webhook, []);

  const inline = watcher.parseArgs(["--symbol=eth", "--threshold=2.5", "--max-spread=0.7", "--verify-miners=1,2", "--webhook=discord,telegram", "--days=30"]);
  assert.equal(inline.symbol, "eth");
  assert.equal(inline.threshold, 2.5);
  assert.equal(inline.maxSpread, 0.7);
  assert.deepEqual(inline.verifyMiners, ["1", "2"]);
  assert.deepEqual(inline.webhook, ["discord", "telegram"]);
  assert.equal(inline.days, 30);
});

test("parseArgs rejects bad numbers, webhook targets, unknown flags and days outside 1..90", () => {
  assert.throws(() => watcher.parseArgs(["--threshold", "zero"]), /positive number/);
  assert.throws(() => watcher.parseArgs(["--max-spread", "0"]), /positive number/);
  assert.throws(() => watcher.parseArgs(["--webhook", "slack"]), /accepts only discord, telegram/);
  assert.throws(() => watcher.parseArgs(["--unknown"]), /unknown option/);
  assert.throws(() => watcher.parseArgs(["--days", "0"]), /1 to 90/);
  assert.throws(() => watcher.parseArgs(["--days", "91"]), /1 to 90/);
  assert.throws(() => watcher.parseArgs(["--days", "2.5"]), /whole number/);
});

test("BASELINE uses one ask, saves an unverified reference and does not wake", async () => {
  const state = tempState();
  const calls: any[] = [];
  const tick = await watcher.runTick(opts(state), deps((input: any) => { calls.push(input); return res(100, "190069", "Cp Coinbase", "0xbase"); }));
  assert.equal(tick.status, "BASELINE");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].miner, undefined);
  assert.equal(tick.wake, false);
  const saved = readState(state).watches["CRYPTO_PRICE_USD:BTC"];
  assert.equal(saved.reference.value, 100);
  assert.equal(saved.reference.verified, false);
  assert.deepEqual(saved.reference.receipt_hashes, ["0xbase"]);
  const out = watcher.renderTick(tick, [], true);
  assert.match(out, /^WATCH BASELINE BTC \$100\.00 \(miner Cp Coinbase #190069\)/);
  assert.match(out, /receipt 0xbase · testnet/);
  assert.match(out, /\{"wakeAgent":false\}$/);
});

test("NO_ALERT keeps the old reference so slow drift accumulates", async () => {
  const state = tempState();
  const d = deps(() => res(100));
  await watcher.runTick(opts(state), d);
  const tick = await watcher.runTick(opts(state), deps(() => res(100.5, "9107", "CryptoPulse Multi-Source Price", "0xquiet")));
  assert.equal(tick.status, "NO_ALERT");
  assert.equal(tick.attempts.length, 1);
  assert.equal(tick.reference.value, 100, "reference is unchanged below threshold");
  assert.equal(readState(state).watches["CRYPTO_PRICE_USD:BTC"].reference.value, 100);
  assert.equal(tick.wake, false);
  assert.match(watcher.renderTick(tick), /WATCH NO_ALERT BTC \$100\.50, \+0\.50% vs reference \$100\.00/);
});

test("VERIFIED buys a second opinion from the first candidate different from the primary miner", async () => {
  const state = tempState();
  await watcher.runTick(opts(state), deps(() => res(100, "190070", "Coinbase Pro", "0xold")));
  const calls: any[] = [];
  const tick = await watcher.runTick(opts(state), deps((input: any) => {
    calls.push(input);
    if (!input.miner) return res(102, "190069", "Cp Coinbase", "0xprimaryfull");
    return res(102.1, input.miner, input.miner === "9107" ? "CryptoPulse Multi-Source Price" : "Verifier", "0xverifyfull");
  }));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.verdict, "VERIFIED");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].miner, "9107", "190069 served the primary, so the first different candidate verifies");
  assert.match(calls[0].why, /^Watcher: live BTC/);
  assert.match(calls[1].why, /^Watcher: second-opinion check/);
  assert.equal(tick.reference.value, 102);
  assert.equal(tick.reference.verified, true);
  assert.deepEqual(tick.reference.receipt_hashes, ["0xprimaryfull", "0xverifyfull"]);
  assert.equal(tick.wake, true);
  const alert = watcher.renderAlert(tick);
  assert.match(alert, /\[TESTNET\] Telegraph Purse watch · BTC · VERIFIED/);
  assert.match(alert, /Old: \$100\.00 at 2026-11-30 12:00 UTC \(miner Coinbase Pro #190070, baseline, unverified\)/);
  assert.match(alert, /New: \$102\.00 at 2026-11-30 12:00 UTC/);
  assert.match(alert, /Miner 1: Cp Coinbase \(#190069\) \$102\.00 · \$0\.01 · receipt 0xprimaryfull · epoch 85/);
  assert.match(alert, /Miner 2: CryptoPulse Multi-Source Price \(#9107\) \$102\.10 · \$0\.01 · receipt 0xverifyfull · epoch 85/);
  assert.match(alert, /Total cost: \$0\.02 test USDC \(2 paid asks\)/);
  assert.match(alert, /Proof: https:\/\/node\.example\/v1\/blocks\/85\/deliveries\/0xprimaryfull/);
  assert.match(alert, /Proof: https:\/\/node\.example\/v1\/blocks\/85\/deliveries\/0xverifyfull/);
});

test("verification skips a candidate equal to the primary miner", async () => {
  const state = tempState();
  await watcher.runTick(opts(state), deps(() => res(100, "190070", "Coinbase Pro", "0xold")));
  const calls: any[] = [];
  await watcher.runTick(opts(state), deps((input: any) => {
    calls.push(input);
    return input.miner ? res(102.05, input.miner, "Verifier", "0xv") : res(102, "190069", "Cp Coinbase", "0xp");
  }));
  assert.equal(calls[1].miner, "9107");
  assert.notEqual(calls[1].miner, calls[0].miner);
});

test("DISPUTED leaves the reference unchanged and says the first answer may be wrong", async () => {
  const state = tempState();
  await watcher.runTick(opts(state), deps(() => res(100, "190070", "Coinbase Pro", "0xold")));
  const tick = await watcher.runTick(opts(state), deps((input: any) => (
    input.miner ? res(95, input.miner, "Verifier", "0xv") : res(102, "190069", "Cp Coinbase", "0xp")
  )));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.verdict, "DISPUTED");
  assert.equal(tick.reference.value, 100, "a disputed move must not move the reference");
  const alert = watcher.renderAlert(tick);
  assert.match(alert, /DISPUTED: the two miners differ/);
  assert.match(alert, /may be wrong/);
});

test("UNVERIFIED tries at most two verification asks and never exceeds three asks per tick", async () => {
  const state = tempState();
  await watcher.runTick(opts(state), deps(() => res(100, "190070", "Coinbase Pro", "0xold")));
  const calls: any[] = [];
  const tick = await watcher.runTick(opts(state), deps((input: any) => {
    calls.push(input);
    if (!input.miner) return res(102, "190069", "Cp Coinbase", "0xp");
    throw err("failed", `verifier ${input.miner} down`);
  }));
  assert.equal(tick.verdict, "UNVERIFIED");
  assert.equal(calls.length, 3, "primary plus at most two verification buys");
  assert.equal(tick.reference.value, 100);
  assert.match(watcher.renderAlert(tick), /UNVERIFIED: no second miner answered; reference not updated/);
});

test("an incomplete primary recovers once from another miner and then verifies within three asks", async () => {
  const state = tempState();
  await watcher.runTick(opts(state), deps(() => res(100, "190070", "Coinbase Pro", "0xold")));
  const calls: any[] = [];
  const tick = await watcher.runTick(opts(state), deps((input: any) => {
    calls.push(input);
    if (!input.miner) return res(null, "190064", "Broken", "0xincomplete");
    if (input.miner === "190069") return res(102, "190069", "Cp Coinbase", "0xrecovered");
    return res(102.01, input.miner, "Verifier", "0xv");
  }));
  assert.equal(tick.status, "ALERT");
  assert.equal(tick.recovered, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].miner, "190069");
  assert.match(calls[1].why, /^Watcher: recover the BTC price/);
  assert.match(watcher.renderAlert(tick), /recovered from miner #190069/);
});

test("budget block on the primary is FAILED after exactly one ask and wakes once", async () => {
  const state = tempState();
  const calls: any[] = [];
  const tick = await watcher.runTick(opts(state), deps((input: any) => { calls.push(input); throw err("budget", "daily cap reached"); }));
  assert.equal(tick.status, "FAILED");
  assert.equal(calls.length, 1);
  assert.equal(tick.failStreak, 1);
  assert.equal(tick.wake, true);
  assert.match(watcher.renderTick(tick), /WATCH FAILED BTC: daily cap reached · 0 paid ask\(s\) · testnet/);
});

test("a second consecutive FAILED tick does not wake again", async () => {
  const state = tempState();
  const failing = deps(() => { throw err("failed", "node down"); });
  const first = await watcher.runTick(opts(state), failing);
  const second = await watcher.runTick(opts(state), failing);
  assert.equal(first.wake, true);
  assert.equal(second.status, "FAILED");
  assert.equal(second.failStreak, 2);
  assert.equal(second.wake, false);
});

test("a corrupt state file warns and starts a new baseline instead of crashing", async () => {
  const state = tempState();
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, "not json");
  const tick = await watcher.runTick(opts(state), deps(() => res(100)));
  assert.equal(tick.status, "BASELINE");
  assert.match(watcher.renderTick(tick), /state file unreadable; starting a new baseline/);
});

test("discord notification posts the exact payload shape with mentions disabled", async () => {
  const posts: any[] = [];
  const fakeFetch = (url: any, init: any) => {
    posts.push({ url: String(url), init });
    return Promise.resolve({ ok: true, status: 200 } as Response);
  };
  const lines = await watcher.notify("x".repeat(2000), ["discord"], {
    env: { PURSE_DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/secret" },
    fetch: fakeFetch,
  });
  assert.deepEqual(lines, ["notify discord: sent"]);
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0].init.body);
  assert.equal(body.content.length, 1990);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.match(posts[0].url, /^https:\/\/discord\.com\/api\/webhooks\//);
});

test("telegram notification posts chat id, truncated text and no parse mode", async () => {
  const posts: any[] = [];
  const fakeFetch = (url: any, init: any) => {
    posts.push({ url: String(url), init });
    return Promise.resolve({ ok: true, status: 200 } as Response);
  };
  const lines = await watcher.notify("x".repeat(4100), ["telegram"], {
    env: { PURSE_TELEGRAM_BOT_TOKEN: "token", PURSE_TELEGRAM_CHAT_ID: "chat" },
    fetch: fakeFetch,
  });
  assert.deepEqual(lines, ["notify telegram: sent"]);
  assert.equal(posts[0].url, "https://api.telegram.org/bottoken/sendMessage");
  const body = JSON.parse(posts[0].init.body);
  assert.equal(body.chat_id, "chat");
  assert.equal(body.text.length, 4000);
  assert.equal(body.disable_web_page_preview, true);
  assert.equal(body.parse_mode, undefined);
});

test("missing notification env names only the missing variable", async () => {
  assert.deepEqual(await watcher.notify("alert", ["discord"], { env: {}, fetch: globalThis.fetch }),
    ["notify discord: skipped (PURSE_DISCORD_WEBHOOK_URL is not set)"]);
  assert.deepEqual(await watcher.notify("alert", ["telegram"], { env: {}, fetch: globalThis.fetch }),
    ["notify telegram: skipped (PURSE_TELEGRAM_BOT_TOKEN is not set)"]);
  assert.deepEqual(await watcher.notify("alert", ["telegram"], { env: { PURSE_TELEGRAM_BOT_TOKEN: "token" }, fetch: globalThis.fetch }),
    ["notify telegram: skipped (PURSE_TELEGRAM_CHAT_ID is not set)"]);
});

test("HTTP and network notification failures never leak token, chat id or URL substrings", async () => {
  const secretUrl = "https://discord.com/api/webhooks/123/SECRETWEBHOOK";
  const token = "SECRETTOKEN";
  const chat = "SECRETCHAT";
  const httpFail = () => Promise.resolve({ ok: false, status: 401 } as Response);
  const throwing = () => Promise.reject(new Error(`bad network ${secretUrl} ${token} ${chat}`));
  for (const fetchImpl of [httpFail, throwing]) {
    const lines = await watcher.notify("alert", ["discord", "telegram"], {
      env: { PURSE_DISCORD_WEBHOOK_URL: secretUrl, PURSE_TELEGRAM_BOT_TOKEN: token, PURSE_TELEGRAM_CHAT_ID: chat },
      fetch: fetchImpl,
    });
    const joined = lines.join("\n");
    assert.ok(!joined.includes("SECRETWEBHOOK"));
    assert.ok(!joined.includes(token));
    assert.ok(!joined.includes(chat));
    assert.ok(!joined.includes(secretUrl));
    assert.match(joined, /notify discord: failed \((HTTP 401|network error)\)/);
    assert.match(joined, /notify telegram: failed \((HTTP 401|network error)\)/);
  }
});

test("a non-Discord webhook URL is rejected before fetch", async () => {
  let called = false;
  const lines = await watcher.notify("alert", ["discord"], {
    env: { PURSE_DISCORD_WEBHOOK_URL: "https://evil.example/api/webhooks/1/2" },
    fetch: () => { called = true; return Promise.resolve({ ok: true, status: 200 } as Response); },
  });
  assert.equal(called, false);
  assert.deepEqual(lines, ["notify discord: skipped (PURSE_DISCORD_WEBHOOK_URL is not a Discord webhook URL)"]);
});

test("renderReport includes zero days, watcher attribution, totals, caps and the testnet label", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  const entries = [
    { ts: "2026-11-28T10:00:00Z", status: "paid", intent: "CRYPTO_PRICE_USD", why: "Watcher: live BTC price", cost_usd: 0.01, duration_ms: 100 },
    { ts: "2026-11-28T10:01:00Z", status: "paid", intent: "CRYPTO_PRICE_USD", why: "Watcher: second-opinion check", cost_usd: 0.01, duration_ms: 300 },
    { ts: "2026-11-28T11:00:00Z", status: "failed_paid", intent: "WEB_SEARCH_GENERAL", why: "other", cost_usd: 0.01, duration_ms: 50 },
    { ts: "2026-11-30T09:00:00Z", status: "blocked", intent: "CRYPTO_PRICE_USD", why: "Watcher: live BTC price", cost_usd: 0 },
    { ts: "2026-11-20T09:00:00Z", status: "paid", intent: "CRYPTO_PRICE_USD", why: "outside", cost_usd: 9 },
  ];
  const out = watcher.renderReport(entries, {
    days: 3,
    now,
    ledgerPath: "/tmp/ledger.jsonl",
    caps: { dailyCapUsd: 0.5, windowCapUsd: 0.1, windowMinutes: 10 },
  });
  assert.match(out, /# Telegraph Purse spend report \[TESTNET: Ethereum Sepolia test USDC\]/);
  assert.match(out, /\| 2026-11-28 \| 2 \| 1 \| 0 \| 0\.03 \| 0\.02 \|/);
  assert.match(out, /\| 2026-11-29 \| 0 \| 0 \| 0 \| 0\.00 \| 0\.00 \|/);
  assert.match(out, /\| 2026-11-30 \| 0 \| 0 \| 1 \| 0\.00 \| 0\.00 \|/);
  assert.match(out, /\| Totals \| 2 \| 1 \| 1 \| 0\.03 \| 0\.02 \|/);
  assert.match(out, /CRYPTO_PRICE_USD: 2 calls, \$0\.02, avg 200 ms/);
  assert.match(out, /Watcher: 2 paid asks, \$0\.02; 1 verify, 0 recovery/);
  assert.match(out, /Caps: daily \$0\.50/);
  assert.ok(!out.includes("$9.00"), "the days filter excludes older rows");
});

test("cli --dry-run, --help and bad args make no network call and return 0, 0 and 2", async () => {
  const before = networkCalls.length;
  const dry = await capture(() => watcher.cli(["--dry-run"]));
  assert.equal(dry.code, 0);
  assert.match(dry.text, /DRY RUN: no request was made/);
  assert.match(dry.text, /Hard cap: at most 3 paid asks/);

  const help = await capture(() => watcher.cli(["--help"]));
  assert.equal(help.code, 0);
  assert.match(help.text, /--verify-miners <ids>/);
  assert.match(help.text, /--report \[--days N\]/);

  const bad = await capture(() => watcher.cli(["--webhook", "slack"]));
  assert.equal(bad.code, 2);
  assert.match(bad.text, /accepts only discord, telegram/);
  assert.equal(networkCalls.length, before);
});

test.after(() => {
  globalThis.fetch = realFetch;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
