// Mobile v7 (2027-01-01): detail Rewards sticky CTA + bottom nav
// stacked, vault address wrapped full-length, leaderboard empty
// void, FAQ tall empty folds. All POVs, clean utility only.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const css = read("frontend/styles.css"), sb = read("frontend/supabase-app.js"),
  html = read("frontend/index.html");
let n = 0;
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else n++; };
const v7 = css.slice(css.indexOf("v7 mobile detail/empty/FAQ"));
ok(v7.length > 500, "v7 layer present and last");

// Detail: one bottom bar only, every POV (signed-in or out, any tab).
ok(v7.includes('body[data-detail="1"] .bottom-nav{display:none!important}'),
  "bottom nav hidden on project detail");
ok(v7.includes(".project-mobile-cta{bottom:max(10px,env(safe-area-inset-bottom))}"),
  "sticky CTA sits at safe-area bottom, not floated over nav");
ok(!v7.includes("bottom:calc(82px"), "no 82px CTA float in v7");
ok(v7.includes(".project-detail{padding-bottom:calc(84px + env(safe-area-inset-bottom))}"),
  "detail clearance matches one CTA bar, not 150px stack");
ok(v7.includes('.project-detail[data-active-tab="submit"]{padding-bottom:16px}'),
  "submit tab: no CTA, no dead padding");
ok(sb.includes('document.body.dataset.detail="1"') &&
   sb.includes("delete document.body.dataset.detail"),
  "detail flag set on open, cleared on close (nav returns)");

// Vault/auditor address: truncated + Copy full, all POVs.
ok(sb.includes("function shortAddr(") && sb.includes('s.slice(0, 6) + "…" + s.slice(-4)'),
  "shortAddr truncates 0x1234…abcd");
ok(sb.includes('addrFact("Vault",pr.vault_address') &&
   sb.includes('addrFact("Auditor",pr.auditor_address'),
  "vault + auditor facts use truncate+copy");
ok(sb.includes('"chip addr-copy","Copy"') &&
   sb.includes('copyText(addr,"Copied."') &&
   sb.includes('"Copy full "+label.toLowerCase()+" address"'),
  "copy button copies full address with feedback");
ok(!sb.includes('pr.vault_address+" (BSC testnet)"') &&
   !sb.includes('pr.auditor_address+" — receipt-only decrypt"'),
  "no full-length wrapped address in detail facts");
ok(sb.includes("shortAddr(p.vault_address)") &&
   sb.includes("shortAddr(p.auditor_address)") &&
   sb.includes("shortAddr(p.triager_address)") &&
   sb.includes("shortAddr(data.wallet)"),
  "Owner/Auditor profile lines truncated too");
ok(v7.includes(".addr-trunc{font-family:var(--mono)") &&
   v7.includes(".addr-copy{flex:0 0 auto;min-height:44px"),
  "mono truncated address, 44px copy target");

// Leaderboard empty: rules + next actions, not a void (both paths).
ok(sb.includes("function leaderboardEmpty(") &&
   sb.includes('"lb-empty-steps"') &&
   sb.includes("Valid report = 10 pts") &&
   sb.includes("Rank is reputation only"),
  "empty board explains ranking rules");
ok((sb.match(/leaderboardEmpty\(/g) || []).length >= 3,
  "empty card used for empty rows and missing-RPC path");
ok(!sb.includes('"rank-empty-row"'), "old empty row gone");
ok(v7.includes(".lb-empty{text-align:left}") &&
   v7.includes(".lb-empty-steps span{flex:1 1 100%;padding-left:38px}"),
  "empty steps stack clean on mobile");

// FAQ: compact 44px rows, no tall empty folds / dead status line.
ok(v7.includes("#how-page details.fold{margin-top:0;padding-top:0}"),
  "FAQ folds no 22px tall gaps");
ok(v7.includes("#how-page details.fold>summary{min-height:44px;padding:11px 0"),
  "FAQ summary 44px touch row");
ok(v7.includes("#sbFaqStatus:empty{display:none}"),
  "empty FAQ status line hidden");
ok(html.includes('id="sbFaqSearch"') && html.includes("Who can see my ask?"),
  "FAQ search + answers intact");

// Cache bust so the phone does not keep the stacked build.
ok(html.includes("styles.css?v=20270101-immunefilogin") &&
   html.includes("supabase-app.js?v=20270101-immunefilogin"),
  "cache-bust immunefi-login");

console.log(n + " PASS");
