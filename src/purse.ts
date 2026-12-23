import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { wrapFetchWithEscrow, EscrowBlocked } from "./escrow.js";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http, erc20Abi, formatUnits } from "viem";
import { sepolia } from "viem/chains";
import { config } from "./config.js";
import { randomUUID } from "node:crypto";
import { ledgerUntrustworthy, withLock,  record, spentTodayUsd, spentInWindowUsd, Entry, isoNow, recentPaidFailures } from "./ledger.js";
import { safeEpoch, safeId, safeText } from "./sanitize.js";

const b64json = (v: string | null) => {
  if (!v) return undefined;
  try { return JSON.parse(Buffer.from(v, "base64").toString("utf8")); } catch { return undefined; }
};

export class BudgetError extends Error {}
export class PaidFailureError extends Error {}
export class PolicyError extends Error {}
export class QuarantineError extends BudgetError {}

/** Why this ask must be skipped because its miner (or its auto-route) keeps failing after payment, or null. */
function quarantineReason(i: AskInput, miner: string | undefined): string | null {
  if (miner && i.intent && config.quarantineMiners[i.intent]?.includes(miner)) {
    return `miner ${miner} is quarantined for ${i.intent} by PURSE_QUARANTINE_MINERS because it answered wrongly; ask without this miner or name another one with \`miner\``;
  }
  if (config.quarantineFails <= 0) return null;
  if (!miner && !i.intent) return null; // a plain query has no target to quarantine until it is routed
  const windowMs = config.quarantineMinutes * 60_000;
  const fails = recentPaidFailures(miner ? { miner } : { intent: i.intent }, windowMs);
  if (fails.length < config.quarantineFails) return null;
  const until = new Date(fails[fails.length - config.quarantineFails] + windowMs).toISOString().slice(11, 16);
  const who = miner ? `miner ${miner}` : `auto-routed ${i.intent}`;
  const next = miner ? "ask without this miner or name another one with `miner`" : "name a working miner with `miner` (or PURSE_PIN_MINERS)";
  return `${who} settled ${fails.length} payments without answering in the last ${config.quarantineMinutes} min, so it is quarantined until ${until} UTC; ${next}`;
}

export function account() {
  if (!config.privateKey) throw new Error("TELEGRAPH_EVM_PRIVATE_KEY is not set");
  return privateKeyToAccount(config.privateKey as `0x${string}`);
}

/**
 * Raw HTTP transport beneath the x402 payment wrapper. Production uses the global fetch.
 * Tests replace it to drive the REAL price guard and REAL EIP-3009 signing against a
 * scripted offline endpoint, so no network call and no wallet spend is involved.
 */
let transport: typeof fetch = fetch;
let paidFetch: typeof fetch | null = null;
let escrowFetch: typeof fetch | null = null;
let lastBlock: string | null = null;
/**
 * Price of the payment signed for the current ask, if any.
 *
 * Read through this accessor rather than the variable itself: the x402 client
 * writes the variable from a callback in another module, and control-flow
 * analysis cannot see that write, so it would narrow a post-assignment read of
 * the variable to `never`. A declared return type keeps the read honest.
 */
let signedUsd: number | null = null;
function signedUsdNow(): number | null { return signedUsd; }
/**
 * Price the guard approved for the current ask, if any. A guard approval is not
 * a signature: it is promoted to `signedUsd` only when a request carrying the
 * payment actually leaves through `signingTransport`, so a crash between
 * approval and signing can never be logged as a spend.
 */
let approvedUsd: number | null = null;
/** Escrow amount signed but refused before an x402 fallback; informational only. */
let refusedEscrowUsd: number | null = null;
/** Base row of the ask currently inside the serialized buy, used for pre-send reservations. */
let inFlight: Entry | null = null;

/**
 * Paid asks share module state (the signed price, the guard's block reason and the cached
 * wrapper), so only one may be in flight at a time: two at once would both clear the same
 * daily-budget guard before either recorded a spend. A chained promise is the whole mutex.
 */
let askQueue: Promise<unknown> = Promise.resolve();

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = askQueue.then(fn, fn);
  askQueue = run.then(() => undefined, () => undefined);
  return run;
}

