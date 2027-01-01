// Mobile detail/empty: one sticky CTA bar (no bottom-nav stack),
// truncated vault address + copy, leaderboard empty next steps,
// compact FAQ folds. All POVs, clean utility only.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const css = read("frontend/styles.css"), sb = read("frontend/supabase-app.js"),
  html = read("frontend/index.html");
let n = 0;
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else n++; };
ok(css.includes("5. Responsive") && !css.includes("SHELL v"), "consolidated CSS, no version layers");

// Detail: one bottom bar only, every POV (signed-in or out, any tab).
ok(css.includes('body[data-detail="1"] .bottom-nav{display:none}'),
  "bottom nav hidden on project detail");
ok(css.includes("html body .project-mobile-cta{position:sticky;z-index:70;bottom:calc(8px + env(safe-area-inset-bottom))"),
  "sticky CTA sits 8px + safe-area from bottom, not floated over nav");
ok(css.includes(".project-detail{padding-bottom:calc(124px + env(safe-area-inset-bottom))}"),
  "detail clearance matches one CTA bar (124px wins)");
ok(css.includes('.project-detail[data-active-tab="chat"], .project-detail[data-active-tab="submit"]{padding-bottom:calc(28px + env(safe-area-inset-bottom))}'),
  "chat/submit tabs: no CTA, small reserve only");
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
ok(css.includes(".addr-trunc{font-family:var(--mono)") &&
   css.includes(".addr-copy{flex:0 0 auto;min-height:44px"),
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
ok(css.includes(".lb-empty{text-align:left}") &&
   css.includes(".lb-empty-steps span{flex:1 1 100%;padding-left:38px}"),
  "empty steps stack clean on mobile");

// FAQ: compact 44px rows, no tall empty folds / dead status line.
ok(css.includes("html body #how-page details.fold{margin:0;padding:0}"),
  "FAQ folds no tall gaps");
ok(css.includes("html body #how-page details.fold>summary{min-height:44px;padding:10px 2px;"),
  "FAQ summary 44px touch row");
ok(css.includes("#sbFaqStatus:empty{display:none}"),
  "empty FAQ status line hidden");
ok(html.includes('id="sbFaqSearch"') && html.includes("Who can see my ask?"),
  "FAQ search + answers intact");

// Cache bust so the phone does not keep the stacked build.
ok(html.includes("styles.css?v=20270102-clean") &&
   html.includes("supabase-app.js?v=20270102-clean"),
  "cache-bust clean");

console.log(n + " PASS");
