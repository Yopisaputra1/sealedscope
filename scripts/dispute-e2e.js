// SealedScope dispute E2E — LOCAL MOCK ONLY.
// Run: node scripts/dispute-e2e.js
//
// No live credentials, no network, no Supabase, no chain. This is an
// in-memory model of the dispute rules that migration-role-profiles.sql
// + migration-triage-lifecycle.sql enforce server-side, so the flow
// can be exercised end to end on a laptop:
//
//   report decided (approve/reject/duplicate)
//     -> Hunter files ONE dispute with new evidence (>= 10 chars)
//     -> payout is FROZEN while the dispute is open (claim blocked)
//     -> original decider CANNOT resolve their own decision
//     -> a second reviewer (assigned Triager) upholds or overturns
//        with a written reason (>= 3 chars)
//     -> upheld: original decision stands, freeze lifts
//        overturned: report must be re-decided; freeze stays until
//        the fresh decision lands
//
// Honest limit: the freeze here is a state-machine model of the web
// payout state. On-chain, an already-approved entitlement can still
// be claimed from the vault contract; the web layer is what must not
// present it as payable while a dispute is open. Nothing in this
// script touches a real report, wallet or database.
"use strict";

function createWorld() {
  return {
    reports: new Map(),   // id -> report
    disputes: new Map(),  // id -> dispute
    decisions: [],        // append-only decision log
    seq: 0,
  };
}

function decide(world, report, actor, status, reason) {
  if (!["approved", "rejected", "duplicate"].includes(status))
    throw new Error("decision status must be approved/rejected/duplicate");
  if (String(reason || "").trim().length < 3)
    throw new Error("a written decision reason is required");
  report.status = status;
  report.decidedBy = actor;
  world.decisions.push({
    reportId: report.id, decision: status, decidedBy: actor,
    reason: String(reason).trim(),
  });
  // A fresh decision after an overturn lifts the payout freeze.
  if (report.disputeId) {
    const d = world.disputes.get(report.disputeId);
    if (d && d.status === "overturned") report.payoutFrozen = false;
  }
  return report;
}

function addReport(world, { id, researcherId, projectId, triagers }) {
  const report = {
    id, researcherId, projectId,
    triagers: new Set(triagers || []),
    status: "submitted", decidedBy: null,
    disputeId: null, payoutFrozen: false, claimed: false,
  };
  world.reports.set(id, report);
  return report;
}

// Mirrors report_disputes_insert RLS + guard_dispute_insert:
// own report only, only after a decision, once per report,
// reason 10..2000 chars, outcome cannot be preset.
function fileDispute(world, { reportId, researcherId, reason }) {
  const report = world.reports.get(reportId);
  if (!report) throw new Error("report not found");
  if (report.researcherId !== researcherId)
    throw new Error("only the report's Hunter can dispute it");
  if (!["approved", "rejected", "duplicate"].includes(report.status))
    throw new Error("disputes open only after an approve/reject/duplicate decision");
  if (report.disputeId)
    throw new Error("one appeal per report — this report was already disputed");
  const text = String(reason || "").trim();
  if (text.length < 10 || text.length > 2000)
    throw new Error("appeal reason must be 10-2000 characters of new evidence");
  const dispute = {
    id: "dispute-" + (++world.seq),
    reportId, researcherId, reason: text,
    status: "open", resolvedBy: null, resolutionReason: null,
  };
  world.disputes.set(dispute.id, dispute);
  report.disputeId = dispute.id;
  report.payoutFrozen = true; // claim blocked while open
  return dispute;
}

// Mirrors resolve_dispute(): assigned Triager, never the original
// decider, outcome upheld/overturned, written reason, once.
function resolveDispute(world, { disputeId, actor, outcome, reason }) {
  const dispute = world.disputes.get(disputeId);
  if (!dispute) throw new Error("dispute not found");
  if (!["upheld", "overturned"].includes(outcome))
    throw new Error("outcome must be upheld or overturned");
  if (String(reason || "").trim().length < 3)
    throw new Error("a written resolution reason is required");
  if (dispute.status !== "open")
    throw new Error("dispute is already resolved");
  const report = world.reports.get(dispute.reportId);
  if (!report.triagers.has(actor))
    throw new Error("only a Triager assigned to this project can resolve its disputes");
  if (report.decidedBy === actor)
    throw new Error("the original decider cannot review their own decision — a second reviewer must resolve");
  dispute.status = outcome;
  dispute.resolvedBy = actor;
  dispute.resolutionReason = String(reason).trim();
  if (outcome === "upheld") {
    report.payoutFrozen = false; // original decision stands
  }
  // Overturned: freeze stays until decide() logs a fresh decision.
  return dispute;
}

