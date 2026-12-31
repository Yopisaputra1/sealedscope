# SealedScope — X Thread Draft (ready to post, do not post yet)

Replace `[VIDEO_URL]` with the final public link before posting. Demo and
repo links below are already public. Tagging follows the official Zama guidance: @zama and
@BNBCHAIN with #ZamaDeveloperProgram.

---

1/ Introducing SealedScope: confidential bug-bounty escrow on BNB Smart
Chain testnet, built with the Zama Protocol for the BNB Privacy Hackathon.

Severity, requested reward, approved tier and payout stay encrypted. The
chain only sees a report hash, addresses, timing and status.

2/ Why does confidentiality matter here? A public payout leaks the ask, the
tier and the amount. Worse, a triager who can read the requested reward
before approving can shade the tier against the ask.

SealedScope removes that last-mover advantage.

3/ How it works:
- Caps are public policy, set once in the constructor. No setter.
- Researcher submits encrypted severity + encrypted requested reward.
- Triager approves an encrypted tier blind to the ask.
- Contract computes min(requested, cap[tier]) homomorphically.
- Researcher claims the confidential payout exactly once.

4/ Live on BSC testnet:
Vault: 0xe95eb427c9c3106177d86ab22858d791617e2c06
Token: cUSDCMock

Full flow executed: fund encrypted 500, request 400 (severity 2), approve
tier 2 blind (cap 500), claim 400 = min(400, 500). Report 0 status:
Claimed. Decrypt proof: researcher reads own ask/receipt, granted auditor
reads receipt only, triager is denied everything — even before approval.

5/ Honest limits: FHE hides amounts, not actors. We do not claim address or
timing anonymity, and metadata can still leak category information.
Production hardening needs padding, batching and timing jitter, measured
honestly.

6/ Demo: https://yopisaputra1.github.io/sealedscope/
Code: https://github.com/Yopisaputra1/sealedscope
Video: [VIDEO_URL]

Built for confidential onchain finance where confidentiality is the
fairness mechanism itself.

@zama @BNBCHAIN #ZamaDeveloperProgram