/** Test seam: set the raw transport under the x402 wrapper. Pass null to restore global fetch. */
export function setPaidTransport(f: typeof fetch | null): void {
  transport = f ?? fetch;
  paidFetch = null; // rebuild the cached x402 wrapper against the new transport
  escrowFetch = null;
}

/** The transport currently wired beneath the x402 wrapper; used to assert default wiring. */
export function paidTransport(): typeof fetch {
  return transport;
}

/**
 * Both rails send their signed retry through this seam. A payment only exists
 * once a request carrying it hits the wire, so the approved price is marked
 * signed here — not at guard-approval time.
 */
const signingTransport: typeof fetch = (input, init) => {
  // Read headers without constructing a Request: that would consume the body
  // lock on a Request that was already used for the unpaid first attempt.
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
  if (approvedUsd !== null && (headers.has("x-payment") || headers.has("payment-signature"))) {
    if (!inFlight) throw new Error("a signed payment can only leave inside a purse ask");
    record({ ...inFlight, ts: isoNow(), status: "pending", cost_usd: approvedUsd, reason: "payment signed and in flight" });
    signedUsd = approvedUsd;
  }
  return transport(input, init);
};

/**
 * The shared spend guard: returns the block reason, or null and records the
 * approved price (promoted to signed when the payment hits the wire). Runs on
 * either rail after the 402 challenge is read and before anything is signed.
 */
/** What the rolling-window cap still allows right now; Infinity when the cap is off. */
function windowRemainingUsd(): number {
  if (config.windowCapUsd <= 0) return Infinity;
  return config.windowCapUsd - spentInWindowUsd(config.windowMinutes * 60_000);
}

function checkSpend(usd: number): string | null {
  // Fail closed on a price that is not a positive finite number: signing for an
  // unreadable price is exactly what the purse exists to prevent.
  if (!Number.isFinite(usd) || usd <= 0) return (lastBlock = "the node's challenge had no usable price");
  const left = config.dailyCapUsd - spentTodayUsd();
  if (usd > config.maxPerCallUsd) return (lastBlock = `price $${usd} is above the per-call cap $${config.maxPerCallUsd}`);
  if (usd > left) return (lastBlock = `price $${usd} is above today's remaining budget $${left.toFixed(4)}`);
  const windowLeft = windowRemainingUsd();
  if (usd > windowLeft) return (lastBlock = `price $${usd} is above the rolling cap: $${windowLeft.toFixed(4)} left of $${config.windowCapUsd} per ${config.windowMinutes} min`);
  lastBlock = null;
  approvedUsd = usd;
  return null;
}

function getPaidFetch() {
  if (paidFetch) return paidFetch;
  const client = x402Client.fromConfig({
    schemes: [{ network: config.evmNetwork, client: new ExactEvmScheme(toClientEvmSigner(account())) }],
    // Telegraph's test USDC is not an x402 default asset; allow only it, with a hard atomic cap as a second fence.
    spendControls: { allowedAssets: [{ network: config.evmNetwork, asset: config.usdc, maxAmountPerPayment: String(Math.round(config.maxPerCallUsd * 1e6)) }] },
  });
  // The guard: runs after the 402 challenge, before anything is signed.
  // The hook contract is Promise<void | {abort, reason}>, so this async is
  // required by the interface even though the body only returns.
  // eslint-disable-next-line @typescript-eslint/require-await
  client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
    const reason = checkSpend(Number(selectedRequirements.amount) / 1e6);
    return reason ? { abort: true as const, reason } : undefined;
  });
  paidFetch = wrapFetchWithPayment(signingTransport, client);
  return paidFetch;
}

function getEscrowFetch() {
  if (!escrowFetch) escrowFetch = wrapFetchWithEscrow(signingTransport, () => account(), checkSpend, config.evmNetwork, config.escrowPayTo);
  return escrowFetch;
}

/**
 * The paid transport buys go through. Default ("escrow") tries the escrow rail
 * first and falls back to x402 when the node still answers 402 — escrow is
 * unfunded, unpriced or not offered. Escrow signatures are never billed on a
 * refused request, so the fallback never double-charges.
 */
