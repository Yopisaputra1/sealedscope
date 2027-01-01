// Design tokens, header/proof/split surfaces, dedupe, detail
// sticky reserve, leaderboard board, footer.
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

// Design tokens actually defined in the single :root (unused
// primitive tokens were removed with the consolidation).
for (const t of ["--bg:#141922", "--card:#1c2330", "--ink:#eef2f7",
  "--muted:#c2ccd9", "--accent:#63b8a6", "--color-action:#63b8a6",
  "--color-surface:#1c2330", "--space-4:16px", "--card-pad:18px",
  "--text-display:clamp(34px,5vw,50px)", "--shell-max:1360px",
  "--gutter:clamp(16px,3vw,40px)", "--header-h:60px",
  "--radius-pill:999px", "--btn-h:44px", "--chip-h:32px", "--row-h:48px"])
  ok("token " + t, css.includes(t));
ok("design doc structure + rules", design.includes("One stylesheet, one system") &&
   design.includes("**Tokens**") && design.includes("**Responsive**") &&
   design.includes("do not append an override layer"));

// Home proof strip: wrapped steps, 2-col mobile grid, no overflow.
ok("proof steps wrapped", count(html, 'class="proof-step"') === 4);
ok("proof mobile 2col", /\.proof-theatre\{grid-column:1\/-1;display:grid;grid-template-columns:1fr 1fr/.test(css));
// GitHub exactly once on the page (header).
ok("github once", count(html, "github.com/Yopisaputra1/sealedscope") === 2 &&
   count(html, ">GitHub") === 1 && !html.includes("Code on GitHub"));
// header: desktop brand|nav|actions; mobile GitHub/CmdK/wallet
// hidden so logo + hamburger/Sign in fit one row.
ok("header order desktop", css.includes("html body .topbar-row{display:contents!important}") &&
   css.includes("html body .topbar-actions{order:3"));
ok("header mobile github/cmdk hidden",
   css.includes("html body .gh-link,html body .cmdk-trigger,html body .wallet-topbar{display:none!important}"));
ok("banner chip wraps", css.includes("html body .mode-bar{display:inline-flex;width:fit-content;max-width:100%") &&
   css.includes("white-space:normal}"));
// split cards top-aligned, envelope tabs fixed icon slot.
ok("split top align", /\.split-panel\{justify-content:flex-start/.test(css));
ok("journey grid+icon slot", css.includes("grid-template-columns:repeat(5,1fr)") &&
   css.includes(".ti-journey-icon{line-height:1.15;height:24px"));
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
   css.includes(".project-detail{padding-bottom:calc(124px + env(safe-area-inset-bottom))}") &&
   css.includes('[data-active-tab="submit"] .project-mobile-cta{display:none}') &&
   sb.includes("d.dataset.activeTab=key"));
ok("caps nowrap + checkbox rows", css.includes(".tier-row b{white-space:nowrap}") &&
   css.includes(".submit-checklist .check-row input{flex:0 0 auto;width:18px"));
// Leaderboard: flat board, points-never-money once, CTA hierarchy.
ok("leaderboard flat", css.includes("#leaderboard-page .box{margin-bottom:14px;background:transparent"));
ok("points never money once",
   count(html + pages + sb, "never money") === 1);
ok("empty cta hierarchy", sb.includes("empty-cta-primary") &&
   css.includes(".empty-cta-primary{background:var(--color-action)"));
ok("footer pinned, not cavernous", css.includes("html body .wrap>footer{margin-top:auto!important"));

console.log(`visual-audit: ${n - fail}/${n} PASS`);
process.exit(fail ? 1 : 0);
