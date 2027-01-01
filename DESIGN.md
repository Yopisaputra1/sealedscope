# SealedScope design system

One source of truth: the `DESIGN SYSTEM v2` layer (Figma/Immunefi patterns, Salsa QA/UIUX + Villain QC verdicts) over the v1 token layer at the end of
`frontend/styles.css` (mirrored to `docs/styles.css`). Components bind
to semantic/component tokens — no raw hex or one-off px drift.

## References used

- **Figma Variables / tokens** — primitive → semantic → component
  token collections; 4/8pt spacing scale; grid styles (12-column
  desktop, 4-column mobile); type styles separate from number
  variables; semantic layout tokens compress at mobile while micro
  control spacing stays fixed for touch targets.
  - https://www.aarup.me/read/atomic-design-theory/tokens-in-figma
  - https://akashui.framer.ai/blog/responsive-typography-and-spacing-tokens
- **Canva brand-kit consistency** — one accent colour doing the work,
  flat surfaces, 8–12px radius with pill chips, tight display
  tracking, body 14–16px at 1.4–1.6 line height, and the layout
  principles contrast / alignment / repetition / proximity. Logo is
  a flat aperture mark that works at 16px.
  - https://styles.refero.design/style/17d0a00e-5de6-48c7-9f3b-25b04f7dab4c
  - https://rasacadmey.com/canva-branding-consistent-look/
- **Immunefi (platform reference)** — dense program table
  (name / scope / max bounty / status), program tabs
  Information / Scope / Resources / Rewards, sticky summary,
  checklist before submit, leaderboard with search + score bars.
  Deliberately not copied: open ask negotiation, public payout
  totals, disclosed-report walls — SealedScope amounts stay sealed.

## Tokens

| Layer | Tokens |
|---|---|
| Primitive colour | `--c-ink-*`, `--c-line-*`, `--c-text-*`, `--c-mint/lime/teal/sky/amber/rose-*` |
| Semantic colour | `--color-bg/surface/raised/sunken`, `--color-border(-strong)`, `--color-text(-muted/-faint)`, `--color-action(-2/-soft)`, `--color-on-action`, `--color-info/warn/danger` |
| Spacing | `--space-1..12` (4pt scale), `--gap-inline/stack/grid`, `--pad-card/page`, `--section-y` |
| Type | `--text-xs..2xl`, `--text-display`, `--leading-tight/body/loose`, `--tracking-display/label` |
| Grid | `--container` 1180px, `--container-narrow`, `--gutter`, breakpoints 640 / 900 / 1020 |
| Shape/motion | `--radius-sm/md/lg/pill`, `--shadow-card/pop`, `--motion-fast/med` |
| Component | `--btn-h/pad-x/radius`, `--input-h`, `--chip-h`, `--row-pad-y/x` |

Legacy aliases (`--bg`, `--card`, `--ink`, `--accent`, `--line`, …)
rebind to the semantic layer so older rules inherit the system.

## Layout rules

- Header: brand left, nav next, GitHub + Sign in right. At 390px:
  brand + GitHub + Sign in on one row, nav scrolls below, no overflow.
- One primary CTA per surface; secondary actions are quiet pills.
- Cards top-align content; empty space goes to the bottom (margin-top
  auto), never as a blank cap above the heading.
