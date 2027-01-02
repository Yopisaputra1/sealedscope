# SealedScope design system

One stylesheet, one system: `frontend/styles.css` (mirrored byte-identical
to `docs/styles.css` for GitHub Pages; CI verifies the mirror). No version
layers — new rules go into the section they belong to, and dead
declarations are removed instead of overridden.

## Structure

1. **Tokens** — a single `:root` block. Semantic colors (`--bg`, `--card`,
   `--ink`, `--muted`, `--line`, `--accent` mint), spacing (`--space-*`,
   `--sp-*`), radii (`--radius*`, `--r`), shell (`--shell-max:1360px`,
   `--gutter:clamp(16px,3vw,40px)`, `--header-h:60px`, `--bottomnav-h:60px`).
2. **Base** — reset, elements, shell layout (`.wrap`).
3. **Components** — header, nav, cards, forms, pills, tables, toasts,
   command palette: reusable UI with no page knowledge.
4. **Pages** — page- and role-specific surfaces (Home, Opportunities,
   project detail, dashboard, triage, Auditor, auth, Privacy).
5. **Responsive** — `@media` rules, phone → tablet → desktop. A media rule
   may stay colocated with its page/component when moving it would change
   the cascade; behavior wins over tidiness.

## Rules

- One accent (mint `#63b8a6`) on dark slate (`#141922`); text `#eef2f7`,
  muted `#c2ccd9`. No neon glow, no decoration that competes with content.
- Shell max 1360px, same left edge on every page and role. Footer pinned
  to the viewport bottom on short pages.
- Header identical on every public page including auth and Privacy:
  logo + wordmark left, nav center, Sign in solid mint right (always
  visible signed-out, hidden signed-in). Logo mark is the sealed-envelope
  scope SVG (`frontend/logo.svg`), never an emoji or placeholder.
- One nav pattern per width: page-nav on desktop, hamburger on
  tablet/signed-in, bottom-nav only on phone public pages. Nav never
  disappears and never duplicates at any width 320–1920px.
- Touch targets ≥44px, inputs 16px on mobile (no focus zoom), sticky
  bars opaque and clear of the safe area, content reserve matches the
  bar height so nothing hides underneath.
- Tables become cards below 900px; no truncation of names, badges or caps.
- Empty states say what happens next (e.g. leaderboard rank placeholders
  are honest dashed slots, never fake Hunters).
- Formula/proof strips live on Home and How it works only; every other
  page keeps its own identity. Honest limits stated once per page.
- Presentation only — login and row-level security are the real gate.
  CSS hiding is never an access control.

## Changing styles

- Edit the section the rule belongs to; do not append an override layer.
- If a declaration no longer wins anywhere, delete it.
- Keep `frontend/` and `docs/` identical, bump the `?v=` cache-bust in
  `index.html`/`privacy.html` (both copies) in the same change.
- Verify before push: `npm run test:node` (includes cascade simulation
  at 320/390/640/641/768/899/900/1024/1280/1920px) plus screenshot QA on
  desktop, tablet and mobile for every role.

## Known backend note

Accounts currently hold one global role (`profiles.role`), so granting
Project Owner replaces Hunter. The UI warns approvers about this.
Multi-role membership (user + project + role, with its own RLS and
cross-project/self-grant tests) is the planned fix; it is not faked in
the frontend.

## clean11 workspace (2027-01-02)

- Signed-in workspace is tabs, one job per screen (`frontend/clean11.js`
  moves existing nodes only; ids/listeners/data flow untouched):
  Act now (You act now ≤3 + primary action + At a glance numbers),
  Reports/Queue, Projects (Owner), Overview. Waiting/Done and long
  secondary surfaces (managed triage, decision tools, create/assign/
  invite forms) are closed folds with counts.
- True duplicates are removed from the DOM at runtime, not CSS-hidden:
  role workspace title, Hunter submit hint, Owner program note.
- Settings is sidebar + exactly one panel; the workspace never renders
  on settings/profile/notifications/disputes routes.
- Body 16px, headings 20/28/36–52, 8pt spacing, flat cards, mint accent
  on navy. Queue cards: 1 column phone, 2 tablet, 3 desktop. Project
  feed: 1/2/3. Detail: two columns with sticky summary ≥900px.
- Code hygiene: superseded clean10 app-shell CSS deleted, clean11 rules
  live in one section at the end of `styles.css`; older layers remain
  only where behavior tests lock their cascade. Marker
  `20270102-clean11`, `frontend/` mirrored byte-identical to `docs/`.

## clean13 audit fixes (2027-01-02)

- Trio audit P0/P1 pass, forward from clean12, no push in this change.
  Header is one grid (brand / nav / actions) aligned to the shell at
  every width; hamburger sits right on tablet/phone and the wordmark
  never clips at 320px (smaller mark/type, 40px icon buttons).
  GitHub/Search utilities drop below 1600/1400px and when signed in,
  so the header never leaves the container at 1920px. Login/signup
  show one Create-account CTA, not two.
