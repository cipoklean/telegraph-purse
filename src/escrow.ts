/**
 * Telegraph escrow payment rail: same engine ask, same intent/params, but the
 * 402 is answered by an EIP-191 personal_sign over the node's own message
 * template instead of an on-chain x402 settlement. No facilitator round trip;
 * billing lands in the epoch's ledger root.
 */
import type { privateKeyToAccount } from "viem/accounts";

/** Thrown when the spend guard refuses the quoted price, before anything is signed. */
export class EscrowBlocked extends Error {}

interface EscrowAccepts {
  scheme?: string;
  network?: string;
  payTo?: string;
  amount?: string | number;
  extra?: { message?: string; resource?: string };
}

const b64json = (v: string | null) => {
  if (!v) return undefined;
  try { return JSON.parse(Buffer.from(v, "base64").toString("utf8")); } catch { return undefined; }
};

async function challengeAccepts(res: Response): Promise<EscrowAccepts[] | null> {
  const ch = b64json(res.headers.get("PAYMENT-REQUIRED"));
  if (ch?.accepts) return ch.accepts;
  try {
    const body = await res.clone().json() as { accepts?: EscrowAccepts[] };
    return body?.accepts ?? null;
  } catch {
    return null;
  }
}

type Account = ReturnType<typeof privateKeyToAccount>;

const TEMPLATE = /^Telegraph Escrow Payment\n\nWallet: \{from\}\nPay To: (0x[0-9a-fA-F]{40})\nNetwork: ([a-z0-9-]+:[A-Za-z0-9]+)\nAmount: ([1-9]\d{0,11}) uUSDC\nResource: (\/[\w./-]{1,200})\nNonce: \{nonce\}\nValid After: \{validAfter\}\nValid Before: \{validBefore\}$/;

/**
 * Returns a fetch compatible with wrapFetchWithPayment: sends the request once,
 * and on a 402 finds the `scheme:"escrow"` accepts entry, runs the spend guard
 * on the template's quoted amount, signs the message and retries with the
 * X-PAYMENT header. If the node offers no escrow entry the 402 is returned
 * untouched so the caller can fall back to another rail.
 */
export function wrapFetchWithEscrow(
  transport: typeof fetch,
  account: () => Account,
  checkSpend: (usd: number) => string | null,
  expectedNetwork = "eip155:11155111",
  payToAllowlist: string[] = [],
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await transport(input, init);
    if (res.status !== 402) return res;

    const esc = (await challengeAccepts(res))?.find((a) => a.scheme === "escrow" && a.extra?.message);
    if (!esc?.extra?.message) return res;

    // The template is untrusted node input. Sign only the exact Telegraph shape and
    // cross-check every security-bearing field against the accepts entry.
    const m = esc.extra.message.match(TEMPLATE);
    if (!m) throw new EscrowBlocked("the escrow template is not the exact Telegraph payment template; refusing to sign");
    const [, templatePayTo, templateNetwork, amount, resource] = m;
    if (templatePayTo.toLowerCase() !== String(esc.payTo).toLowerCase())
      throw new EscrowBlocked(`escrow template payTo ${templatePayTo} does not match accepts payTo ${esc.payTo}; refusing to sign`);
    if (templateNetwork !== esc.network)
      throw new EscrowBlocked(`escrow template network ${templateNetwork} does not match accepts network ${esc.network}; refusing to sign`);
    if (esc.network !== expectedNetwork) throw new EscrowBlocked(`escrow network ${esc.network} is not ${expectedNetwork}; refusing to sign`);
    if (esc.amount !== undefined && String(esc.amount) !== amount)
      throw new EscrowBlocked(`escrow accepts amount ${esc.amount} does not match template amount ${amount}; refusing to sign`);
    if (esc.extra.resource !== undefined && esc.extra.resource !== resource)
      throw new EscrowBlocked(`escrow resource ${esc.extra.resource} does not match template resource ${resource}; refusing to sign`);
    if (payToAllowlist.length && !payToAllowlist.includes(String(esc.payTo).toLowerCase()))
      throw new EscrowBlocked(`escrow payTo ${esc.payTo} is not in PURSE_ESCROW_PAYTO; refusing to sign`);

    const blocked = checkSpend(Number(amount) / 1e6);
    if (blocked) throw new EscrowBlocked(blocked);

    const now = Math.floor(Date.now() / 1000);
    const authorization = {
      from: account().address.toLowerCase(), // the node lowercases before verifying
      to: esc.payTo,
      value: amount,                         // exact quoted amount, read off the signed template
      validAfter: String(now - 5),
      validBefore: String(now + 100),        // the window may not exceed 2 minutes
      nonce: crypto.randomUUID(),            // remembered across nodes; never reuse
    };
    const message = esc.extra.message
      .replace("{from}", authorization.from)
      .replace("{nonce}", authorization.nonce)
      .replace("{validAfter}", authorization.validAfter)
      .replace("{validBefore}", authorization.validBefore);
    if (message.includes("{") || message.includes("}"))
      throw new EscrowBlocked("the escrow challenge template has a placeholder the purse cannot fill; refusing to sign");
    const signature = await account().signMessage({ message });

    const payment = Buffer.from(JSON.stringify({
      x402Version: 2, scheme: "escrow", network: esc.network,
      payload: { signature, authorization },
    })).toString("base64");
    const headers = new Headers(new Request(input, init).headers);
    headers.set("X-PAYMENT", payment); // escrow is read from X-PAYMENT, never PAYMENT-SIGNATURE
    return transport(input, { ...init, headers });
  };
}
