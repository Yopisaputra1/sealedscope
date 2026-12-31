# SealedScope — Simple Video Script (90–120 seconds)

Record the demo page: https://yopisaputra1.github.io/sealedscope/#simulator
Testnet only. Do not show any private key, seed phrase, or wallet balance.

## 1. Problem (0:00–0:25)

**Visual:** Page title: "Private bug-bounty payouts". Point at the Program / Admin / Researcher roles.

**Say:**
> "Bug bounties pay researchers. But on a public chain, everyone can see the payout. The triager can also see how much the researcher asked for, before approving. That is not fair. SealedScope fixes this with encrypted amounts on BNB Smart Chain testnet."

## 2. Demo (0:25–1:15)

**Visual:** Simulator (example numbers only). Click in order: Fund → Submit → Approve → Claim. Use the preset: ask 80, cap 50.

**Say:**
> "Here is the flow. First, the program funds the vault. The reward caps are fixed at the start. Nobody can change them later.
>
> Next, the researcher submits a report and asks for 80. The ask is encrypted. The triager cannot read it.
>
> The triager approves a tier. That tier has a cap of 50. The triager still cannot see the ask.
>
> Then the researcher claims. The contract pays the smaller number: min of 80 and 50. So the payout is 50. The ask was never opened on-chain."

## 3. Live proof (1:15–1:40)

**Visual:** Scroll to the live testnet proof panel. Point at report 0, status Claimed, and the caps.

**Say:**
> "This is not just a demo. The vault is live on BSC testnet. The real flow already ran with different numbers: funded 500, asked 400, approved blind with a cap of 500, claimed 400. Report zero shows Claimed, and the triager could not decrypt the ask. You can check it yourself from the links on this page."

## 4. Honest close (1:40–2:00)

**Visual:** Honest limits section, then back to the title.

**Say:**
> "One honest limit: amounts are hidden, but addresses and timing are still public. We do not claim full anonymity. SealedScope hides the money, so the process stays fair. Thank you."

## Recording notes

- Keep the final video under 3 minutes. This script reads in about 90–120 seconds at a calm pace.
- Read the "Say" lines exactly, or close to them. Simple English is fine.
- Fill the final video URL into `HACKQUEST-FIELDS.md` before submitting.
