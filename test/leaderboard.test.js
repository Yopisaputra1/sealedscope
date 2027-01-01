// Leaderboard error regression (node test/leaderboard.test.js)
// Live RPC missing pre-migration (404/PGRST202) must render the
// honest empty state, never a raw technical error to visitors.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
for (const dir of ["frontend", "docs"]) {
  const js = fs.readFileSync(path.join(__dirname, "..", dir, "supabase-app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "..", dir, "index.html"), "utf8");
  ok(js.includes('error.code === "PGRST202"'), dir + ": PGRST202 detected");
  ok(js.includes("error.status === 404"), dir + ": 404 detected");
  ok(js.includes("leaderboard opens with the first valid report"), dir + ": empty state copy");
  ok(!js.includes('"Leaderboard could not load ("'), dir + ": no raw error leak");
  ok(js.includes('listError(list, "Leaderboard could not load.", loadLeaderboard)'),
     dir + ": transient errors keep Retry");
  ok(html.includes("supabase-app.js?v=20270101-hardening"), dir + ": cache-busted");
  // Points-never-money stated once in the board copy (html), not
  // repeated in hero sub + empty state (screenshot audit dedupe).
  ok(js.includes("the first valid report takes the top spot") &&
     html.includes("Points, never money") &&
     !js.includes("Ranking is reputation points only"),
     dir + ": empty state short, points-only copy once");
}
// Classifier behaviour mirrored from the patch.
const missing = e => e.status === 404 || e.code === "PGRST202" ||
  /hunter_leaderboard|Could not find the function/i.test(String(e.message || e));
ok(missing({ status: 404, message: "Not Found" }), "404 = missing");
ok(missing({ code: "PGRST202", message: "x" }), "PGRST202 = missing");
ok(missing({ message: "Could not find the function public.hunter_leaderboard" }), "msg = missing");
ok(!missing({ status: 500, message: "boom" }), "500 = transient, Retry");
ok(!missing(new Error("timed out")), "timeout = transient, Retry");
console.log(`leaderboard.test.js: ${n}/${n} PASS`);
