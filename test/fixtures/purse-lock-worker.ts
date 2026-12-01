import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "purse-worker-env-"));
const empty = path.join(scratch, "empty.env");
fs.writeFileSync(empty, "");
process.env.DOTENV_CONFIG_PATH = empty;
process.env.TELEGRAPH_EVM_PRIVATE_KEY = "0x" + "11".repeat(32);
process.env.USDC_ADDRESS = "0xcc194e1a843B658526D0D5C431f670028582Ae17";
process.env.EVM_NETWORK = "eip155:11155111";
process.env.PURSE_LEDGER = process.argv[2];
process.env.PURSE_MAX_PER_CALL_USD = "0.05";
process.env.PURSE_DAILY_CAP_USD = "0.05";
process.env.PURSE_WINDOW_CAP_USD = "0";
process.env.PURSE_TIMEOUT_MS = "5000";
process.env.PURSE_PIN_MINERS = "";
process.env.PURSE_QUARANTINE_FAILS = "0";
globalThis.fetch = () => { throw new Error("network access from lock worker fixture is not allowed"); };

const purse = await import("../../src/purse.js");
const { config } = await import("../../src/config.js");
const PAY_TO = "0x72a70e949362670bf8bcead24efc5b8f950aa08b";
const template = `Telegraph Escrow Payment\n\nWallet: {from}\nPay To: ${PAY_TO}\nNetwork: eip155:11155111\nAmount: 50000 uUSDC\nResource: /v1/ask\nNonce: {nonce}\nValid After: {validAfter}\nValid Before: {validBefore}`;
const delayMs = Number(process.argv[3] || "800");
const hang = process.argv[4] === "hang";
const goFile = process.argv[5] || "";
const challenge = { accepts: [{ scheme: "escrow", network: config.evmNetwork, payTo: PAY_TO, amount: "50000", extra: { resource: "/v1/ask", message: template } }] };
const transport = async (input: any, init?: any): Promise<Response> => {
  const req = new Request(input, init);
  if (!req.headers.has("X-PAYMENT")) return new Response(JSON.stringify(challenge), { status: 402, headers: { "content-type": "application/json" } });
  console.log(`SIGNED ${process.pid}`);
  if (hang) return new Promise<Response>(() => undefined);
  await new Promise((r) => setTimeout(r, delayMs));
  return new Response(JSON.stringify({ result: "1", miner_id: "m1", cost_usd: 0.05 }), { status: 200, headers: { "content-type": "application/json" } });
};
purse.setPaidTransport(transport);
console.log(`READY ${process.pid}`);
if (goFile) while (!fs.existsSync(goFile)) await new Promise((r) => setTimeout(r, 10));
try {
  await purse.ask({ intent: "CRYPTO_PRICE_USD", params: { symbol: "BTC" }, why: "lock worker" });
  console.log(`PAID ${process.pid}`);
} catch (e: any) {
  console.log(`${e?.constructor?.name || "Error"} ${process.pid}: ${e?.message || e}`);
}
process.exit(0);