function payFetch(): typeof fetch {
  if (config.scheme === "x402") return getPaidFetch();
  const esc = getEscrowFetch();
  if (config.scheme === "escrow-only") return esc;
  return async (input: any, init?: any) => {
    const r = await esc(input, init);
    if (r.status === 402 && signedUsd !== null) refusedEscrowUsd = signedUsd;
    return r.status === 402 ? getPaidFetch()(input, init) : r;
  };
}

async function withTimeout<T>(f: (s: AbortSignal) => Promise<T>, c = new AbortController()): Promise<T> {
  let t: NodeJS.Timeout;
  const expired = new Promise<never>((_, reject) => {
    t = setTimeout(() => {
      const e = new DOMException(`timed out after ${config.timeoutMs} ms`, "AbortError");
      c.abort(e);
      reject(e);
    }, config.timeoutMs);
  });
  try { return await Promise.race([f(c.signal), expired]); } finally { clearTimeout(t!); }
}

export interface AskInput {
  query?: string;
  intent?: string;
  params?: Record<string, unknown>;
  why?: string;
  miner?: string;
  /** Explicit routing contract: ranked forbids any pin, pinned requires one. Omitting it keeps the legacy default (pin when configured/requested, ranked otherwise). */
  routing?: "telegraph_ranked" | "telegraph_pinned";
}

/**
 * Auto-routed by default; a miner id or slug pins the call to that miner (still bought through Telegraph).
 * An explicit routing mode is a hard contract checked BEFORE any transport:
 * ranked refuses any configured or requested pin (a pinned call is not a ranked
 * win), pinned refuses to proceed with no pin to honour.
 */
const minerFor = (i: AskInput) => {
  const pin = i.miner || (i.intent ? config.pinMiners[i.intent] : undefined);
  if (i.routing === "telegraph_ranked" && pin) {
    throw new PolicyError(
      `routing telegraph_ranked conflicts with ${i.miner ? `requested miner '${i.miner}'` : `configured pin '${pin}' for ${i.intent}`}: a pinned call is not a ranked result; drop the pin or ask for telegraph_pinned`
    );
  }
  if (i.routing === "telegraph_pinned" && !pin) {
    throw new PolicyError("routing telegraph_pinned requires a miner to pin: pass `miner` or configure PURSE_PIN_MINERS");
  }
  return pin;
};
const askUrl = (i: AskInput) => { const m = minerFor(i); return `${config.nodeUrl}/engine/v1/ask${m ? "/" + encodeURIComponent(m) : ""}`; };

function body(i: AskInput) {
  return JSON.stringify(i.intent ? { intent: i.intent, params: i.params || {} } : { query: i.query });
}

/** Free: ask without paying and read the price from the 402 challenge. */
export async function quote(i: AskInput) {
  const spent = spentTodayUsd();
  const remaining = config.dailyCapUsd - spent;
  const res = await withTimeout((signal) => transport(askUrl(i), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: body(i), signal,
  }));
  if (res.status !== 402) return { status: res.status, body: (await res.text()).slice(0, 1500) };
  const ch = b64json(res.headers.get("PAYMENT-REQUIRED")) || await res.clone().json().catch(() => undefined);
  const accepts = (ch?.accepts || []).map((a: any) => ({
    scheme: a.scheme, network: a.network, payTo: a.payTo,
    usd: a.amount !== undefined ? Number(a.amount) / 1e6 : Number(String(a.price).replace(/[^\d.]/g, "")),
  }));
  const withinPerCall = accepts.some((a: any) => a.usd <= config.maxPerCallUsd);
  const withinDaily = accepts.some((a: any) => a.usd <= remaining);
  const windowLeft = windowRemainingUsd();
  const withinWindow = accepts.some((a: any) => a.usd <= windowLeft);
  return {
    status: 402, accepts,
    within_per_call_cap: withinPerCall,
    within_daily_cap: withinDaily,
    within_window_cap: withinWindow,
    within_caps: withinPerCall && withinDaily && withinWindow,
    spent_today_usd: spent,
    remaining_daily_usd: +remaining.toFixed(6),
  };
}

