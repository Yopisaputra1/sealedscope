// Public dedupe: caps once, Privacy TOC, LIVE/testnet wording,
// Auditor header room, sticky rail, compact empty leaderboard,
// non-sparse cards. Static checks over frontend + docs mirror.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const html = read("index.html"), css = read("styles.css"),
    sb = read("supabase-app.js"), feat = read("features.js"),
    app = read("app.js"), priv = read("privacy.html");
    ok(css.includes("5. Responsive") && !css.includes("SHELL v"), dir + ": consolidated CSS, no version layers");
  // caps: numbers only in Rewards; summary/Info carry no cap repeat
  ok(!sb.includes("Caps live in the Rewards tab"), dir + ": aside caps line gone");
  ok(sb.includes('["Payout","Sealed · paid once"]'), dir + ": aside payout no cap formula");
  ok(sb.includes("Reward caps (public ceilings)"), dir + ": Rewards keeps caps");
  ok(!sb.includes("auditor, SLA, caps, freshness"), dir + ": Info health no caps list");
  // Privacy: TOC h2-only, idempotent, deduped; one contact mailto
  ok(feat.includes('querySelectorAll("main h2")') &&
     feat.includes('toc.textContent = ""') && feat.includes("seen[label]"),
     dir + ": privacy TOC h2-only deduped");
  ok((priv.match(/mailto:/g) || []).length === 1, dir + ": one contact mailto");
  ok(priv.includes('<h2 id="contact">Contact</h2>'), dir + ": contact heading once");
  // LIVE next to testnet: no live wording beside testnet labels
  ok(!html.includes("Read live from the chain") &&
     !app.includes("Live, read-only") &&
     html.includes("<b>Testnet demo</b> · BSC (97)") &&
     priv.includes("<b>Testnet demo</b> · BSC (97)"),
     dir + ": no LIVE/testnet duplication");
  // Auditor header: room + underline not clipped
  ok(css.includes('body[data-page="auditor"] .gh-link{display:none}') &&
     css.includes(".page-nav{overflow:visible;padding-bottom:6px;row-gap:2px}") &&
     css.includes(".page-nav{display:flex;gap:var(--sp-1);flex-wrap:wrap"),
     dir + ": auditor header room, nav wraps");
  // sticky summary clear of header, no nested scrollbar
  ok(css.includes("position:sticky;top:calc(var(--header-h) + var(--sp-4));max-height:none;overflow:visible}"),
     dir + ": sticky rail not cut, no nested scroll");
  // leaderboard full shell, empty steps 3 across
  ok(css.includes("html body #leaderboard-page,html body #leaderboard-page>.box{width:100%;max-width:none}") &&
     css.includes(".lb-empty-steps{grid-template-columns:repeat(3,1fr)"),
     dir + ": leaderboard full shell, empty steps aligned");
  // cards not sparse
  ok(css.includes(".project-feed:has(>.project-card:only-child)") &&
     css.includes(".project-card-desc{-webkit-line-clamp:3}"),
     dir + ": lone card fills column");
  ok(html.includes("styles.css?v=20270102-clean") &&
     html.includes("supabase-app.js?v=20270102-clean") &&
     priv.includes("styles.css?v=20270102-clean"),
     dir + ": cache-bust clean");
}
console.log(`public-content-dedupe: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
