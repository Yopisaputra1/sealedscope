// SealedScope role-profile helpers (pure, unit-tested).
// Reputation is points, not money: ask and claim amounts are never
// stored or shown — not in profiles, not publicly, not anywhere.
(function (global) {
  "use strict";
  var TIER_LABELS = ["Reject", "Low", "Medium", "High", "Critical"];

  function isWallet(s) {
    return typeof s === "string" && /^0x[0-9a-fA-F]{40}$/.test(s.trim());
  }
  function shortWallet(s) {
    if (!isWallet(s)) return "Not set";
    var w = s.trim();
    return w.slice(0, 6) + "…" + w.slice(-4);
  }
  function tierLabel(t) {
    return (t === null || t === undefined || TIER_LABELS[t] === undefined)
      ? "—" : TIER_LABELS[t] + " (tier " + t + ")";
  }
  // Mirror of the SQL in my_profile(): flat 10 per chain-verified
  // valid report. Tier is encrypted/unverifiable and never multiplies
  // points; duplicate-of-verified adds 2 in SQL (capped per original).
  function reputationPoints(verifiedValid) {
    var count = Array.isArray(verifiedValid)
      ? verifiedValid.length : Number(verifiedValid) || 0;
    return Math.max(0, count) * 10;
  }
  function acceptedRatio(valid, rejected) {
    var decided = (Number(valid) || 0) + (Number(rejected) || 0);
    if (!decided) return null;
    return Math.round((Number(valid) || 0) / decided * 1000) / 1000;
  }
  function formatRatio(r) {
    return (r === null || r === undefined) ? "No decided reports yet"
      : Math.round(Number(r) * 100) + "% accepted";
  }
  // One appeal per report, only after an approve/reject/duplicate decision.
  function disputeEligible(status, alreadyDisputed) {
    return !alreadyDisputed && ["approved", "rejected", "duplicate"].indexOf(status) !== -1;
  }
  // Skills input: comma-separated, max 10, each 1..32 chars after
  // trimming (mirrors profiles_skills_check + update_my_public_profile).
  // Over-limit input is an honest error, never silently truncated.
  // Case-insensitive duplicates collapse to the first spelling.
  function parseSkills(input) {
    var raw = Array.isArray(input) ? input : String(input || "").split(",");
    var skills = [], seen = {};
    for (var i = 0; i < raw.length; i++) {
      var s = String(raw[i] || "").trim().replace(/\s+/g, " ");
      if (!s) continue;
      if (s.length > 32)
        return { skills: null, error: "Each skill must be at most 32 characters: \"" + s.slice(0, 40) + "\"." };
      var key = s.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      skills.push(s);
    }
    if (skills.length > 10)
      return { skills: null, error: "At most 10 skills — remove " + (skills.length - 10) + " and save again." };
    return { skills: skills, error: null };
  }
  function validateProfile(pseudonym, wallet, bio) {
    var name = String(pseudonym || "").trim();
    if (name.length < 1 || name.length > 60)
      return "Pseudonym must be 1–60 characters.";
    var w = String(wallet || "").trim();
    if (w && !isWallet(w)) return "Wallet must be a 0x… address (40 hex characters), or empty.";
    if (String(bio || "").length > 280) return "Bio must be 280 characters or less.";
    return null;
  }

  var api = {
    TIER_LABELS: TIER_LABELS, isWallet: isWallet, shortWallet: shortWallet,
    tierLabel: tierLabel, reputationPoints: reputationPoints,
    acceptedRatio: acceptedRatio, formatRatio: formatRatio,
    disputeEligible: disputeEligible, validateProfile: validateProfile,
    parseSkills: parseSkills
  };
  global.SealedScopeProfile = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
