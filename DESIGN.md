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
