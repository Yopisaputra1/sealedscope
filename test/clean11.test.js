// clean11 workspace system: tabs per role, folds, dedupe, marker.
const fs = require("fs");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const C = require("../frontend/clean11.js");
ok(C.tabsFor("researcher").map(t => t[0]).join() === "now,reports,overview", "hunter tabs");
ok(C.tabsFor("admin").map(t => t[0]).join() === "now,reports,overview", "triager tabs");
ok(C.tabsFor("program").map(t => t[0]).join() === "now,projects,reports,overview", "owner tabs");
ok(C.actionTab("Create / fund project") === "projects", "owner primary -> projects");
ok(C.actionTab("Invite Hunters") === "projects", "invite -> projects");
ok(C.actionTab("Open triage inbox") === "reports", "inbox -> reports");
ok(C.actionTab("Submit new report") === null, "submit stays a link");
for (const dir of ["frontend", "docs"]) {
  const html = fs.readFileSync(dir + "/index.html", "utf8");
  const css = fs.readFileSync(dir + "/styles.css", "utf8");
  const js = fs.readFileSync(dir + "/clean11.js", "utf8");
  ok(html.includes("clean11.js?v=20270102-clean11"), dir + " clean11 script marker");
  ok(html.includes("styles.css?v=20270102-clean11"), dir + " styles marker");
  ok(!html.includes("clean10"), dir + " no clean10 marker left");
  ok(js.includes("title.remove()") && js.includes("hint.remove()"), dir + " duplicates removed from DOM");
  ok(js.includes("wsManagedFold") && js.includes("wsCreateFold") &&
     js.includes("wsAssignFold") && js.includes("wsInviteFold"), dir + " long surfaces folded");
  ok(css.includes(".ws-tabs") && css.includes(".ws-pane[hidden]"), dir + " tab system css");
  ok(css.includes("font-size:16px"), dir + " body 16px");
  ok(!css.includes("#tiDashboard{display:none"), dir + " audit-pack export not CSS-hidden");
  ok(css.includes("[hidden]{display:none!important}") && css.includes(".settings-nav"), dir + " settings one panel");
  // Settings must not show the workspace: real-app display rule is
  // scoped to role pages only.
  ok(!/data-auth="signed-in"\] #real-app\{display:block!important\}/.test(css),
     dir + " workspace not forced onto settings");
}
const sb = fs.readFileSync("frontend/supabase-app.js", "utf8");
ok(sb.includes("foldBucket(\"Waiting on others\"") && sb.includes("foldBucket(\"Done\""),
   "waiting/done are folds");
ok(sb.includes("items.slice(0,3)"), "act now capped at 3");
console.log(`clean11: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