/** Paid: buy one answer through Telegraph, inside the caps, and record the receipt. */
export async function ask(i: AskInput) {
  if (!i.why?.trim()) {
    const reason = "every paid ask must state a why: one line on why fresh, paid data is needed instead of your own knowledge";
    record({ ts: isoNow(), status: "blocked", intent: i.intent, query: i.query, params: i.params, why: i.why, reason });
    throw new PolicyError(reason);
  }
  if (i.intent && config.allowedIntents.length && !config.allowedIntents.includes(i.intent)) {
    const reason = `intent ${i.intent} is not in PURSE_ALLOWED_INTENTS`;
    record({ ts: isoNow(), status: "blocked", intent: i.intent, why: i.why, reason });
    throw new BudgetError(reason);
  }
  if (!i.intent && config.allowedIntents.length) {
    // The node reveals the routed intent only after payment, so a plain query cannot be
    // checked against the allow-list before anything is signed. Fail closed instead.
    const reason = "PURSE_ALLOWED_INTENTS is set, so only asks that name a canonical intent are allowed; resend with intent and params";
    record({ ts: isoNow(), status: "blocked", query: i.query, params: i.params, why: i.why, reason });
    throw new BudgetError(reason);
  }
  // Serialized in this process, then across processes: the cap check, the signature
  // and the ledger write must be atomic with respect to every other purse process.
  return serialize(() => withLock(async () => {
    try { return await buy(i); } finally { inFlight = null; }
  }));
}

