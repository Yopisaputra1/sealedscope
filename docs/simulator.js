// SealedScope simulator rules — pure logic, shared by app.js and tests.
// Mirrors SealedScopeVault.sol: only the Project Owner funds, only the
// Hunter submits/claims, only the Triager approves/rejects blind, and a
// disclosed Auditor decrypts entitlement/receipt only. View-as switching
// changes what you may do and see; it never merges the roles.
(function (global) {
  "use strict";
  var CAPS = [0, 100, 500, 2000, 10000];
  // Step index = next action: 0 fund, 1 submit, 2 approve, 3 claim, 4 done.
  var ACTORS = ["program", "researcher", "triager", "researcher"];
  var ROLE_NAMES = {
    program: "Project Owner", researcher: "Hunter",
    triager: "Triager", auditor: "Auditor"
  };

  function canAct(role, step, rejected) {
    return !rejected && step >= 0 && step < 4 && ACTORS[step] === role;
  }
  function canReject(role, step, rejected) {
    return !rejected && step === 2 && role === "triager";
  }
  // Which sealed numbers a role may read at a given point. Status and the
  // public cap policy are public to everyone; everything else is ACL'd
  // exactly like the vault: ask/severity Hunter-only, fund Owner-only,
  // selected tier/cap Triager-only, entitlement/receipt Hunter plus a
  // disclosed Auditor (grant decided before approval, permanent after).
  function visibility(role, step, grant, rejected) {
    var decided = step >= 3 && !rejected;
    return {
      fund: role === "program" && step >= 1,
      ask: role === "researcher" && step >= 2,
      severity: role === "researcher" && step >= 2,
      cap: role === "triager" && step >= 3,
      entitlement: decided && (role === "researcher" || (role === "auditor" && !!grant)),
      receipt: step >= 4 && !rejected &&
        (role === "researcher" || (role === "auditor" && !!grant))
    };
  }
  function amounts(ask, tier, fund) {
    var cap = CAPS[tier] || 0;
    var entitlement = Math.min(ask, cap);
    // ERC-7984 transfers cap silently at the vault balance: an
    // under-funded vault pays less than the entitlement, never more.
    return { cap: cap, entitlement: entitlement, receipt: Math.min(entitlement, fund) };
  }
  var api = { CAPS: CAPS, ACTORS: ACTORS, ROLE_NAMES: ROLE_NAMES,
              canAct: canAct, canReject: canReject,
              visibility: visibility, amounts: amounts };
  global.SealedScopeSimulator = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
