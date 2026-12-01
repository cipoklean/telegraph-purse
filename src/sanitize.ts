/** Untrusted node and miner strings: flatten control/format characters before they reach a ledger row or alert. */
export function safeText(v: unknown, max = 120): string {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- intentionally String()-like for untrusted input
  const flat = String(v ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, max).join("");
}

/** Ids are machine tokens, not prose: anything outside the safe shape is absent. */
export function safeId(v: unknown, max = 100): string {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- intentionally String()-like for untrusted input
  const s = String(v ?? "");
  return s.length <= max && /^[A-Za-z0-9][\w.:-]*$/.test(s) ? s : "";
}

export function safeEpoch(v: unknown): number | string | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === "string" && /^\d{1,15}$/.test(v)) return v;
  return undefined;
}
