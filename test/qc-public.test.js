// QC Villain publik: caps once, Privacy TOC, LIVE/testnet wording,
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
  const v10 = css.slice(css.indexOf("v10 QC public"));
  ok(v10.length > 500, dir + ": v10 layer present");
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
  ok(v10.includes('body[data-page="auditor"] .gh-link{display:none!important}') &&
     v10.includes(".page-nav{overflow:visible;flex-wrap:wrap;padding-bottom:6px"),
     dir + ": auditor header room, nav wraps");
  // sticky summary clear of header + self-scrolls when tall
  ok(v10.includes(".project-aside{top:96px;max-height:calc(100dvh - 112px)") &&
     v10.includes("overflow-y:auto"), dir + ": sticky rail not cut");
  // leaderboard empty compact
  ok(v10.includes("#leaderboard-page{max-width:920px") &&
     v10.includes(".lb-empty-steps{grid-template-columns:repeat(3,1fr)"),
     dir + ": leaderboard empty compact");
  // cards not sparse
  ok(v10.includes(".project-feed:has(>.project-card:only-child)") &&
     v10.includes(".project-card-desc{-webkit-line-clamp:3}"),
     dir + ": lone card fills column");
  ok(html.includes("styles.css?v=20270102-screenshotv12") &&
     html.includes("supabase-app.js?v=20270102-screenshotv12") &&
     priv.includes("styles.css?v=20270102-screenshotv12"),
     dir + ": cache-bust qcpublic");
}
console.log(`qc-public: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
