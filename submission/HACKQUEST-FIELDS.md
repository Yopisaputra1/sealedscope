# SealedScope — HackQuest Submission Fields (ready to paste)

Hackathon: BNB Privacy Hackathon (HackQuest)
Track: Zama — Confidential Onchain Finance
Deadline: January 15, 2027, 23:59 UTC

Repo and demo URLs below are public. Fill the X post and video URLs only
after they are public. Do not submit with placeholders.

## Project name

SealedScope

## Tagline

Confidential bug-bounty escrow where the triager approves blind to the ask.

## Short description

SealedScope is a confidential bug-bounty escrow on BNB Smart Chain testnet
using the Zama Protocol and a confidential ERC-7984 token. Severity,
requested reward, approved tier and payout stay encrypted end-to-end. The
triager commits an encrypted tier without decrypt access to the researcher's
ask, and the contract clamps the payout homomorphically with
min(requested, cap[tier]). Severity caps are committed in the constructor
with no setter, so the program cannot move its price schedule after seeing
an offer.

## Long description

Public bounty payouts leak the researcher's ask, the approved tier and the
amount, and a triager who can read the requested reward before approving can
shade the tier against the ask. SealedScope makes confidentiality the
fairness mechanism itself.

The program funds the vault with encrypted cUSDCMock. The researcher submits
a report hash plus encrypted severity and encrypted requested reward; only
the researcher can decrypt their own claim. The triager deliberately gets no
decrypt ACL on the ask and submits an encrypted approved tier. The contract
selects the tier cap branch-free over encrypted values and computes the
encrypted entitlement. The researcher claims exactly once, and the encrypted
receipt is stored for the researcher and an optional auditor for selective
disclosure.

Live proof on BSC testnet: vault
0xe95eb427c9c3106177d86ab22858d791617e2c06, token cUSDCMock
0xbD875FBC6048461f703691793049Da082CeF9e78. The full flow was executed end
to end: fund encrypted 500, submit encrypted report (severity 2, requesting
400), approve encrypted tier 2 blind with cap 500, claim 400 =
min(400, 500), grant auditor. Report 0 status is Claimed, caps read live as
0 / 100 / 500 / 2000 / 10000, and nextReportId is 2 — report 1 stays
Submitted as the pre-approval blind-triage test. All verified by RPC reads.

Decrypt proof per role: the researcher decrypted their own severity 2, ask
400, entitlement and receipt 400 cUSDCMock; the granted auditor decrypted
only entitlement/receipt (severity and ask denied); the triager was denied
everything, including before approval on report 1; the program and
unrelated wallets were denied.

The web app also has Program / Admin / Researcher roles with email login,
reports and realtime chat (Supabase, row-level security per role); ask,
severity and entitlement are never stored in plaintext off-chain.

Honest limits: FHE hides amounts, not actors. Address and timing anonymity
is not claimed, and metadata such as timing or ciphertext size can still
leak category information. Production hardening would add fixed-size
padding, batched settlement and timing jitter, with measured classifier
accuracy before and after.

## Links

- Codebase: https://github.com/Yopisaputra1/sealedscope
- App website / demo: https://yopisaputra1.github.io/sealedscope/
- X post/thread: [X_POST_URL]
- Video pitch (max 3 minutes): [VIDEO_URL]
- Contract (BSC testnet): https://testnet.bscscan.com/address/0xe95eb427c9c3106177d86ab22858d791617e2c06

## Tech stack

Solidity, Zama Protocol FHE (@fhevm/solidity), ERC-7984 confidential token
(cUSDCMock), Hardhat, ethers, Zama SDK relayer, HTML/CSS/JS frontend
reading BSC testnet JSON-RPC, Rust payout model, Supabase (email auth,
Postgres row-level security, realtime chat) for Program/Admin/Researcher
roles.

## How to test

1. Open the demo website. It reads the deployed vault directly from BSC
   testnet; no wallet or signature is required.
2. Check the live testnet proof panel: nextReportId 2, report 0 status
   Claimed, public severity caps 0 / 100 / 500 / 2000 / 10000 and the
   token address. Use the Retry button if the RPC read fails.
3. Open the vault on BscScan testnet from the demo page.
4. Read the README confidentiality table for what stays encrypted and who
   can decrypt.

## Submission requirements check (official)

- Functioning application built on the Zama Protocol and deployed on BNB
  Smart Chain testnet: yes, vault above, full flow claimed.
- Smart contract and frontend code base: repository link required.
- Working demo deployed on a website: demo URL required.
- Clear, well-structured project documentation: README in repository.
- 3-minute video demo pitching the project: video URL required.
- Thread or article published on X introducing the project: X URL required.
- BNB Chain general submission: codebase, app website, X post and video
  pitch links by January 15, 2027, 23:59 UTC.

Official sources checked 2026-12-31:
- https://www.zama.org/post/zama-developer-program-mainnet-season-6-build-confidential-finance-on-bnb-chain
- https://www.bnbchain.org/en/blog/introducing-the-bnb-chain-privacy-hackathon-with-65-000-in-base-prizes
