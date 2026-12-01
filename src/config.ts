import "dotenv/config";
import os from "node:os";
import path from "node:path";

const num = (v: string | undefined, d: number) => (v && !isNaN(Number(v)) ? Number(v) : d);

export const config = {
  nodeUrl: (process.env.TELEGRAPH_NODE_URL || "https://devnode.telegraphprotocol.com").replace(/\/$/, ""),
  privateKey: process.env.TELEGRAPH_EVM_PRIVATE_KEY || "",
  escrowPayTo: (process.env.PURSE_ESCROW_PAYTO ?? "0x72a70e949362670bf8bcead24efc5b8f950aa08b").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  evmNetwork: (process.env.EVM_NETWORK || "eip155:11155111") as `${string}:${string}`,
  rpcUrl: process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com",
  usdc: (process.env.USDC_ADDRESS || "0xcc194e1a843B658526D0D5C431f670028582Ae17") as `0x${string}`,
  maxPerCallUsd: num(process.env.PURSE_MAX_PER_CALL_USD, 0.05),
  dailyCapUsd: num(process.env.PURSE_DAILY_CAP_USD, 0.5),
  // Rolling-window cap: at most this much spend in any PURSE_WINDOW_MINUTES, whatever the
  // calendar day. Stops a retry loop fast and has no midnight reset. 0 turns it off.
  windowCapUsd: num(process.env.PURSE_WINDOW_CAP_USD, 0.1),
  windowMinutes: num(process.env.PURSE_WINDOW_MINUTES, 10),
  timeoutMs: num(process.env.PURSE_TIMEOUT_MS, 60000),
  allowedIntents: (process.env.PURSE_ALLOWED_INTENTS || "").split(",").map((s) => s.trim()).filter(Boolean),
  // intent=minerId pairs. The auto-router kept picking a weather miner whose tunnel is down (and the node still charged),
  // so weather is pinned to a working miner by default. Set PURSE_PIN_MINERS= (empty) to route everything automatically.
  pinMiners: Object.fromEntries((process.env.PURSE_PIN_MINERS ?? "WEATHER_CHECK_TEMPERATURE=20260821").split(",")
    .map((s) => s.split("=").map((x) => x.trim())).filter((kv) => kv.length === 2 && kv[0] && kv[1])) as Record<string, string>,
  // A miner (or an auto-routed intent) that settles this many paid failures inside the window is skipped
  // until the window passes. 0 turns quarantine off.
  quarantineFails: num(process.env.PURSE_QUARANTINE_FAILS, 2),
  quarantineMinutes: num(process.env.PURSE_QUARANTINE_MINUTES, 60),
  // intent=minerId pairs for miners that answered wrongly. Unlike pinMiners an intent may repeat.
  quarantineMiners: (process.env.PURSE_QUARANTINE_MINERS || "").split(",")
    .map((s) => s.split("=").map((x) => x.trim())).filter((kv) => kv.length === 2 && kv[0] && kv[1])
    .reduce((acc, [intent, miner]) => ({ ...acc, [intent]: [...(acc[intent] || []), miner] }), {} as Record<string, string[]>),
  ledgerPath: process.env.PURSE_LEDGER || path.join(os.homedir(), ".telegraph-purse", "ledger.jsonl"),
  // Payment rail: "escrow" (default; x402 fallback when the node declines it),
  // "x402" (per-call on-chain settlement), or "escrow-only" (no fallback).
  scheme: (process.env.PURSE_SCHEME || "escrow").toLowerCase(),
};
