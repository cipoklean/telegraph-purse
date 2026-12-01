import fs from "node:fs";
import path from "node:path";

/** Create or repair the key file. The chmod comes before any key material is written. */
export function ensureEnvFile(root: string, makeKey: () => string): { key: string; generated: boolean } {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) fs.copyFileSync(path.join(root, ".env.example"), envPath);
  fs.chmodSync(envPath, 0o600);
  let env = fs.readFileSync(envPath, "utf8");
  let key = env.match(/^TELEGRAPH_EVM_PRIVATE_KEY=(0x[0-9a-fA-F]{64})\s*$/m)?.[1];
  if (key) return { key, generated: false };
  key = makeKey();
  env = /^TELEGRAPH_EVM_PRIVATE_KEY=.*$/m.test(env)
    ? env.replace(/^TELEGRAPH_EVM_PRIVATE_KEY=.*$/m, `TELEGRAPH_EVM_PRIVATE_KEY=${key}`)
    : env + `\nTELEGRAPH_EVM_PRIVATE_KEY=${key}\n`;
  fs.writeFileSync(envPath, env, { mode: 0o600 });
  return { key, generated: true };
}
