#!/usr/bin/env node
/**
 * Vendor assurance triage: rank a network incident by business impact, work out
 * what caused it, and decide which service-credit claims hold up.
 *
 * The network estate is simulated (Statseeker-shaped fixtures). What is real is
 * the external evidence: in --live mode every vendor, certificate, CVE or storm
 * check is bought through the Telegraph purse with a second-miner corroboration,
 * exactly like the watch packs. In replay mode the engine reads recorded evidence
 * instead, so measurement and tests are deterministic and cost nothing.
 *
 *   node usecases/vendor-assurance/triage.js --incident retail-01 --replay
 *   node usecases/vendor-assurance/triage.js --measure
 *   node usecases/vendor-assurance/triage.js --incident retail-02 --live
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const USAGE = `Vendor assurance triage (testnet evidence through Telegraph).

Usage:
  node usecases/vendor-assurance/triage.js --incident <id> [--live|--replay]
  node usecases/vendor-assurance/triage.js --measure
  node usecases/vendor-assurance/triage.js --help

Options:
  --incident <id>   Incident id from config/incidents.json
  --live            Buy the evidence plan through the purse (real test USDC, caps apply)
  --replay          Use the recorded evidence_replay values (default; costs nothing)
  --measure         Score every incident in replay mode against its known answers
  --out <path>      Also write the diagnosis JSON to a file
`;

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function minutesOfDowntimeAllowance(slaTargetPct) {
  // Minutes per 30-day month a provider may fail before it owes service credits.
  return (1 - slaTargetPct / 100) * 30 * 24 * 60;
}

/** Which capabilities are hit, and how hard, derived from the telemetry alone. */
export function deriveImpact(estate, telemetry) {
  const downLinks = new Map();
  const deviceFaults = new Map();
  for (const t of telemetry) {
    if (t.kind === "link" && (t.value === "down" || t.value === "flapping")) downLinks.set(t.id, t);
    if (t.kind === "device" && (t.value === "down" || t.metric === "reloads")) deviceFaults.set(t.id, t);
  }
  const sites = estate.sites;
  const stores = sites.filter((s) => s.kind === "store" || s.kind === "pharmacy");
  const impact = {};
  for (const [capability, meta] of Object.entries(estate.capabilities)) {
    const svc = estate.services[capability];
    if (!svc) continue;
    const dep = svc.depends || {};
    const sharesLinkKind = (linkId) => estate.links.find((l) => l.id === linkId)?.kind;
    const affectedSites = [];
    let sharedDown = false;
    // Shared infrastructure: a distribution-centre link or a core server hurts every site at once.
    for (const linkId of dep.links ? [] : []) void linkId;
    for (const [linkId] of downLinks) {
      const link = estate.links.find((l) => l.id === linkId);
      if (!link) continue;
      if ((dep.links || []).includes(link.kind)) {
        if (link.kind === "wan-dc") sharedDown = true;
        else {
          const site = sites.find((s) => (s.links || []).includes(linkId));
          if (site) affectedSites.push(site.id);
        }
      }
      void sharesLinkKind;
    }
    for (const devId of dep.devices || []) {
      if (deviceFaults.has(devId)) sharedDown = true;
    }
    const storeCount = Math.max(stores.length, 1);
    // Store-scoped capabilities degrade per site; shared ones are chain-wide binary.
    const storeFraction = affectedSites.length / storeCount;
    const fraction = Math.max(sharedDown ? 1 : 0, storeFraction);
    impact[capability] = {
      fraction,
      revenue_per_hour_usd: meta.revenue_per_hour_usd,
      impact_per_hour_usd: Math.round(meta.revenue_per_hour_usd * fraction),
      affected_sites: affectedSites,
      shared_outage: sharedDown,
    };
  }
  return impact;
}

/** External evidence can degrade a capability chain-wide even when the network is green. */
export function applyExternalEvidence(estate, impact, evidence) {
  for (const [capability, svc] of Object.entries(estate.services)) {
    for (const ext of svc.depends?.external || []) {
      const ev = evidence[`sla:${ext}`];
      if (ev && ev.corroborated && (ev.compliant === false || (typeof ev.uptime_pct === "number" && typeof ev.sla_target_pct === "number" && ev.uptime_pct < ev.sla_target_pct))) {
        const cur = impact[capability];
        const fraction = Math.max(cur?.fraction || 0, 0.6); // degraded, not hard-down
        const meta = estate.capabilities[capability];
        impact[capability] = {
          ...(cur || {}),
          fraction,
          revenue_per_hour_usd: meta.revenue_per_hour_usd,
          impact_per_hour_usd: Math.round(meta.revenue_per_hour_usd * fraction),
          external_degraded: ext,
        };
      }
    }
  }
  return impact;
}

