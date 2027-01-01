// Screenshot-audit + design-system fixes (2027-01-01).
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..", "frontend");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const sb = fs.readFileSync(path.join(root, "supabase-app.js"), "utf8");
const trio = fs.readFileSync(path.join(root, "trio-ideas.js"), "utf8");
const pages = fs.readFileSync(path.join(root, "pages.js"), "utf8");
const design = fs.readFileSync(path.join(__dirname, "..", "DESIGN.md"), "utf8");
let n = 0, fail = 0;
const ok = (name, cond) => { n++; if (!cond) { fail++; console.log("FAIL", name); } };
const count = (s, sub) => s.split(sub).length - 1;

// Design system tokens: primitive -> semantic -> component.
for (const t of ["--c-mint-400", "--color-action", "--color-surface",
  "--space-4", "--pad-card", "--text-display", "--container:1180px",
  "--radius-pill", "--btn-h", "--chip-h", "--row-pad-y"])
  ok("token " + t, css.includes(t));
ok("references recorded", /Figma/.test(design) && /Canva/.test(design) &&
   /Immunefi/.test(design) && design.includes("aarup.me"));

// Home proof strip: wrapped steps, 2-col mobile grid, no overflow.
ok("proof steps wrapped", count(html, 'class="proof-step"') === 4);
ok("proof mobile 2col", /\.proof-theatre\{grid-column:1\/-1;display:grid;grid-template-columns:1fr 1fr/.test(css));
// GitHub exactly once on the page (header).
ok("github once", count(html, "github.com/Yopisaputra1/sealedscope") === 2 &&
   count(html, ">GitHub") === 1 && !html.includes("Code on GitHub"));
// header 390: GitHub visible compact, nav left, actions right.
ok("header order desktop", css.includes(".topbar-row{display:contents}") &&
   css.includes(".topbar-actions{order:3"));
ok("header 390 github shown", /\.gh-link\{display:inline-flex/.test(css));
ok("banner balance + mobile inset", css.includes("text-wrap:balance") &&
   /\.mode-bar\{margin-inline:calc\(var\(--pad-page\) \* -1\)/.test(css));
// split cards top-aligned, envelope tabs fixed icon slot.
ok("split top align", /\.split-panel\{justify-content:flex-start/.test(css));
ok("journey grid+icon slot", css.includes("grid-template-columns:repeat(5,1fr)") &&
   css.includes(".ti-journey-icon{height:24px"));
ok("journey detail no label repeat", !trio.includes('" · " + cur.label'));
// xray sealed/open cells.
ok("xray cell states", trio.includes("xray-sealed") && css.includes(".xray-open{"));
// Opportunities dedupe + stats + seed + ellipsis.
ok("opp intro dedupe", !html.includes("Open a project to read scope"));
ok("stats compact labels", sb.includes('["Top cap · mock"') &&
   css.includes("#sbProjectStats{display:grid;grid-template-columns:repeat(4,1fr)"));
ok("seed hidden until useful", html.includes('id="sbPublicSeed" hidden') &&
   sb.includes('pr.slug==="sealedscope-example"'));
ok("program row hairline+ellipsis", css.includes(".project-row-name b{") &&
   css.includes("border-bottom:1px solid var(--color-border)") &&
   sb.includes("project-row-chevron"));
// Detail: hero compact, description once, sticky padding, no dup CTA.
ok("detail hero flag", sb.includes('document.body.dataset.detail="1"') &&
   css.includes('body[data-detail="1"] .hero{padding:20px'));
ok("description once", !sb.includes("(pr.description||\"Scope, caps"));
ok("sticky padding + hide on submit tab",
   css.includes(".project-detail{padding-bottom:104px}") &&
   css.includes('[data-active-tab="submit"] .project-mobile-cta{display:none}') &&
   sb.includes("d.dataset.activeTab=key"));
ok("caps nowrap + checkbox rows", css.includes(".tier-row b{white-space:nowrap}") &&
   css.includes(".submit-checklist .check-row input{flex:0 0 auto;width:18px"));
// Leaderboard: flat board, points-never-money once, CTA hierarchy.
ok("leaderboard flat", css.includes("#leaderboard-page .box{background:transparent"));
ok("points never money once",
   count(html + pages + sb, "never money") === 1);
ok("empty cta hierarchy", sb.includes("empty-cta-primary") &&
   css.includes(".empty-cta-primary{background:var(--color-action)"));
ok("footer not cavernous", css.includes("footer{margin-top:var(--space-10)}"));

console.log(`visual-audit: ${n - fail}/${n} PASS`);
process.exit(fail ? 1 : 0);