- Tables: cells ellipsis with `title` fallback; numbers tabular.
- Mobile sticky submit: detail gets bottom padding so the bar never
  covers content, and the bar hides on the Submit tab itself (the
  form's own button is the one CTA there).
- Copy dedupe: a fact appears once per page (hero sub, intro, seed
  card, proof links, GitHub link, "points, never money").

## v2 patterns (Figma / Immunefi, applied 2027-01-01)

- Header: thin dark bar 56px — logo left, nav center, CTA right;
  mobile nav scrolls on its own row.
- Hero (home): black, centered, one CTA pair; app pages compact left.
- Container 1200px, page padding 32/24/16 (desktop/tablet/mobile),
  sections 56/48/40, 8pt spacing grid, one Inter-like type scale,
  tabular numbers everywhere.
- Opportunities: toolbar = search + Filters pill + sort + view
  segmented pill; facet/chip rows only behind Filters (or when a
  filter is active) and only when they can actually split the list.
- Program list: hairline rows, never floating cards — logo 40px,
  name + status badge + chips, Max cap large right, Updated,
  chevron. Grid view cards are flat (no shadow).
- KPI: 4 equal columns (2 on mobile) on every stats surface.
- Submission/inbox rows: dense 48px hairline rows.
- Palette: navy/charcoal/slate neutrals, teal+lime sealed accent,
  amber warn, red danger; role colours workspace-only.
- Radius 8/12/pill, borders hairline slate, shadow only on popovers.
- States uniform: hover surface, focus ring teal, disabled 45%,
  skeleton/empty/error flat. Canva is for deck/brand, not dashboard.
- Screenshot desktop+mobile QA before any "done" claim.

## v3 modern shell (2027-01-01)

References: Linear (density, hairlines, CmdK), Vercel Geist (dark
neutral, one accent), Stripe (status dots, tables, toasts), Raycast
(command palette), Immunefi/Cantina (program rows, detail rail),
Figma (tokens). One accent only: teal. Radius 14, hairline borders,
sticky glass topbar, landing bento with real product UI (vault proof,
caps ladder, receipt verifier), dual CTA, filter chips with counts,
table/card toggle, detail sticky rail, skeleton/empty/toast/drawer,
mobile bottom nav + filter bottom sheet + submit wizard progress.
Logo: one clean teal aperture ring + dot — professional, no clutter.
Health breakdown: a component the query never loaded reads
"not loaded", never a fake 0 next to a healthy total.

## v4 Clean / eye-comfort (2027-01-01)
Yopi: clean, unnecessary things are not built. Cut decorative
duplicates (Home bento, privacy X-ray, public simulator mount —
gated simulator only), keep real utility. Soft slate background
(not pure black), desaturated teal #63b8a6 (no neon halation/glow),
text 15px+ with higher contrast, custom sealed-envelope-in-scope
SVG logo + matching project avatars, SVG icons instead of emoji,
sticky footer, wide Verify form, two-column auth with next-steps.
Screenshot QA desktop+mobile still required before claiming clean.

## v5 mobile all-POV clean (2027-01-01)
Screenshot QA 390px: Opportunities table card showed only cap +
Updated — the old max-760px rule hid nth-child(2) (now the
name/status/tags column) and the chevron; both restored, status
tag always rendered, cap labelled "mock cUSDT max" (no table head
on mobile). Detail tabs are a 3x2 grid on mobile so Submit is
visible without horizontal scroll. Envelope journey flex-wraps
3+2 full width (no empty slot). Bottom nav is public discovery
only (home/projects/how/leaderboard/receipt) — hidden on Hunter /
Owner / Triager / Auditor / profile / notifications / disputes /
auth, matching the after-login public-nav rule, with 122px page
clearance + scroll-padding so Verify buttons are never covered.
Signed-in mobile header: CmdK hidden (desktop utility), wallet
label truncates, bell/avatar reachable. 44px touch targets,
role tiles 2-col, auditor passport stacks. Screenshot QA
desktop+mobile all POVs still required before claiming clean.

## v6 Owner mobile header clean (2027-01-01)
Yopi phone screenshot: hamburger + CmdK + Connect wallet + bell +
avatar stacked over the logo, onboarding pick-a-role on the
signed-in Owner page, public bottom nav inside the app, neon XY
avatar. Mobile header signed-in = logo + hamburger + bell +
avatar only (<=899px: CmdK, topbar wallet, GitHub hidden).
Connect/disconnect/switch-network move into the avatar menu on
mobile (profile page keeps the saved-wallet form; desktop keeps
the topbar wallet). Onboarding preview deleted (mount, wizard,
data, CSS) — a signed-in role page needs no role picker.
Bottom nav = signed-out public discovery only
(body[data-auth="signed-in"] hides it on every page/POV).
Avatar muted slate #2a3648, ink initials, no neon gradient.
Screenshot QA desktop+mobile all POVs still required.

## v7 mobile detail/empty/FAQ clean (2027-01-01)
Detail Rewards stacked sticky CTA (floated 82px) over the public
bottom nav over 150px padding. Detail is a focused page: one
bottom bar only — bottom nav hidden while body[data-detail=1]
(every POV, signed-in or out, all tabs), CTA at safe-area bottom,
84px clearance, submit tab none. Vault/auditor addresses render
0x1234…abcd mono + Copy button (full address clipboard/BscScan);
Owner/Auditor profile lines truncate too. Leaderboard empty is a
next-step card (ranking rules + Browse/Create), not a void.
FAQ folds compact 44px rows, empty status line hidden.
Screenshot QA desktop+mobile all POVs still required.

## v8 Immunefi logged-in reference (2027-01-01)
Logged-in patterns adapted, sealed model kept: Hunter My
Submissions with Submitted/Drafts tabs; filters status +
mediation (dispute lane, one appeal/second reviewer) + payout
claim state for every role, severity only via the Hunter's
device-local label (claimed severity is FHE-sealed and is never
fetched/filtered from server data, never sent back). Drafts are
multi, per-account, device-local readable fields only (ask,
severity, files never drafted; cleared on sign-out; Continue
restores into the project submit form, checklist still gates).
Submit wizard 4 steps: Project & target (in-scope target picker
fills asset) → Bug → Proof → Sealed numbers. Settings page
(#/settings, profile page): Profile / Wallets / Payments /
Security / API sections, payments = payout wallet + claim state
only, no paid credits, no KYC form, no bank details. Welcome
guide per role from real state (dismiss/reopen in Settings);
Auditor guide static wallet-only. Screenshot QA desktop+mobile
all POVs still required before claiming clean.

## v9 workflow clarity (2027-01-01)
Yopi: every workflow clear end-to-end. Always-visible signed-in
Workflow panel (role steps Hunter/Owner/Triager + You act now /
Waiting on others / Done buckets, most urgent + nearest deadline,
pending-role approval lane). Every report row (list, dashboard
history, claim history) and the report detail stepper
(Submitted → Triage → Decision → Payout/retest) show Next step ·
Who acts · Deadline from one pure workflowFor() in dashboard.js.
Deadlines are never invented: triage/retest = project SLA date,
needs-info = SLA paused, approved = vault deadline + 30d claim
window rule (pause extends, exact date on-chain), appeal/mediation
= no fixed deadline. Open mediation overrides to the second
reviewer. Owner project rows show setup next step (deploy →
fund/activate → resume → monitor SLA); Auditor page workflow
names Owner/Auditor/second-reviewer hand-offs. Screenshot QA
desktop+mobile all POVs still required before claiming clean.

## v10 QC public (2027-01-01)
Villain public QC: cap numbers live in the Rewards tab only
(summary rail + Info health carry no cap repeat); Privacy TOC is
section headings only, idempotent and deduped, one contact mailto;
no "live" wording beside testnet labels (mode bar says testnet
once); Auditor header drops GitHub so wallet + nav fit, nav wraps
instead of clipping the active underline; sticky summary rail sits
below the header and scrolls itself when taller than the viewport;
empty leaderboard is one compact card with steps side by side;
a lone project card fills a readable column. Screenshot QA
desktop+mobile all POVs still required before claiming clean.

## v11 mobile public P0 (2027-01-02)
Direct mobile test fixes: detail reserves CTA height + safe-area
under every tab (sticky Sign in to submit never covers text;
Chat/Submit tabs drop the sticky bar — their panel CTA is the one
CTA); signed-out public pages reserve bottom-nav + safe-area under
the footer; one mobile nav only (bottom bar on signed-out public
pages, hamburger signed-in/detail/auth); branded 404.html redirects
typed deep links (/opportunities → #/projects, aliases in pages.js);
Scope targets are stacked In/Out cards on mobile; mint mode strip
wraps inside page padding instead of clipping. Dedupe: Ready login
status, Verify intro, repeated testnet disclaimer (mode bar states
it once). Screenshot QA desktop+mobile all POVs still required
before claiming clean.

## v12 screenshot QA leftovers (2027-01-02)
One mobile nav pattern: public discovery pages (Home,
Opportunities, How, Leaderboard, Verify) use the bottom bar only
— auth-pending/demo included (the v11 signed-out-only gate let
hamburger + bottom bar show together), Hunter included on the
public pages a Hunter may open, Leaderboard bar always present
there; role/auth/detail pages use the hamburger only. Bottom-bar
height + safe-area is reserved under those pages so the footer,
Home mint CTA and Verify labels scroll clear. Detail sticky CTA
is fully opaque with reserved padding and hides while the mobile
menu is open (it floated over Watch). Scope In and Out are
separate cards, the In/Out pill hugs its text; the sidebar
Payout fact spans the full card and its internal scrollbar is
dark. Short desktop pages (Opportunities, Leaderboard, Verify,
Login) end after their content instead of pinning the footer a
screen away. Logo mark is larger with brighter scope corners,
white envelope and brighter mint so it reads at 28px. Screenshot
QA desktop+mobile all POVs still required before claiming clean.

## QA v12 fixes round 2 (2027-01-02)
Scope In/Out are truly separate cards parsed from project data:
scopeTargets/scopeMap extract an embedded "Out of scope:" section
from the scope field (Safe harbor cut off), split comma lists in
out_of_scope into one card per item (prose with commas stays one
honest rule card), strip In/Out labels, dedupe; scopeState checks
the combined targets so Out wins. Sticky detail rail sits below
the header (header-h + 72px, nav wrap included) with NO nested
scrollbar — max-height/overflow removed, facts/checklist
compacted to fit. Opportunities/Leaderboard wrap no longer pins
the footer (min-height auto, 28px desktop tail, 92px mobile
bottom-nav reserve). Verify binding is the mint primary, Copy
share link outline; Home header Sign in is outline so Browse is
the only mint; proof steps are number-over-label with air;
Login hero/status/first-label compacted so Email starts at the
card top; leaderboard empty steps align on shared grid rows.
Screenshot QA desktop+mobile all POVs still required before
claiming clean.

Signup never hangs on "Creating account…" (Salsa QA): auth
settings fetch aborts at 8s, gate check times out at 10s staying
on the signup page, signUp/signIn race a 20s timeout, an 8s slow
warning shows, timeout errors state honestly whether an account
may exist, and the button becomes "Retry — create account".
Mobile header is flexible 320–430px: brand flexes/shrinks with
ellipsis, logo mark and wordmark scale with clamp(), Sign in is
nowrap at a fitted clamp() size with a 44px target, gaps flex.

## QA polish v13 (2027-01-02)
Sign in is a quiet outline on every public page (page CTA is
the only mint); active nav tab — Verify included — is mint in
both top nav and mobile bottom nav. Sticky detail rail sits
16px below the header as an in-flow grid item: never overlays
content, no 140px scroll-margin void. Scope cards compact
(tight padding/gaps), repeated generic "Target" type label
removed — only real types (URL/Contract/Function/File) show,
no Target/Type/In-out head row. Desktop Opportunities/
Leaderboard/Verify end after content, footer right after, no
bottom void. Home Hunter/Triager centre envelope column
narrower (1.15fr), gap 10px, sealed line follows content
instead of auto-margin. Screenshot QA desktop+mobile all
POVs still required before claiming clean.

## Shell system v14 (2027-01-02) — forward, no revert
One authoritative shell layer in `styles.css` + `frontend/shell.js`:
one container (`--shell-max:1120px`), one gutter, one spacing scale,
one nav active treatment, flexible header (brand shrinks, CTA swaps
Sign in/Create account and stays primary on auth pages), slim mode
banner, hero formula card fills the right column, Opportunities
search always visible with saved searches after results, nested
cards flattened, mint checkboxes, How flow → simulator → FAQ,
Verify labels hug inputs with copy-link gated until a passing
verify, password Show inside the field, segmented role picker.
Real ideas applied: Immunefi submit preflight checklist, Immunefi
scope checker on detail, Cantina Opportunities decision strip
(count + active filters + clear), Linear keyboard (`?`, `g`+key,
`/` search). Screenshot QA desktop+mobile still required before
any clean/perfect claim.

## Shell v15 (2027-01-02) — wide shell, forward, no revert
QA screenshot v14 scored 4.2/10; root causes were cascade, not taste:
v12–v14 `min-height:auto` killed the sticky footer, the 1120px shell
left ~380px dead margins at 1920, white Sign in lost to the solid-mint
active nav pill, and the hero grid stranded an empty right column on
pages without a formula card. v15 is the final CSS layer with
`!important` shell geometry so it provably wins: `--shell-max:1360px`,
flex column `min-height:100dvh` + footer `margin-top:auto`, logo 36px
(32 mobile), Sign in solid mint always visible signed-out on every
public page incl. auth (label swaps) and privacy.html (identical
header), active nav soft tint, banner as a fit-content chip, hero
two-column only `:has(.formula)`, proof bar 4 stages full shell width,
trust strip (vault/claim proof, who-sees-what, honest limits) filling
short public pages, leaderboard points explainer cards, receipt
one-tap real example proof, auth aside explicit grid placement
stretched full height with proof links. Screenshot QA desktop+mobile
still required before any clean/perfect claim.

## Shell v16 (2027-01-02) — table/privacy/void fix, forward, no revert
QA v15 root causes: `.project-table` was a grid item inside the
auto-fill `.project-feed`, shrinking to one ~400px track with
truncated badges; Privacy kept a narrower column and its own
header/footer; formula/simulator/leaderboard/verify panels
stretched tall with content stranded mid-panel. v16 final layer:
table `display:block` full shell width with explicit columns
(48px avatar / 1fr program / cap / updated / chevron) and no
truncation, grid cards `auto-fit` filling the shell (lone card
full width), header brand|nav|actions identical on app + Privacy
with solid-mint Sign in, Privacy cards full 1360 shell (text
82ch), bottom-nav on Privacy mobile, payout formula card filled
with tier caps + worked examples, simulator locked role grid,
leaderboard board full width, Verify full shell with stacked
label/input fields + checks chips, structured footer (logo +
Product/Proof/Legal columns) on both pages. Screenshot QA
desktop+mobile still required before any clean/perfect claim.

## Shell v17 (2027-01-02) — dedupe/identity + Villain login FAILs
QA v16 7.2/10: formula `display:flex!important` (v16) beat the
home-only rule, so formula + 4-card trust strip repeated on every
public page — now formula/proof/trust only on Home/How, other pages
keep their own identity, Honest limits once per page (home note /
How workflow note; trust card removed). Opportunities: decision
strip is filters-only and hides with no filters (result count once
in `.opp-meta` with the Watching note in one container, no empty
pill), Saved searches sits with search/filters before results
(explicit flex order), MAX CAP/Updated heads right-align over their
values, table becomes cards below 900px (no truncation), lone grid
card compact 880px. Privacy/Verify text widens to the shell
(118ch / no cap). Simulator locked panel filled with the preset
proof strip + sign-in CTA; Hunter/Triager panels carry middle
content, sealed line follows it (no auto-margin void).
Villain login FAILs fixed frontend: Settings deep-link blank
(profile-page CSS gate only allowed route=profile; settings added
to pre-paint route stamp + gates for settings/disputes/receipt),
auth flash (Sign in invisible while auth pending), search Enter
opens first shown project, command palette never offers Sign in /
Create account while signed in, notification counter realtime on
UPDATE as well as INSERT, role-request approve/reject/revoke
buttons disable on click (no double request), Owner dashboard
dedupe (generic stats/history/projects hidden for Owner; owner
dashboard + Incoming list are the one surface) and zero stat
boxes hidden (total/projects always, rest only when nonzero).
Backend note (multi-role, NOT frontend-fixable): `profiles.role`
is a single role today, so granting Project Owner to a Hunter
replaces the Hunter role. Fix needs a membership model
(user+project+role, Hunter default, grant never deletes other
roles, revoke scoped) with RLS + cross-project/self-grant/alt/
race tests — spec agreed by Salsa/Villain, not yet live. UI warns
approvers honestly until then. Screenshot QA desktop+mobile still
required before any clean/perfect claim.

## Shell v18 (2027-01-02) — review fixes before push, forward
Review gate before push (Yopi: check the review first). v18 final
layer: footer logo+wordmark first with tagline under it and columns
after, same order desktop/mobile and app/Privacy; Opportunities grid
and lone card fill the full shell (v17 880px lone card overridden),
project scope/description wrap anywhere with no truncation; Home
split cards compact (no tall void); How gap closed and FAQ rows
compact with empty search status hidden; Privacy text column uses
full card width; Verify "Copy share link — verify first" disabled
state stays readable (dashed, full opacity, reason in label);
Leaderboard empty state shows honest dashed rank placeholders
#1/#2/#3 open — no fake Hunters, amounts sealed. Screenshot QA
desktop+mobile still required before any clean/perfect claim.
Mobile priority in v18 (320–430px, all POVs, desktop untouched):
one sticky header row (logo | hamburger signed-in/detail/auth |
bell/avatar or solid Sign in, GitHub/CmdK/wallet hidden), no
duplicate nav (signed-out public bottom-nav only, signed-in/detail/
auth hamburger only), bottom nav + detail CTA sticky above
safe-area with content reserve, cards/forms single column with
44px targets and 16px inputs, tables become cards, rank rows
compact, project tabs 3×2, footer stacked logo-first. Desktop and
mobile are equal priority; screenshot QA both before clean claim.
Breakpoint flexibility 320-1920 (review blocker): bottom nav is
phone-only (<=640px) — v18 first cut showed it display:grid at
641-899px with the hamburger hidden, so tablet got a stretched
phone bar as its only nav. Tablet 641-899px keeps hamburger +
page-nav (closed by default, opens as a column; Privacy page-nav
row, it has no toggle), auth/verify keep the hamburger on phones
(bottom nav hidden there, nav never disappears), narrow desktop
900-1100px drops quiet GitHub/Search so brand + page-nav + Sign in
fit one row, and html/body overflow-x clip + media max-width guard
every width. Proven by test/shell-v18-cascade.test.js (real cascade
simulation at 320/390/640/641/768/899/900/1024/1280/1920).