/** The order a network-only monitor would see: raw alarm weight, no business meaning. */
export function naiveOrdering(estate, telemetry) {
  const weights = { down: 3, flapping: 1, reloads: 1 };
  let score = 0;
  for (const t of telemetry) {
    if (t.kind === "link" && t.value !== "up") score += weights[t.value] || 1;
    if (t.kind === "device") score += t.metric === "reloads" ? Number(t.value) || 1 : 3;
  }
  return { network_alarm_score: score, incident_visible: score > 0 };
}

export function businessOrdering(impact) {
  return Object.entries(impact)
    .sort((a, b) => b[1].impact_per_hour_usd - a[1].impact_per_hour_usd)
    .map(([capability, i]) => ({ capability, ...i }))
    .filter((i) => i.impact_per_hour_usd > 0);
}

/** Classify the cause from telemetry plus corroborated external evidence. */
export function classifyCause(estate, telemetry, evidence) {
  const downLinks = telemetry.filter((t) => t.kind === "link" && t.value === "down");
  const flapping = telemetry.filter((t) => t.kind === "link" && t.value === "flapping");
  const reloads = telemetry.filter((t) => t.kind === "device" && t.metric === "reloads");
  const deviceDown = telemetry.filter((t) => t.kind === "device" && t.value === "down");

  // A device-firmware angle first: reload storms plus a corroborated critical CVE.
  if (reloads.length) {
    const cve = Object.entries(evidence).find(([k, v]) => k.startsWith("cve:") && v.corroborated && (v.severity === "CRITICAL" || Number(v.cvss_score) >= 9));
    if (cve) {
      const firmwares = [...new Set(reloads.map((r) => estate.devices.find((d) => d.id === r.id)?.firmware).filter(Boolean))];
      return { cause: "device-vulnerability", detail: `firmware ${firmwares.join("/")} exposed to ${cve[0].slice(4)}`, evidence: cve[0] };
    }
  }
  // Corroborated vendor non-compliance with a clean network is an external incident.
  const vendorBad = Object.entries(evidence).find(([k, v]) => k.startsWith("sla:") && v.corroborated && v.compliant === false);
  if (vendorBad && !downLinks.length) {
    return { cause: "external-vendor", detail: vendorBad[0].slice(4), evidence: vendorBad[0] };
  }
  // Storm evidence plus flapping links points outside the network entirely.
  const storm = Object.entries(evidence).find(([k, v]) => k.startsWith("storm:") && v.corroborated && (v.risk_level === "high" || Number(v.risk_score) >= 0.6));
  if (storm && flapping.length && !downLinks.length) {
    return { cause: "environmental", detail: "storm", evidence: storm[0] };
  }
  // Hard link failures grouped by provider are a carrier incident.
  if (downLinks.length || flapping.length) {
    const providers = [...new Set([...downLinks, ...flapping].map((t) => estate.links.find((l) => l.id === t.id)?.provider).filter(Boolean))];
    return { cause: "carrier", detail: providers.join("/") || "unknown-carrier" };
  }
  if (deviceDown.length) {
    return { cause: "internal-device", detail: deviceDown.map((d) => d.id).join("/") };
  }
  return { cause: "unknown", detail: "no matching pattern" };
}

/** Service-credit verdicts: what the evidence supports, claim by claim. */
export function creditVerdicts(estate, telemetry, cause) {
  const verdicts = {};
  for (const agreement of estate.agreements) {
    if (agreement.kind === "wan-link") {
      const links = estate.links.filter((l) => l.sla_ref === agreement.id).map((l) => l.id);
      const downtime = Math.max(0, ...telemetry.filter((t) => t.kind === "link" && links.includes(t.id)).map((t) => t.duration_min || 0));
      const allowance = minutesOfDowntimeAllowance(agreement.sla_target_pct);
      const causedByCarrier = cause.cause === "carrier" && cause.detail.includes(agreement.provider);
      verdicts[agreement.id] = {
        verdict: causedByCarrier && downtime > allowance ? "valid" : "invalid",
        downtime_min: downtime,
        allowance_min: Math.round(allowance * 10) / 10,
        reason: !causedByCarrier
          ? `cause is ${cause.cause}, not ${agreement.provider}`
          : downtime > allowance
            ? `${downtime} min down exceeds the ${Math.round(allowance)} min monthly allowance at ${agreement.sla_target_pct}%`
            : `${downtime} min down is inside the ${Math.round(allowance)} min monthly allowance at ${agreement.sla_target_pct}%`,
      };
    } else if (agreement.kind === "external-saas") {
      const evidenceHit = cause.cause === "external-vendor" && cause.detail === agreement.service;
      verdicts[agreement.id] = {
        verdict: evidenceHit ? "valid" : "invalid",
        reason: evidenceHit
          ? `corroborated Telegraph evidence shows ${agreement.service} non-compliant during the incident`
          : `no corroborated evidence of ${agreement.service} non-compliance`,
      };
    }
  }
  return verdicts;
}

