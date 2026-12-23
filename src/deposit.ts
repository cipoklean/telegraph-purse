// One-time escrow deposit: npm run deposit -- 2
// The default escrow rail needs USDC deposited in the node's ledger diamond
// before the first paid ask; without it the x402 fallback fails because the
// node's x402 offers no longer include Ethereum Sepolia.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, erc20Abi, formatUnits, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

// Pure: micro-USDC for a human USDC amount string. Decimals with up to 6
// places, greater than 0, at most 100 USDC; everything else throws.
export function parseDepositAmount(arg: string | undefined): bigint {
  const raw = (arg ?? "2").trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`amount must be a plain decimal number, got '${raw}'`);
  const frac = raw.split(".")[1] || "";
  if (frac.length > 6) throw new Error(`amount has ${frac.length} decimal places; USDC has 6`);
  const micro = parseUnits(raw, 6);
  if (micro <= 0n) throw new Error("amount must be greater than 0");
  if (micro > parseUnits("100", 6)) throw new Error("amount must be at most 100 USDC");
  return micro;
}

const diamondAbi = [
  { type: "function", name: "depositUSDC", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
] as const;

async function main() {
  const amount = parseDepositAmount(process.argv[2]);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) throw new Error("no .env — run npm run setup first");
  const env = fs.readFileSync(envPath, "utf8");
  const key = env.match(/^TELEGRAPH_EVM_PRIVATE_KEY=(0x[0-9a-fA-F]{64})/m)?.[1];
  if (!key) throw new Error("no TELEGRAPH_EVM_PRIVATE_KEY in .env — run npm run setup first");
  const usdc = ((env.match(/^USDC_ADDRESS=(0x[0-9a-fA-F]{40})/m)?.[1]) || "0xcc194e1a843B658526D0D5C431f670028582Ae17") as `0x${string}`;
  const rpc = env.match(/^SEPOLIA_RPC=(\S+)/m)?.[1] || "https://ethereum-sepolia-rpc.publicnode.com";
  const nodeUrl = (env.match(/^TELEGRAPH_NODE_URL=(\S+)/m)?.[1] || "https://devnode.telegraphprotocol.com").replace(/\/$/, "");
  const diamond = (env.match(/^PURSE_ESCROW_PAYTO=(\S+)/m)?.[1]?.split(",")[0].trim() || "0x72a70e949362670bf8bcead24efc5b8f950aa08b") as `0x${string}`;

  const account = privateKeyToAccount(key as `0x${string}`);
  const pc = createPublicClient({ chain: sepolia, transport: http(rpc) });
  const chainId = await pc.getChainId();
  if (chainId !== 11155111) throw new Error(`wrong chain: expected Ethereum Sepolia (11155111), got ${chainId}`);

  const eth = await pc.getBalance({ address: account.address });
  if (eth === 0n) throw new Error("wallet has no Sepolia ETH for gas — fund it from a faucet first");
  const bal = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
  if (bal < amount) {
    throw new Error(`wallet holds ${formatUnits(bal, 6)} test USDC, less than the ${formatUnits(amount, 6)} deposit — run npm run setup to mint`);
  }

  const wc = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
  const allowance = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [account.address, diamond] });
  if (allowance < amount) {
    const approveHash = await wc.writeContract({ address: usdc, abi: erc20Abi, functionName: "approve", args: [diamond, amount] });
    const approveRcpt = await pc.waitForTransactionReceipt({ hash: approveHash });
    if (approveRcpt.status !== "success") throw new Error(`approve transaction reverted (${approveHash})`);
    console.log(`✓ approve tx    ${approveHash}`);
  } else {
    console.log("✓ allowance already covers the deposit; skipping approve");
  }

  const depositHash = await wc.writeContract({ address: diamond, abi: diamondAbi, functionName: "depositUSDC", args: [amount] });
  const depositRcpt = await pc.waitForTransactionReceipt({ hash: depositHash });
  if (depositRcpt.status !== "success") throw new Error(`depositUSDC transaction reverted (${depositHash})`);
  console.log(`✓ depositUSDC tx ${depositHash} (${formatUnits(amount, 6)} USDC)`);

  // Readback: the node credits the ledger account asynchronously.
  const deadline = Date.now() + 60_000;
  let visible = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${nodeUrl}/v1/ledger/account/${account.address}`);
      if (res.ok) {
        const body = (await res.json()) as { available?: string | number };
        const available = body?.available;
        if (available !== undefined && available !== null) {
          console.log(`✓ ledger account available: ${(Number(available) / 1e6).toFixed(6)} USDC (micro-USDC ${available})`);
          visible = true;
          break;
        }
      }
    } catch { /* node unreachable; keep polling until the deadline */ }
    await new Promise((r) => setTimeout(r, 4000));
  }
  if (!visible) console.log("! deposit confirmed on-chain but not visible in the ledger account yet — check GET /v1/ledger/account/" + account.address + " in a minute");
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  main().catch((e) => {
    console.error(`deposit failed: ${e.shortMessage || e.message}`);
    process.exitCode = 1;
  });
}
