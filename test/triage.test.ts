import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Triage tests run entirely in replay mode: no purse import, no wallet, no spend.
const networkCalls: string[] = [];
globalThis.fetch = ((input: any) => {
  networkCalls.push(String(input?.url ?? input));
  throw new Error("network access is not allowed in this test");
}) as typeof fetch;

const triage = await import("../usecases/vendor-assurance/triage.js");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(HERE, "..", "usecases", "vendor-assurance", "config");
const estates = {
  retail: JSON.parse(fs.readFileSync(path.join(CONFIG, "estate-retail.json"), "utf8")),
  pharma: JSON.parse(fs.readFileSync(path.join(CONFIG, "estate-pharma.json"), "utf8")),
};
const incidents = JSON.parse(fs.readFileSync(path.join(CONFIG, "incidents.json"), "utf8")).incidents;

test("importing the triage engine makes no network call", () => {
  assert.deepEqual(networkCalls, []);
});

test("the labeled incident set measures 40/40 in replay mode", () => {
  const rows = triage.measure(estates, incidents);
  assert.equal(rows.length, 8);
  for (const row of rows) {
    assert.equal(row.score, row.total, `${row.id} should score full marks: ${JSON.stringify(row.checks)}`);
  }
});

test("a carrier outage derives per-store impact proportional to revenue", () => {
  const incident = incidents.find((i: any) => i.id === "retail-01");
  const d = triage.triage(estates.retail, incident, incident.evidence_replay);
  assert.equal(d.cause.cause, "carrier");
  assert.equal(d.top_priority_capability, "payments");
  const payments = d.impact.payments;
  // Three of four stores down: 75% of the payments revenue per hour.
  assert.equal(payments.fraction, 0.75);
  assert.equal(payments.impact_per_hour_usd, Math.round(41200 * 0.75));
});

test("corroborated vendor non-compliance with a green network is an external incident", () => {
  const incident = incidents.find((i: any) => i.id === "retail-02");
  const d = triage.triage(estates.retail, incident, incident.evidence_replay);
  assert.equal(d.cause.cause, "external-vendor");
  assert.equal(d.cause.detail, "stripe.com");
  assert.equal(d.naive.incident_visible, false);
  assert.equal(d.credit["sa-stripe"].verdict, "valid");
  assert.equal(d.credit["sa-carrier-north"].verdict, "invalid");
});

test("uncorroborated vendor evidence does not create an external cause", () => {
  const incident = incidents.find((i: any) => i.id === "retail-02");
  // Same incident, but the second miner rejected the bad SLA reading.
  const evidence = { "sla:stripe.com": { uptime_pct: 98.71, sla_target_pct: 99.99, compliant: false, corroborated: false } };
  const d = triage.triage(estates.retail, incident, evidence);
  assert.notEqual(d.cause.cause, "external-vendor");
  assert.equal(d.credit["sa-stripe"].verdict, "invalid");
});

test("credit claims respect the monthly downtime allowance", () => {
  const incident = incidents.find((i: any) => i.id === "retail-03");
  const d = triage.triage(estates.retail, incident, {});
  // 15 minutes down against a 99.95% target (21.6 min allowance): inside allowance.
  assert.equal(d.credit["sa-carrier-midwest"].verdict, "invalid");
  assert.equal(d.credit["sa-carrier-midwest"].downtime_min, 15);
  // The same incident with 30 minutes down would be a valid claim.
  const longer = { ...incident, telemetry: [{ ...incident.telemetry[0], duration_min: 30 }] };
  const d2 = triage.triage(estates.retail, longer, {});
  assert.equal(d2.credit["sa-carrier-midwest"].verdict, "valid");
});

test("a credit claim dies when the cause is not the provider, even with downtime on its links", () => {
  const incident = incidents.find((i: any) => i.id === "retail-04");
  const d = triage.triage(estates.retail, incident, incident.evidence_replay);
  assert.equal(d.cause.cause, "device-vulnerability");
  assert.equal(d.credit["sa-carrier-north"].verdict, "invalid");
  assert.match(d.credit["sa-carrier-north"].reason, /cause is device-vulnerability/);
});

test("device reloads plus a corroborated critical CVE classify as a vulnerability incident", () => {
  const incident = incidents.find((i: any) => i.id === "retail-04");
  const d = triage.triage(estates.retail, incident, incident.evidence_replay);
  assert.equal(d.cause.cause, "device-vulnerability");
  assert.match(d.cause.detail, /CVE-2023-20198/);
});

test("storm evidence plus flapping links classifies as environmental", () => {
  const incident = incidents.find((i: any) => i.id === "pharma-04");
  const d = triage.triage(estates.pharma, incident, incident.evidence_replay);
  assert.equal(d.cause.cause, "environmental");
  assert.equal(d.credit["sa-carrier-cincy"].verdict, "invalid");
});

test("a server down with a green network is an internal device incident that naive monitoring still sees", () => {
  const incident = incidents.find((i: any) => i.id === "pharma-03");
  const d = triage.triage(estates.pharma, incident, {});
  assert.equal(d.cause.cause, "internal-device");
  assert.equal(d.naive.incident_visible, true);
  assert.equal(d.top_priority_capability, "prescription-processing");
});

test("buyEvidence corroborates bad readings with a second miner and rejects disagreement", async () => {
  const calls: any[] = [];
  const ask = async (input: any) => {
    await Promise.resolve();
    calls.push(input);
    const bad = input.miner === "103007";
    return {
      result: bad
        ? { uptime_pct: 98.1, sla_target_pct: 99.99, compliant: false }
        : { uptime_pct: 100, sla_target_pct: 99.99, compliant: true },
      receipt: { miner_id: input.miner, cost_usd: 0.01, receipt_hash: `0x${input.miner}` },
    };
  };
  const { evidence } = await triage.buyEvidence(ask, { kind: "sla", service: "stripe.com", period: "30d", miners: ["103007", "7606"] });
  assert.equal(calls.length, 2, "a bad reading buys a second opinion");
  assert.equal(evidence.corroborated, false, "the verifier disagreed, so the finding is rejected");
  assert.equal(evidence.rejected, true);
  assert.equal(evidence.receipts.length, 2);
});

test("buyEvidence trusts a healthy reading without a second buy", async () => {
  const calls: any[] = [];
  const ask = async (input: any) => {
    await Promise.resolve();
    calls.push(input);
    return { result: { uptime_pct: 100, sla_target_pct: 99.99, compliant: true }, receipt: { miner_id: input.miner, cost_usd: 0.01, receipt_hash: "0x1" } };
  };
  const { evidence } = await triage.buyEvidence(ask, { kind: "sla", service: "stripe.com", period: "30d", miners: ["103007", "7606"] });
  assert.equal(calls.length, 1);
  assert.equal(evidence.corroborated, true);
});

test("downtime allowance arithmetic: 99.9% is 43.2 minutes per 30-day month", () => {
  // 99.9% over 30 days leaves 43.2 minutes; the retail-01 downtime of 240 min is a valid claim.
  const incident = incidents.find((i: any) => i.id === "retail-01");
  const d = triage.triage(estates.retail, incident, incident.evidence_replay);
  assert.equal(d.credit["sa-carrier-north"].verdict, "valid");
  assert.equal(d.credit["sa-carrier-north"].allowance_min, 43.2);
});
