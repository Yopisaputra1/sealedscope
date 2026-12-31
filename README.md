# SealedScope — Confidential Bug-Bounty Escrow

SealedScope is a confidential bug-bounty escrow built for the **Zama track
(Confidential Onchain Finance)** of the BNB Privacy Hackathon. It runs on
BNB Smart Chain testnet with the Zama Protocol (FHE) and a confidential
ERC-7984 token (cUSDCMock).

Severity, requested reward, approved tier and payout amount stay encrypted
end-to-end. The public chain only sees the report hash, the
researcher/triager addresses, timing and lifecycle status.

## Why confidentiality is essential

A public bounty payout leaks the researcher's ask, the approved tier and the
amount. Worse, a triager who can read the requested reward before approving
is a last mover who can shade the approved tier against the ask.
SealedScope removes that advantage:

- The researcher submits an encrypted severity claim and encrypted requested
  reward. Only the researcher can decrypt their own claim.
- The triager deliberately gets **no decrypt ACL** on the ask. The triager
  evaluates the report off-chain and commits an encrypted approved tier
  blind to the ask.
- The contract selects the tier cap branch-free over encrypted values and
  computes `entitlement = min(requested, cap[tier])` homomorphically.
- Severity caps are set once in the constructor with **no setter**, so the
  program commits to its price schedule before any offer exists and cannot
  move the cap after seeing an offer, its timing or its metadata.

If the amounts were public, the core fairness property would break. That is
why FHE is essential here, not decorative.

## Live testnet deployment

| Item | Value |
|---|---|
| Network | BNB Smart Chain testnet (chain 97) |
| Vault | `0xe95eb427c9c3106177d86ab22858d791617e2c06` |
| Confidential token | cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Underlying | USDCMock `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Explorer | https://testnet.bscscan.com/address/0xe95eb427c9c3106177d86ab22858d791617e2c06 |

End-to-end flow already executed on testnet: deploy, mint USDCMock, wrap
into cUSDCMock, fund encrypted 500, submit encrypted report (severity 2,
requested 400), approve encrypted tier 2 blind (cap 500), claim, grant
auditor. Report 0 status is `3 = Claimed`, caps read live as
`0 / 100 / 500 / 2000 / 10000`, and `nextReportId = 2` — the second report
stays `Submitted` as the pre-approval blind-triage test. All verified by
direct RPC reads; payout = `min(400, 500) = 400` cUSDCMock.

Decrypt proof per role (testnet): the researcher decrypted own severity 2,
ask 400, entitlement and receipt 400; the granted auditor decrypted only
entitlement/receipt (severity/ask denied); the triager was denied
everything, including before approval on report 1; program and unrelated
wallets were denied.

## Run it end to end (web app, testnet)

1. **Program** (approved) creates a project (scope + tier caps), sets the
   Admin/Triager wallet, clicks **Deploy vault** — their own wallet deploys
   the locked vault template on BSC testnet; the address is saved to the
   project automatically — then **Fund vault** (mint/wrap cUSDCMock, fund
   encrypted).
2. **Researcher** picks the project, writes the report, enters severity +
   ask, and submits from their wallet (both sealed with Zama FHE; the ask
   is never stored in plain text).
3. **Admin/Triager** approves a tier blind from the Triager wallet (or
   rejects with a written reason in chat).
4. **Researcher** claims once: `min(ask, cap[tier])`, amount encrypted.
5. **Auditor** (if set at deploy, disclosed in the directory) can decrypt
   only the entitlement/receipt. **Public** sees scope, caps, vault,
   status and timing — never amounts.

Every transaction is confirmed in the user's own wallet. No server key,
no custody, no automatic signing. BSC **testnet** with a **mock token** —
not audited, no real funds.

## What stays encrypted, and who can decrypt

| Value | Encrypted | Can decrypt |
|---|---|---|
| Claimed severity | Yes (`euint8`) | Researcher only |
| Requested reward | Yes (`euint64`) | Researcher only |
| Approved tier | Yes (`euint8` input) | Nobody via ACL; used homomorphically |
| Entitlement / payout | Yes (`euint64`) | Researcher + optional auditor |
| Receipt (actual transferred) | Yes (`euint64`) | Researcher + optional auditor |
| Report hash, addresses, timing, status | No | Public |
| Severity caps (policy) | No | Public by design |

## Honest limits

- FHE hides amounts, not actors. Address and timing anonymity is **not**
  claimed.
- Metadata can still leak: submission timing, lifecycle timing and
  ciphertext size may correlate with report category. A production version
  should add fixed-size padding, batched settlement windows and timing
  jitter, and should measure classifier accuracy before/after those
  mitigations instead of claiming privacy beyond what was tested.
- ERC-7984 transfers cap silently at the vault balance instead of
  reverting, so the vault stores the encrypted receipt and the program must
  keep the vault funded.
- This is a hackathon testnet build with mock tokens. It is not audited and
  must not hold real funds.

## Repository layout

- `contracts/SealedScopeVault.sol` — vault contract (Zama FHE, ERC-7984)
- `frontend/` + `docs/` — demo site (`index.html` + `styles.css` + `app.js`):
  4-step simulator plus live vault state from BSC testnet JSON-RPC,
  no wallet or signature required (`docs/` is the GitHub Pages copy)
- `tools/payout-model/` — Rust CLI mirroring the payout clamp
  `min(ask, cap[tier])` with tests (`cargo run -- 80 2`, `cargo test`)
- `scripts/testnet-flow.mjs` — end-to-end testnet flow used for the proof
  above (requires a local dummy wallet file that is never committed)
- `scripts/local-flow.js` — local Hardhat flow
- `test/` — Hardhat tests (roles, committed caps, lifecycle guards)
- `scripts/deploy.js` / `scripts/verify.js` — env-driven deploy + read-only check
- `src/config.ts` + `types/` — TypeScript deployment config and types
- `tools/payout-model/` — Rust mirror of the payout clamp, with tests
- `.github/workflows/ci.yml` — CI: compile, Hardhat tests, Rust tests
- `submission/` — ready-to-post HackQuest fields, X thread draft and video
  script

## Run locally

```bash
npm ci
npx hardhat compile
npx hardhat test
node scripts/verify.js
```

Serve the demo folder with any static file server (it loads `styles.css`
and `app.js`): `python3 -m http.server -d frontend`. The demo reads the
deployed vault directly from BSC testnet.

To reproduce the testnet flow you need your own BSC testnet dummy wallet and
a small amount of tBNB for gas. Never commit a private key; `.gitignore`
excludes the local dummy wallet file and env files.

## Submission checklist mapping

- Functioning app on Zama Protocol, deployed on BSC testnet: vault above,
  full flow executed and claimed.
- Smart contract and frontend codebase: this repository.
- Working demo on a website: https://yopisaputra1.github.io/sealedscope/
- Documentation: this README.
- 3-minute video demo: script in `submission/VIDEO-SCRIPT.md`.
- X thread/article: draft in `submission/X-THREAD.md`.
## Real app (login, roles, realtime chat)

Email auth, Program/Admin/Researcher roles, reports and realtime chat run on
Supabase (free tier) with row-level security per role. Setup in ±10 minutes:
see [SUPABASE-SETUP.md](SUPABASE-SETUP.md), schema in
[`supabase/schema.sql`](supabase/schema.sql), RLS negative tests in
[`supabase/tests-rls.sql`](supabase/tests-rls.sql). With empty config in
`frontend/config.js` the site falls back to the local demo. Ask/severity/
entitlement are never stored in plaintext — only sealed on-chain references.