- Workspace tabs are a grid (auto width on desktop) — Owner Overview
  and Triager Notifications pill never clip; action pills wrap whole.
  Bottom nav is public-pages-only: hidden on login/signup/verify and
  project detail (hamburger there instead), so it never covers forms.
- Project detail columns live on `.project-layout`
  (`minmax(0,1fr) 360px` ≥900px, aside sticky/start-aligned); the card
  itself is one column, so no 400px void or narrow main column.
  Detail tabs flex equally (3×2 grid on phone); the mobile CTA is
  static below 900px and never covers health/checklist content.
- Checkbox rows are 18px box + 12px gap with the label beside it
  (Settings API scopes included); accordions/folds carry 16px inline
  padding; auth/settings/auditor forms cap at 560px and pages align
  to the hero edge; footer is Brand–Product–Legal with Auditor under
  Product; nested panels flatten to hairlines; small-text contrast
  floor raised; radius scale 10/14/18 + pill.
- Code: `clean12.js` renamed to `clean13.js`
  (`SealedScopeClean13`, one-release `SealedScopeClean12` alias),
  marker `20270102-clean13` (index 22 refs, privacy 3), dead CSS
  `.trust-timeline`/`.ti-block`/`@keyframes sk` deleted,
  `test/clean13.test.js`, QA `.e2e/qa-clean13.js` →
  `.e2e/shots-clean13/` (full-page all POVs 320/390/768/1920 plus
  viewport shots for the bottom-nav area). `frontend/` mirrored
  byte-identical to `docs/`.

## clean15 (2027-01-02, trio cross-check loop)
- Header actions+hamburger one group at right ≤899px; privacy uses
  the same shell (no two-row nav exception). Banner is a quiet pill.
- Formula card is Home-only; How explains payout in steps/FAQ.
  Home carries a one-line proof strip (example vault + receipt link).
- Opportunities table is a real 4-column grid with its own
  `.project-table-head` (never the card grid); detail submit CTA is
  sticky ≤899px with safe-area, no void under it.
- Report/queue rows are structured: title + status pill head, short
  sub, flag chips, Next line, who/deadline line — no dot-soup.
  Leaderboard empty is one line + CTA, no placeholder ranks.
- One accent token (#63b8a6 desaturated teal everywhere; drift
  #5eead4 removed). `clean15.js` (`SealedScopeClean15`, one-release
  Clean14 alias), marker `20270102-clean15`, QA
  `.e2e/qa-clean15.js` → `.e2e/shots-clean15/`, mirror identical.

## clean16 (2027-01-02, live clean15 evidence package)
- Root cause: a long cascade chunk sits inside an unclosed
  `@media(min-width:760px)`, so app-actions / rc-checks / check-row /
  login-roles rules never reached phones. Clean16 re-declares those
  components for all widths instead of unleashing the chunk.
- Header ≤899: brand/actions shrink, wallet pill leaves the bar
  ≤640 (profile menu / auditor decrypt still connect), hamburger is
  a fixed 44px target — on-screen in every role/auditor mobile shot.
- Next actions are pill buttons with gaps; verify checklist chips
  wrap; API scope checkbox + label sit side by side; signup role
  picker stacks on phones with unclipped helper text.
- Opportunities: search is a 48px field (never an oval), controls
  show at every width even with one project (tablet), phones render
  grid cards and hide the Grid/Table toggle so it never lies; the
  stored view preference applies again ≥761px.
- `clean16.js` (`SealedScopeClean16`, one-release Clean15 alias),
  marker `20270102-clean16`, QA `.e2e/qa-clean16.js` →
  `.e2e/shots-clean16/`, mirror identical.

## clean17 (2027-01-02, clean16 package findings)
- Settings pills re-declared for all widths at the end of
  `styles.css` (muted, no underline; active solid accent /
  accent-ink) — the originals sat in the trapped min-760px chunk,
  so phones showed teal underlined links with no active state.
- `img#sbMfaQr` hidden until a `data:` src is set (CSS
  `:not([src])`/`[src=""]` + `hidden` attribute toggled in JS), so
  no broken-image box before TOTP enrollment.
- `valid_skills` EXECUTE granted to `authenticated` (anon/public
  stay revoked): the `profiles_skills_check` constraint runs as the
  invoking role, so the old revoke 403'd every legitimate profile
  update. `supabase/migration-fix-valid-skills-grant.sql` (apply
  manually, not yet live) + fixed at source in `schema.sql` and
  `migration-platform-completion.sql`.
- `clean17.js` (`SealedScopeClean17`, one-release Clean16 alias),
  marker `20270102-clean17`, mirror identical.
- Counters: notification INSERT/UPDATE/DELETE refreshes reports
  (debounced) so chips/tab/stats do not go stale; dead realtime
  channel resubscribes after error/close/timeout. Role poll merges
  into the full profile (never replaces it), with in-flight and
  hidden-tab guards.
- Mobile workspace/project tabs are equal grids; saved-search
  pill never wraps.
