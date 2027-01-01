# SealedScope — Confidential Bug-Bounty Payouts

**Demo:** https://yopisaputra1.github.io/sealedscope/ ·
**Track:** Zama (Confidential Onchain Finance), BNB Privacy Hackathon ·
**Network:** BSC testnet (chain 97), mock token, no real funds, not audited.

A bug-bounty platform where the payout negotiation is sealed. The Hunter's
severity claim and requested reward ("ask") are encrypted with Zama FHE.
The Triager approves a tier **blind** — no decrypt access to the ask — and
the vault pays `min(ask, cap[tier])` homomorphically. Caps are locked in
the vault constructor with no setter, so a program cannot move its price
schedule after seeing an offer.

## Roles

| Role | Can do | Cannot see |
|---|---|---|
| Project Owner | Create project, deploy + fund vault, assign Triagers, pause submissions | Ask, severity, payout amount |
| Hunter | Submit sealed report, chat, claim once, appeal once | Other reports, tier before decision |
| Triager | Triage assigned projects, approve tier blind, request info | Ask and severity (no decrypt ACL) |
| Auditor | Decrypt entitlement/receipt when granted | Severity, ask, report body |
| Public | Scope, caps, vault, status, timing, points leaderboard | Amounts, report contents |

Report text and chat are access-controlled in Supabase (row-level
security per role), not end-to-end encrypted. Only severity, ask,
approved tier, entitlement and receipt are FHE-sealed on-chain.

## Testnet proof

| Item | Value |
|---|---|
| Vault | `0xe95eb427c9c3106177d86ab22858d791617e2c06` |
| Confidential token | cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Caps | `0 / 100 / 500 / 2000 / 10000` |

Executed end to end on BSC testnet: fund 500 → submit severity 2, ask 400
→ approve tier 2 blind (cap 500) → claim 400. Decrypt checks: Hunter reads
own severity/ask/entitlement/receipt; granted Auditor reads only
entitlement/receipt; Triager, Owner and unrelated wallets are denied.
Verify with `node scripts/verify.js` (read-only RPC).

## Run locally

```bash
npm ci
npm run test:node        # Node suites (UI, roles, triage, cascade, security)
npx hardhat test         # vault contract suite
npm run test:rust        # payout clamp model
python3 -m http.server -d frontend   # demo site
```

The web app (email/Google/wallet sign-in, roles, realtime chat, triage
queue, disputes, notifications) runs on Supabase; setup is in
[SUPABASE-SETUP.md](SUPABASE-SETUP.md). Every transaction is confirmed in
the user's own wallet — no server key, no custody, no auto-signing.

## Repository layout

- `contracts/` — `SealedScopeVault.sol` (Zama FHE, ERC-7984)
- `frontend/` — the web app (vanilla HTML/CSS/JS, one design system in
  `styles.css`: tokens / base / components / pages / responsive)
- `docs/` — byte-identical GitHub Pages copy of `frontend/` (CI checks this)
- `supabase/` — schema, migrations, Edge Functions (chat email alerts,
  vault-transition verifier, platform API)
- `test/` — Node suites + Hardhat contract tests
- `tools/payout-model/` — Rust mirror of the `min(ask, cap)` clamp
- `submission/` — HackQuest fields, X thread draft, video script

## Honest limits

- Testnet demo with a mock token. Not audited; never hold real funds.
- FHE hides amounts, not actors: addresses, timing and report hashes are
  public. No anonymity claim.
- The proof vault above has no pause/refund; vaults deployed from the
  current template support pause/refund of unclaimed funds.
- Leaderboard ranks reputation points only (10 per valid report, 2 per
  accepted duplicate), never amounts.
- Duplicate detection flags candidates for a human Triager; it never
  auto-rejects. First valid report wins.

Design notes: [DESIGN.md](DESIGN.md) · Role access: [ROLE-ACCESS.md](ROLE-ACCESS.md)
· Feature matrix: [FEATURE-MATRIX.md](FEATURE-MATRIX.md)