async function buy(i: AskInput) {
  signedUsd = null;
  approvedUsd = null;
  refusedEscrowUsd = null;
  lastBlock = null;
  const badLedger = ledgerUntrustworthy();
  if (badLedger) {
    record({ ts: isoNow(), status: "blocked", intent: i.intent, query: i.query, why: i.why, reason: badLedger });
    throw new BudgetError(badLedger);
  }
  const pinnedMiner = minerFor(i);
  const base: Entry = { ts: isoNow(), status: "failed", intent: i.intent, query: i.query, params: i.params, why: i.why, pinned: !!pinnedMiner, reservation: randomUUID(), ...(pinnedMiner ? { miner_id: pinnedMiner } : {}) };
  inFlight = base;
  const t0 = Date.now();

  // Quarantine: a miner that keeps settling payments without answering is skipped before anything is signed,
  // so the daily cap is the last line of defence, not the first.
  const quarantined = quarantineReason(i, pinnedMiner);
  if (quarantined) { record({ ...base, status: "blocked", reason: quarantined }); throw new QuarantineError(quarantined); }

  const refused = () => refusedEscrowUsd === null ? {} : { refused_escrow_usd: refusedEscrowUsd };
  /** Once money may have moved, even the failure to write its final row is itself a paid failure. */
  const writeSignedRow = (entry: Entry, cost: number) => {
    try { record(entry); } catch (e: any) {
      const msg = String(e?.message || e);
      throw new PaidFailureError(`$${cost} was paid but writing its ledger row failed (${msg}); its pending reservation still counts toward the caps`);
    }
  };

  /** A payment was signed and the answer never arrived: the money may or may not have settled, but it counts as spent. */
  const paidFailure = (reason: string, settle?: any): never => {
    // Only reached once the guard recorded a signed price, so this is a number.
    const cost = signedUsdNow() as number;
    signedUsd = null;
    writeSignedRow({ ...base, status: "failed_paid", cost_usd: cost, tx_hash: safeId(settle?.transaction) || undefined, reason, duration_ms: Date.now() - t0, ...refused() }, cost);
    throw new PaidFailureError(reason);
  };

  let res: Response;
  const conn = new AbortController();
  try {
    res = await withTimeout((signal) => payFetch()(askUrl(i), {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: body(i), signal,
    }), conn);
  } catch (e: any) {
    const msg = String(e?.message || e);
    if (!lastBlock && msg.includes("spendControls")) lastBlock = `price is above the per-call cap $${config.maxPerCallUsd}`;
    if (lastBlock) { const reason = lastBlock; lastBlock = null; signedUsd = null; record({ ...base, status: "blocked", reason }); throw new BudgetError(reason); }
    if (e instanceof EscrowBlocked) {
      record({ ...base, status: "blocked", reason: msg });
      throw new PolicyError(msg);
    }
    // Past the guard the payment was signed, so an abort means an uncertain settlement, never a free call.
    const signed = signedUsdNow();
    if (signed !== null) {
      return paidFailure(e?.name === "AbortError"
        ? `timed out after ${config.timeoutMs} ms after the payment was signed; settlement of $${signed} is not established`
        : `${msg} after the payment was signed; settlement is not established`);
    }
    const reason = e?.name === "AbortError" ? `timed out after ${config.timeoutMs} ms (not charged)` : msg;
    record({ ...base, reason, duration_ms: Date.now() - t0 });
    throw new Error(reason, { cause: e });
  }

  let text: string;
  try {
    text = await withTimeout(() => res.text(), conn);
  } catch (e: any) {
    const readError = String(e?.message || e);
    const signed = signedUsdNow();
    if (signed !== null) return paidFailure(`${readError} while reading the response after the payment was signed; settlement is not established`);
    record({ ...base, reason: readError, duration_ms: Date.now() - t0 });
    throw new Error(readError, { cause: e });
  }

  if (!res.ok) {
    const reason = `HTTP ${res.status}: ${safeText(text, 300)}`;
    // The node can settle the payment even when the miner's upstream fails, so a signed payment counts as spent.
    const settle = b64json(res.headers.get("PAYMENT-RESPONSE")) || b64json(res.headers.get("X-PAYMENT-RESPONSE"));
    const signed = signedUsdNow();
    // Keep the failing miner's id when the node names it, so a later ask can see which miner bled.
    if (!base.miner_id) { try { const m = safeId(JSON.parse(text)?.miner_id); if (m) base.miner_id = m; } catch { /* not JSON */ } }
    if (signed !== null) return paidFailure(`$${signed} was paid but no answer came back. ${reason}`, settle);
    record({ ...base, reason, duration_ms: Date.now() - t0 });
    throw new Error(reason);
  }

  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    const signed = signedUsdNow();
    if (signed !== null) return paidFailure(`$${signed} was paid but the response was not valid JSON, so the answer is unknown; settlement is not established`);
    const reason = "the node returned a non-JSON body";
    record({ ...base, reason, duration_ms: Date.now() - t0 });
    throw new Error(reason);
  }

  // On the escrow rail the same receipt object rides X-PAYMENT-RESPONSE; on x402
  // that header is the settlement record and the receipt is X-TELEGRAPH-RECEIPT.
  const settle = b64json(res.headers.get("PAYMENT-RESPONSE")) || b64json(res.headers.get("X-PAYMENT-RESPONSE"));
  const receipt = b64json(res.headers.get("X-TELEGRAPH-RECEIPT")) || settle;
  // Only a strict nonnegative safe-integer micro-USDC amount is a valid price;
  // strings with junk, negatives, floats beyond integer precision or missing
  // amounts are all UNKNOWN, never silently zero.
  const amountRaw = receipt?.amount_uusdc;
  const validReceiptUsd =
    ((typeof amountRaw === "string" && /^\d+$/.test(amountRaw)) || typeof amountRaw === "number") &&
    Number.isSafeInteger(Number(amountRaw)) &&
    Number(amountRaw) >= 0
      ? Number(amountRaw) / 1e6
      : undefined;
  const costUsd = signedUsdNow() ?? validReceiptUsd ?? null;
  if (costUsd === null) {
    // The price of this answer cannot be established: nothing was signed and
    // the receipt carries no valid amount. Fail closed — record that the books
    // need manual reconciliation rather than writing a false $0 spend.
    const reason = "the cost of this answer is unknown (no signed price and no valid receipt amount); reconciliation is required — refusing to record a false $0 spend";
    const unpriced: Entry = {
      ...base, status: "reconciliation_required",
      intent: safeId(receipt?.intent) || safeId(data.intent) || i.intent,
      miner_id: safeId(data.miner_id ?? receipt?.miner),
      requested_miner: minerFor(i) || undefined,
      routing: i.routing || (minerFor(i) ? "telegraph_pinned" : "telegraph_ranked"),
      duration_ms: Date.now() - t0,
      signal_hash: safeId(data.signal_hash) || undefined, receipt_hash: safeId(receipt?.receipt_hash) || undefined,
      reason,
      ...refused(),
    };
    try { record(unpriced); } catch { /* ledger failure is surfaced below */ }
    throw new Error(reason);
  }
  const entry: Entry = {
    ...base, status: "paid",
    intent: safeId(receipt?.intent) || safeId(data.intent) || i.intent,
    miner_id: safeId(data.miner_id ?? receipt?.miner), miner_name: data.miner_name === undefined ? undefined : safeText(data.miner_name, 80),
    // The requested pin and the routing mode are part of the receipt: the
    // actual answering miner stays in miner_id (never the pin), and the two
    // must never be conflated.
    requested_miner: minerFor(i) || undefined,
    routing: i.routing || (minerFor(i) ? "telegraph_pinned" : "telegraph_ranked"),
    // Caps must count what the purse signed, never what the node claims back.
    // The node's figure is kept for comparison and a mismatch is flagged.
    cost_usd: costUsd,
    reported_cost_usd: typeof data.cost_usd === "number" ? data.cost_usd : undefined,
    duration_ms: data.duration_ms ?? Date.now() - t0,
    signal_hash: safeId(data.signal_hash) || undefined, receipt_hash: safeId(receipt?.receipt_hash) || undefined,
    tx_hash: safeId(receipt?.tx_hash) || safeId(settle?.transaction) || undefined, epoch_id: safeEpoch(receipt?.epoch_id),
    rail: safeId(receipt?.rail) || undefined, settlement: safeId(receipt?.settlement) || undefined,
    ...refused(),
  };
  if (entry.reported_cost_usd !== undefined && entry.cost_usd !== undefined && Math.abs(entry.reported_cost_usd - entry.cost_usd) > 0.000001) {
    entry.mismatch = `node reports cost_usd ${entry.reported_cost_usd} but the purse signed ${entry.cost_usd}; the signed price counts`;
  }
  if (entry.intent && entry.miner_id && config.quarantineMiners[entry.intent]?.includes(entry.miner_id)) {
    const reason = `$${entry.cost_usd} was paid but miner ${entry.miner_id} is quarantined for ${entry.intent} by PURSE_QUARANTINE_MINERS, so its answer was discarded`;
    signedUsd = null;
    writeSignedRow({ ...entry, status: "failed_paid", reason }, entry.cost_usd || 0);
    throw new PaidFailureError(reason);
  }
  writeSignedRow(entry, entry.cost_usd || 0);
  signedUsd = null;
  return { result: data.result, routing: data.routing, receipt: entry };
}

export async function balance() {
  const addr = account().address;
  const pc = createPublicClient({ chain: sepolia, transport: http(config.rpcUrl) });
  const raw = await pc.readContract({ address: config.usdc, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
  return { address: addr, network: "Ethereum Sepolia", usdc: formatUnits(raw, 6) };
}

export async function intents() {
  const r = await fetch(`${config.nodeUrl}/engine/v1/intents`);
  const d: any = await r.json();
  return (d.intents || []).filter((x: any) => x.miner_count > 0).map((x: any) => ({ intent: x.intent_id, miners: x.miner_count }));
}

export async function intentSchema(intent: string) {
  const r = await fetch(`${config.nodeUrl}/engine/v1/intents/${encodeURIComponent(intent)}`);
  const d: any = await r.json();
  return { intent, class: d.class, miners: d.miner_count, request: d.request?.params, response: d.response?.fields };
}

export async function verify(signalHash: string) {
  const r = await fetch(`${config.nodeUrl}/engine/v1/signal/${encodeURIComponent(signalHash)}`);
  return { status: r.status, body: (await r.text()).slice(0, 4000) };
}