function claimPayout(world, reportId, researcherId) {
  const report = world.reports.get(reportId);
  if (!report) throw new Error("report not found");
  if (report.researcherId !== researcherId)
    throw new Error("only the report's Hunter can claim");
  if (report.payoutFrozen)
    throw new Error("payout frozen — a dispute is open or awaiting re-decision");
  if (report.status !== "approved")
    throw new Error("nothing to claim: report is " + report.status);
  if (report.claimed) throw new Error("already claimed once");
  report.claimed = true;
  report.status = "claimed";
  return report;
}

function runScenario(log) {
  const say = log || (t => console.log(t));
  const world = createWorld();
  const hunter = "hunter-1", triagerA = "triager-a", triagerB = "triager-b";

  // Path 1: rejected -> dispute -> second reviewer overturns ->
  // re-decide approved -> freeze lifts -> claim once.
  const r1 = addReport(world, {
    id: "report-1", researcherId: hunter, projectId: "project-a",
    triagers: [triagerA, triagerB],
  });
  decide(world, r1, triagerA, "rejected", "PoC does not reproduce on the pinned version.");
  say("1. report-1 rejected by triager-a (written reason logged)");
  const d1 = fileDispute(world, {
    reportId: "report-1", researcherId: hunter,
    reason: "New evidence: PoC reproduces on the pinned version, trace attached.",
  });
  say("2. Hunter filed dispute " + d1.id + "; payoutFrozen=" + r1.payoutFrozen);
  try {
    resolveDispute(world, {
      disputeId: d1.id, actor: triagerA, outcome: "upheld",
      reason: "My decision was right.",
    });
    throw new Error("original decider resolved own dispute — BUG");
  } catch (e) {
    say("3. Original decider blocked: " + e.message);
  }
  resolveDispute(world, {
    disputeId: d1.id, actor: triagerB, outcome: "overturned",
    reason: "Trace confirms the bug on the pinned version.",
  });
  say("4. Second reviewer overturned; payoutFrozen=" + r1.payoutFrozen +
      " (stays frozen until re-decision)");
  try {
    claimPayout(world, "report-1", hunter);
    throw new Error("claim succeeded while frozen — BUG");
  } catch (e) {
    say("5. Claim while frozen blocked: " + e.message);
  }
  decide(world, r1, triagerB, "approved", "Valid after appeal; tier assigned blind.");
  say("6. Re-decided approved by triager-b; payoutFrozen=" + r1.payoutFrozen);
  claimPayout(world, "report-1", hunter);
  say("7. Hunter claimed once; status=" + r1.status);

  // Path 2: approved -> dispute -> upheld -> freeze lifts, claim ok.
  const r2 = addReport(world, {
    id: "report-2", researcherId: hunter, projectId: "project-a",
    triagers: [triagerA, triagerB],
  });
  decide(world, r2, triagerA, "approved", "Valid, in scope, reproducible.");
  const d2 = fileDispute(world, {
    reportId: "report-2", researcherId: hunter,
    reason: "Tier looks low for the impact shown in the PoC.",
  });
  say("8. report-2 approved, dispute filed; payoutFrozen=" + r2.payoutFrozen);
  resolveDispute(world, {
    disputeId: d2.id, actor: triagerB, outcome: "upheld",
    reason: "Impact is bounded by the per-user cap; tier stands.",
  });
  say("9. Second reviewer upheld; payoutFrozen=" + r2.payoutFrozen);
  claimPayout(world, "report-2", hunter);
  say("10. Hunter claimed report-2; status=" + r2.status);
  say("Dispute E2E mock: all steps passed (local only, no live data).");
  return world;
}

if (require.main === module) runScenario();

module.exports = {
  createWorld, addReport, decide, fileDispute, resolveDispute,
  claimPayout, runScenario,
};
