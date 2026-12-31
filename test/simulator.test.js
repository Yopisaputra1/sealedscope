// Simulator role separation + login gate (node test/simulator.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../frontend/simulator.js");
const read = f => fs.readFileSync(path.join(__dirname, "../frontend", f), "utf8");
const html = read("index.html"), app = read("app.js"), pages = read("pages.js"),
      sb = read("supabase-app.js"), css = read("styles.css");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// Actor matrix: each step has exactly one owner role; Auditor has none.
const roles = ["program", "researcher", "triager", "auditor"];
for (let step = 0; step < 4; step++) {
  const actors = roles.filter(r => S.canAct(r, step, false));
  assert.deepStrictEqual(actors, [S.ACTORS[step]], "one actor step " + step); n++;
}
ok(!roles.some(r => S.canAct(r, 4, false)), "no actor after claim");
ok(!roles.some(r => S.canAct(r, 2, true)), "no actor after reject");
ok(S.canReject("triager", 2, false) && !S.canReject("researcher", 2, false) &&
   !S.canReject("program", 2, false) && !S.canReject("auditor", 2, false),
   "reject is Triager-only at approve step");
ok(!S.canReject("triager", 1, false) && !S.canReject("triager", 3, false),
   "reject only before decision");

// Visibility matrix after claim (step 4), with and without Auditor grant.
const v = (r, grant) => S.visibility(r, 4, grant, false);
assert.deepStrictEqual(v("program", true),
  { fund: true, ask: false, severity: false, cap: false, entitlement: false, receipt: false }); n++;
assert.deepStrictEqual(v("researcher", false),
  { fund: false, ask: true, severity: true, cap: false, entitlement: true, receipt: true }); n++;
assert.deepStrictEqual(v("triager", true),
  { fund: false, ask: false, severity: false, cap: true, entitlement: false, receipt: false }); n++;
assert.deepStrictEqual(v("auditor", true),
  { fund: false, ask: false, severity: false, cap: false, entitlement: true, receipt: true }); n++;
assert.deepStrictEqual(v("auditor", false),
  { fund: false, ask: false, severity: false, cap: false, entitlement: false, receipt: false }); n++;
// Blind before decision: Triager/Owner/Auditor never read ask at submit.
for (const r of ["program", "triager", "auditor"])
  ok(!S.visibility(r, 2, true, false).ask && !S.visibility(r, 2, true, false).severity,
     r + " blind to ask/severity at submit");
// Entitlement opens at approval (step 3) for Hunter + granted Auditor only.
ok(S.visibility("researcher", 3, false, false).entitlement &&
   S.visibility("auditor", 3, true, false).entitlement &&
   !S.visibility("auditor", 3, false, false).entitlement &&
   !S.visibility("program", 3, true, false).entitlement &&
   !S.visibility("triager", 3, true, false).entitlement, "entitlement ACL at approval");
ok(!S.visibility("researcher", 3, false, false).receipt, "no receipt before claim");

// Amounts: cap clamps ask; under-funded vault caps receipt below entitlement.
assert.deepStrictEqual(S.amounts(400, 2, 500), { cap: 500, entitlement: 400, receipt: 400 }); n++;
assert.deepStrictEqual(S.amounts(900, 2, 5000), { cap: 500, entitlement: 500, receipt: 500 }); n++;
assert.deepStrictEqual(S.amounts(400, 2, 250), { cap: 500, entitlement: 400, receipt: 250 }); n++;
assert.deepStrictEqual(S.amounts(10000, 4, 10000), { cap: 10000, entitlement: 10000, receipt: 10000 }); n++;

// Login gate wiring: locked card, pages gate, supabase gate, demo stays locked.
ok(html.includes('id="simulator-locked"') && html.includes("Sign-in required"), "locked card present");
ok(html.includes('id="simulator" style="display:none" hidden'), "simulator hidden by default");
ok(pages.includes("auth.known && !auth.demo && !!auth.role"), "pages: real login only unlocks");
ok(sb.includes("sim.hidden = !loggedIn"), "supabase gate hides simulator signed out");
ok(sb.includes("Simulator stays locked in demo fallback"), "demo fallback does not unlock");
ok(sb.includes("SealedScopeSimulatorReset"), "logout resets simulator state");
ok(css.includes('#simulator[hidden]{display:none!important}'), "hidden simulator never paints");
ok(css.includes(':not([data-route="how"]) #simulator-locked'), "locked card only on How");

// Role controls are exclusive in the DOM wiring.
ok(app.includes('$("fundControl").hidden = role !== "program"'), "fund control Owner-only");
ok(app.includes('$("askControl").hidden = role !== "researcher"'), "ask control Hunter-only");
ok(app.includes('$("tierControl").hidden = role !== "triager"'), "tier control Triager-only");
ok(app.includes("!SIM.canAct(role, step, rejected)"), "step buttons actor-guarded");
ok(html.includes('id="bReject"') && !html.includes("Reject — cap 0"), "reject separate from tier");
ok(html.includes('id="ask" type="range" min="1" max="10000"'), "ask reaches Critical cap");
ok(!app.includes("hunter grants you"), "auditor grant not attributed to Hunter");
ok(html.indexOf("simulator.js") < html.indexOf("app.js"), "simulator logic loads before app");

console.log(`simulator.test.js: ${n}/${n} PASS`);