export function triage(estate, incident, evidence) {
  let impact = deriveImpact(estate, incident.telemetry);
  impact = applyExternalEvidence(estate, impact, evidence);
  const cause = classifyCause(estate, incident.telemetry, evidence);
  const ordering = businessOrdering(impact);
  const naive = naiveOrdering(estate, incident.telemetry);
  const credit = creditVerdicts(estate, incident.telemetry, cause);
  return {
    incident: incident.id,
    title: incident.title,
    cause,
    priority_order: ordering,
    top_priority_capability: ordering[0]?.capability || null,
    naive,
    credit,
    impact,
  };
}

export function renderDiagnosis(d, estate) {
  const lines = [];
  lines.push(`# ${d.incident}: ${d.title}`);
  lines.push("");
  lines.push(`cause: ${d.cause.cause} — ${d.cause.detail}`);
  lines.push("");
  lines.push("recovery order by business impact:");
  for (const p of d.priority_order) {
    lines.push(`  ${p.capability}: $${p.impact_per_hour_usd.toLocaleString()}/hour at risk${p.external_degraded ? ` (external dependency ${p.external_degraded} degraded)` : ""}${p.shared_outage ? " (chain-wide)" : ""}`);
  }
  if (!d.priority_order.length) lines.push("  (no capability impact derived)");
  lines.push("");
  lines.push(`network-only monitoring would ${d.naive.incident_visible ? `see an incident (alarm score ${d.naive.network_alarm_score})` : "see NOTHING — every interface is green"}`);
  lines.push("");
  lines.push("service-credit verdicts:");
  for (const [id, v] of Object.entries(d.credit)) {
    const agreement = estate.agreements.find((a) => a.id === id);
    lines.push(`  ${id} (${agreement?.provider}): ${v.verdict.toUpperCase()} — ${v.reason}`);
  }
  return lines.join("\n");
}

/** Offline measurement: run every incident in replay mode and score against known answers. */
export function measure(estates, incidents) {
  const rows = [];
  for (const incident of incidents) {
    const estate = estates[incident.estate];
    const d = triage(estate, incident, incident.evidence_replay || {});
    const exp = incident.expect;
    const checks = {
      cause: d.cause.cause === exp.cause,
      cause_detail: exp.cause_detail ? d.cause.detail.includes(exp.cause_detail.split(" ")[0]) : true,
      top_priority: d.top_priority_capability === exp.top_priority_capability,
      credit: Object.entries(exp.credit || {}).every(([id, v]) => d.credit[id]?.verdict === v),
      naive_misses: exp.naive_misses_incident ? d.naive.incident_visible === false : true,
    };
    const score = Object.values(checks).filter(Boolean).length;
    const total = Object.keys(checks).length;
    rows.push({ id: incident.id, checks, score, total, diagnosis: d });
  }
  return rows;
}

export function renderMeasure(rows) {
  const lines = ["# Triage measurement — replay mode, no spend", ""];
  lines.push("| incident | cause | detail | priority | credits | naive gap | score |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const r of rows) {
    const mark = (b) => (b ? "✓" : "✗");
    lines.push(`| ${r.id} | ${mark(r.checks.cause)} | ${mark(r.checks.cause_detail)} | ${mark(r.checks.top_priority)} | ${mark(r.checks.credit)} | ${mark(r.checks.naive_misses)} | ${r.score}/${r.total} |`);
  }
  const totalScore = rows.reduce((a, r) => a + r.score, 0);
  const totalMax = rows.reduce((a, r) => a + r.total, 0);
  lines.push("");
  lines.push(`overall: ${totalScore}/${totalMax} checks correct across ${rows.length} incidents`);
  return lines.join("\n");
}

/** Buy one evidence item through the purse with second-miner corroboration. */
export async function buyEvidence(ask, item) {
  const plans = {
    sla: { intent: "SLA_COMPLIANCE_GENERAL", params: { service: item.service, period: item.period }, miners: item.miners || ["103007", "7606"] },
    cve: { intent: "CVE_LOOKUP_CVSS", params: { cve_id: item.cve_id }, miners: item.miners || [] },
    storm: { intent: "STORM_ALERT_GENERAL", params: { location: item.location, window_hours: item.window_hours || 24 }, miners: item.miners || [] },
  };
  const plan = plans[item.kind];
  if (!plan) throw new Error(`unknown evidence kind ${item.kind}`);
  const key = `${item.kind}:${item.service || item.cve_id || item.location}`;
  const askOnce = async (miner) => {
    const a = await ask({ intent: plan.intent, params: plan.params, ...(miner ? { miner } : {}), why: `vendor-assurance triage evidence: ${item.label || key}` });
    return { result: a.result, receipt: a.receipt };
  };
  const primary = await askOnce(plan.miners[0]);
  // A healthy answer needs no second opinion; a bad one must be corroborated.
  const r = primary.result || {};
  const bad = item.kind === "sla"
    ? r.compliant === false || (typeof r.uptime_pct === "number" && typeof r.sla_target_pct === "number" && r.uptime_pct < r.sla_target_pct)
    : item.kind === "cve"
      ? Number(r.cvss_score) >= 9 || r.severity === "CRITICAL"
      : r.risk_level === "high" || Number(r.risk_score) >= 0.6;
  const out = { ...(item.kind === "sla" ? { uptime_pct: r.uptime_pct, sla_target_pct: r.sla_target_pct, compliant: r.compliant } : item.kind === "cve" ? { cvss_score: r.cvss_score, severity: r.severity } : { risk_level: r.risk_level, risk_score: r.risk_score }), corroborated: !bad, receipts: [primary.receipt?.receipt_hash].filter(Boolean), miners: [primary.receipt?.miner_id].filter(Boolean) };
  if (bad) {
    try {
      const verify = await askOnce(plan.miners[1]);
      const v = verify.result || {};
      const vbad = item.kind === "sla"
        ? v.compliant === false || (typeof v.uptime_pct === "number" && typeof v.sla_target_pct === "number" && v.uptime_pct < v.sla_target_pct)
        : item.kind === "cve"
          ? Number(v.cvss_score) >= 9 || v.severity === "CRITICAL"
          : v.risk_level === "high" || Number(v.risk_score) >= 0.6;
      out.corroborated = vbad;
      out.verifier = item.kind === "sla" ? { uptime_pct: v.uptime_pct, compliant: v.compliant } : item.kind === "cve" ? { cvss_score: v.cvss_score, severity: v.severity } : { risk_level: v.risk_level, risk_score: v.risk_score };
      out.receipts.push(verify.receipt?.receipt_hash);
      out.miners.push(verify.receipt?.miner_id);
      if (!vbad) out.rejected = true;
    } catch (e) {
      out.verification_error = String(e?.message || e).slice(0, 160);
    }
  }
  return { key, evidence: out };
}

export async function cli(argv) {
  const args = new Set(argv);
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (args.has("--help") || args.has("-h")) {
    console.log(USAGE);
    return 0;
  }
  const incidents = loadJson(path.join(HERE, "config", "incidents.json")).incidents;
  const estates = {
    retail: loadJson(path.join(HERE, "config", "estate-retail.json")),
    pharma: loadJson(path.join(HERE, "config", "estate-pharma.json")),
  };

  if (args.has("--measure")) {
    console.log(renderMeasure(measure(estates, incidents)));
    return 0;
  }

  const id = get("--incident");
  const incident = incidents.find((i) => i.id === id);
  if (!incident) {
    console.error(`triage: unknown incident ${id || "(none given)"}; known: ${incidents.map((i) => i.id).join(", ")}`);
    return 2;
  }
  const estate = estates[incident.estate];
  let evidence;
  let spent = 0;
  if (args.has("--live")) {
    const { ask } = await import("../../dist/purse.js");
    evidence = {};
    for (const item of incident.evidence_plan) {
      try {
        const { key, evidence: ev } = await buyEvidence(ask, item);
        evidence[key] = ev;
        spent += ev.receipts.length * 0.01;
      } catch (e) {
        evidence[`${item.kind}:${item.service || item.cve_id || item.location}`] = { error: String(e?.message || e).slice(0, 160) };
      }
    }
  } else {
    evidence = incident.evidence_replay || {};
  }
  const d = triage(estate, incident, evidence);
  console.log(renderDiagnosis(d, estate));
  if (args.has("--live")) {
    console.log("");
    console.log(`evidence bought live through Telegraph: ${JSON.stringify(evidence, null, 1)}`);
    console.log(`evidence spend: $${spent.toFixed(2)} test USDC`);
  }
  const out = get("--out");
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ diagnosis: d, evidence, spent_usd: spent, ts: new Date().toISOString() }, null, 1));
  }
  return 0;
}

// Run only when this file is the CLI entrypoint, never on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await cli(process.argv.slice(2));
}
