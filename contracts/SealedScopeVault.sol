// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @notice Minimal ERC-7984 surface used by the vault (OpenZeppelin IERC7984).
/// @dev cUSDCMock on BSC testnet is wired at deploy time; nothing is hardcoded
///      here so the same bytecode works against a local mock in tests.
interface IERC7984Minimal {
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);
    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred);
    function confidentialBalanceOf(address account) external view returns (euint64);
    function isOperator(address holder, address spender) external view returns (bool);
}

/// @title SealedScopeVault — confidential bug-bounty escrow (spike)
/// @notice Severity, requested reward, approved tier and payout amount stay
///         encrypted end-to-end. The public chain only sees the report hash,
///         the researcher/triager addresses, timing and lifecycle status.
///         Address/timing anonymity is NOT claimed: FHE hides amounts, not actors.
contract SealedScopeVault is ZamaBscConfig {
    enum Status {
        None,
        Submitted,
        Approved,
        Claimed,
        Rejected
    }

    struct Report {
        address researcher;
        bytes32 reportHash;
        euint8 claimedSeverity; // encrypted, ACL: researcher only (see submitReport)
        euint64 requestedReward; // encrypted, ACL: researcher only (see submitReport)
        euint64 entitlement; // encrypted payout, ACL: researcher + auditor
        euint64 receipt; // encrypted actual transferred, ACL: researcher + auditor
        uint64 deadline;
        Status status;
        /// @dev accumulatedPausedDuration snapshot at submit. Pauses after
        ///      submit extend this report's effective deadline by exactly
        ///      the paused overlap, so pausing approvals can never be used
        ///      to run out a hunter's clock (see effectiveReportDeadline).
        uint64 pausedAtSubmit;
    }

    IERC7984Minimal public immutable token;
    address public immutable program; // funds the vault, owns policy
    address public immutable triager; // approves severity (encrypted), fixed at deploy
    address public immutable auditor; // selective disclosure: decrypts receipts only, fixed at deploy

    /// @notice Public severity caps in token base units (6 decimals assumed).
    ///         Policy is public by design; which tier a report lands in is not.
    /// @dev Game-theory commit: caps are set once in the constructor and there
    ///      is deliberately NO setter, so the program commits to the price
    ///      schedule before any researcher offer exists and cannot move the
    ///      cap after seeing an offer, its timing, or its metadata. (Solidity
    ///      `immutable` does not support arrays; absence of a setter plus
    ///      constructor-only assignment is the enforcement.)
    uint64[5] public severityCaps;

    /// @notice Extra claim window after a report's (pause-extended)
    ///         deadline. Approval must land by the deadline; an approved
    ///         hunter then has this long to claim before the entitlement
    ///         expires and the remainder may be refunded.
    uint64 public constant CLAIM_WINDOW = 30 days;

    uint256 public nextReportId;
    mapping(uint256 => Report) private _reports;
    mapping(address => mapping(bytes32 => bool)) public reportHashUsed; // replay guard, per researcher

    // ------------------------------------------------------- pause / refund
    /// @notice Pause blocks submitReport + approve only. Claim, reject and
    ///         fund deliberately keep working while paused: a pause must
    ///         never trap an approved hunter's payout or stop the program
    ///         topping the vault up. Report deadlines extend by the paused
    ///         overlap, so pause cannot expire a pending report either.
    bool public paused;
    /// @notice Terminal: set by refund(). A refunded vault accepts no new
    ///         reports, approvals or funding, so refunded funds can never
    ///         be advertised to fresh hunters from an empty vault.
    bool public refunded;
    /// @notice Latest raw report deadline ever submitted (0 = none yet).
    uint64 public latestReportDeadline;
    uint64 public pauseStartedAt; // 0 when not paused
    uint64 public accumulatedPausedDuration; // finalized pause seconds
    /// @notice Approved-but-unclaimed report count. The reserved AMOUNT
    ///         cannot be tracked in plaintext: entitlements are encrypted
    ///         and the contract must not (and cannot) branch on them.
    ///         So refund is all-or-nothing and time-gated instead of
    ///         partial: while any live report exists it waits until every
    ///         approval/claim window has expired (refundUnlockAt), and
    ///         only then drains whatever balance remains. Counts are
    ///         public lifecycle metadata, like status; amounts stay sealed.
    uint256 public approvedUnclaimedCount;
    /// @notice Submitted + Approved reports (live, not yet resolved).
    uint256 public pendingReportCount;
    /// @notice Encrypted handle of the refunded amount (decrypt ACL is
    ///         granted by the token to the program as transfer recipient).
    euint64 public refundReceipt;

    event ReportSubmitted(uint256 indexed id, address indexed researcher, bytes32 reportHash);
    event ReportApproved(uint256 indexed id);
    event ReportRejected(uint256 indexed id);
    event PayoutClaimed(uint256 indexed id, address indexed researcher);
    event VaultFunded(address indexed from);
    event VaultPaused(address indexed by);
    event VaultUnpaused(address indexed by);
    event VaultRefunded(address indexed program);

    error NotProgram();
    error NotTriager();
    error NotResearcher();
    error ReportHashReplay();
    error BadStatus();
    error Expired();
    error ZeroAddress();
    error RoleConflict();
    error BadCaps();
    error DeadlineTooFar();
    error SelfTriage();
    error VaultIsPaused();
    error AlreadyPaused();
    error NotPaused();
    error RefundLocked();
    error AlreadyRefunded();

    constructor(
        IERC7984Minimal token_,
        address program_,
        address triager_,
        address auditor_,
        uint64[5] memory caps_
    ) {
        if (address(token_) == address(0) || program_ == address(0) || triager_ == address(0)) {
            revert ZeroAddress();
        }
        // Separation of duties is committed at deploy: the funder cannot
        // also approve, and a nonzero auditor must be a third party.
        if (program_ == triager_) revert RoleConflict();
        if (auditor_ != address(0) && (auditor_ == program_ || auditor_ == triager_)) {
            revert RoleConflict();
        }
        // Tier 0 pays nothing; higher tiers never pay less than lower ones.
        if (caps_[0] != 0) revert BadCaps();
        for (uint256 i = 1; i < 5; i++) {
            if (caps_[i] < caps_[i - 1]) revert BadCaps();
        }
        token = token_;
        program = program_;
        triager = triager_;
        auditor = auditor_; // may be zero: selective disclosure disabled
        severityCaps = caps_;
    }

    // ------------------------------------------------------------------ fund
    /// @notice Program funds the vault. Requires the program to have called
    ///         token.setOperator(address(this), until) beforehand (ERC-7984
    ///         operator pattern replaces ERC-20 allowance).
    function fund(externalEuint64 amountInput, bytes calldata inputProof) external {
        if (msg.sender != program) revert NotProgram();
        if (refunded) revert AlreadyRefunded(); // terminal vault: no re-funding a drained shell
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        FHE.allowTransient(amount, address(token));
        token.confidentialTransferFrom(program, address(this), amount);
        emit VaultFunded(program);
    }

    // --------------------------------------------------------------- submit
    function submitReport(
        bytes32 reportHash,
        externalEuint8 severityInput,
        bytes calldata severityProof,
        externalEuint64 requestedInput,
        bytes calldata requestedProof,
        uint64 deadline
    ) external returns (uint256 id) {
        if (refunded) revert AlreadyRefunded();
        if (paused) revert VaultIsPaused();
        if (reportHashUsed[msg.sender][reportHash]) revert ReportHashReplay();
        if (deadline <= block.timestamp) revert Expired();
        if (deadline > block.timestamp + 90 days) revert DeadlineTooFar();
        reportHashUsed[msg.sender][reportHash] = true;

        euint8 severity = FHE.fromExternal(severityInput, severityProof);
        euint64 requested = FHE.fromExternal(requestedInput, requestedProof);

        id = nextReportId++;
        Report storage r = _reports[id];
        r.researcher = msg.sender;
        r.reportHash = reportHash;
        r.claimedSeverity = severity;
        r.requestedReward = requested;
        r.deadline = deadline;
        r.status = Status.Submitted;
        r.pausedAtSubmit = accumulatedPausedDuration;
        pendingReportCount++;
        if (deadline > latestReportDeadline) latestReportDeadline = deadline;

        // ACL: contract reuses both handles at approval; only the researcher
        // may decrypt their own severity claim and requested reward.
        // The triager deliberately gets NO decrypt ACL on either handle:
        // a triager who can read the requested reward before approving a
        // tier is a last-mover who can shade the approved tier against the
        // ask (first-price shading in reverse). The triager evaluates the
        // report itself off-chain and commits an encrypted approved tier
        // blind to the ask; the contract clamps min(requested, cap[tier]).
        // Outsiders get nothing; nothing is made publicly decryptable.
        FHE.allowThis(severity);
        FHE.allowThis(requested);
        FHE.allow(severity, msg.sender);
        FHE.allow(requested, msg.sender);

        emit ReportSubmitted(id, msg.sender, reportHash);
    }

    // -------------------------------------------------------------- approve
    /// @notice Triager submits the approved severity encrypted. The contract
    ///         homomorphically selects the cap for that tier and clamps the
    ///         requested reward: entitlement = min(requested, cap[tier]).
    ///         Tier 0 (invalid) and any tier above 4 select cap 0, so an
    ///         out-of-range severity can never widen the payout.
    function approve(
        uint256 id,
        externalEuint8 approvedSeverityInput,
        bytes calldata severityProof
    ) external {
        if (msg.sender != triager) revert NotTriager();
        if (refunded) revert AlreadyRefunded();
        if (paused) revert VaultIsPaused();
        Report storage r = _reports[id];
        if (r.status != Status.Submitted) revert BadStatus();
        if (r.researcher == triager) revert SelfTriage();
        if (block.timestamp > effectiveReportDeadline(id)) revert Expired();

        euint8 tier = FHE.fromExternal(approvedSeverityInput, severityProof);

        // Branch-free cap selection: no plaintext branch on encrypted tier.
        euint64 cap = FHE.asEuint64(0);
        for (uint8 i = 1; i < 5; i++) {
            ebool isTier = FHE.eq(tier, i);
            cap = FHE.select(isTier, FHE.asEuint64(severityCaps[i]), cap);
        }

        euint64 entitlement = FHE.min(r.requestedReward, cap);
        r.entitlement = entitlement;
        r.status = Status.Approved;
        approvedUnclaimedCount++; // pending unchanged: still live until claim

        FHE.allowThis(entitlement);
        FHE.allow(entitlement, r.researcher);
        if (auditor != address(0)) {
            FHE.allow(entitlement, auditor); // selective disclosure
        }

        emit ReportApproved(id);
    }

    function reject(uint256 id) external {
        if (msg.sender != triager) revert NotTriager();
        Report storage r = _reports[id];
        if (r.status != Status.Submitted) revert BadStatus();
        if (r.researcher == triager) revert SelfTriage();
        r.status = Status.Rejected;
        pendingReportCount--;
        emit ReportRejected(id);
    }

    // ---------------------------------------------------------------- claim
    /// @notice Researcher claims the encrypted entitlement exactly once.
    /// @dev Status flips before the external token call (CEI), so a callback
    ///      or a second call cannot double-claim. ERC-7984 transfers cap
    ///      silently at the vault balance instead of reverting, so the actual
    ///      transferred handle is stored as the receipt for the researcher
    ///      and auditor to decrypt; the program must keep the vault funded.
    function claim(uint256 id) external {
        Report storage r = _reports[id];
        if (msg.sender != r.researcher) revert NotResearcher();
        if (r.status != Status.Approved) revert BadStatus();
        // Claim stays open CLAIM_WINDOW past the (pause-extended) deadline
        // and is never blocked by pause or refund state: an approved
        // entitlement can only expire by the hunter not claiming in time.
        if (block.timestamp > effectiveReportDeadline(id) + CLAIM_WINDOW) revert Expired();

        r.status = Status.Claimed;
        approvedUnclaimedCount--;
        pendingReportCount--;

        FHE.allowTransient(r.entitlement, address(token));
        euint64 transferred = token.confidentialTransfer(r.researcher, r.entitlement);
        r.receipt = transferred;

        FHE.allowThis(transferred);
        FHE.allow(transferred, r.researcher);
        if (auditor != address(0)) {
            FHE.allow(transferred, auditor);
        }

        emit PayoutClaimed(id, r.researcher);
    }

    // ---------------------------------------------------------- pause/refund
    /// @notice Program pauses new submissions and approvals (incident /
    ///         program wind-down). Existing reports keep their full
    ///         remaining time: deadlines extend by the paused overlap,
    ///         and claim/reject/fund are unaffected.
    function pause() external {
        if (msg.sender != program) revert NotProgram();
        if (refunded) revert AlreadyRefunded();
        if (paused) revert AlreadyPaused();
        paused = true;
        pauseStartedAt = uint64(block.timestamp);
        emit VaultPaused(msg.sender);
    }

    function unpause() external {
        if (msg.sender != program) revert NotProgram();
        if (!paused) revert NotPaused();
        accumulatedPausedDuration += uint64(block.timestamp) - pauseStartedAt;
        paused = false;
        pauseStartedAt = 0;
        emit VaultUnpaused(msg.sender);
    }

    /// @notice Report deadline extended by every paused second since the
    ///         report was submitted (including an ongoing pause).
    ///         Approval must land by this time; claim by this + CLAIM_WINDOW.
    function effectiveReportDeadline(uint256 id) public view returns (uint256) {
        Report storage r = _reports[id];
        if (r.status == Status.None) return 0;
        uint256 pausedSinceSubmit = accumulatedPausedDuration - r.pausedAtSubmit;
        if (paused) pausedSinceSubmit += block.timestamp - pauseStartedAt;
        return uint256(r.deadline) + pausedSinceSubmit;
    }

    /// @notice Earliest time refund() may drain the vault while live
    ///         reports exist: after the latest report's approval deadline
    ///         (pause-extended), plus CLAIM_WINDOW while any approved
    ///         entitlement is still unclaimed. Conservative by design —
    ///         it uses the latest deadline and total pause time, so it can
    ///         only ever be later than a given hunter's real expiry.
    ///         Returns 0 when no report was ever submitted.
    function refundUnlockAt() public view returns (uint256) {
        if (latestReportDeadline == 0) return 0;
        uint256 unlock = uint256(latestReportDeadline) + accumulatedPausedDuration;
        if (paused) unlock += block.timestamp - pauseStartedAt;
        if (approvedUnclaimedCount > 0) unlock += CLAIM_WINDOW;
        return unlock;
    }

    /// @notice Whether refund() would succeed right now (ignoring caller:
    ///         refund itself additionally requires the program wallet).
    function canRefund() public view returns (bool) {
        if (refunded || paused) return false;
        // No live report = no entitlement and nothing awaiting approval,
        // so the remaining balance is unbound and refundable at once.
        // The terminal `refunded` flag then blocks fresh submissions.
        if (pendingReportCount == 0) return true;
        return block.timestamp > refundUnlockAt();
    }

    /// @notice Program reclaims the entire remaining confidential balance.
    /// @dev All-or-nothing, never partial: the reserved amount behind
    ///      approved-unclaimed entitlements is encrypted, so no plaintext
    ///      "balance minus reserved" exists to refund safely. Instead the
    ///      time gate above guarantees every approval window and every
    ///      approved hunter's claim window has fully expired (or no live
    ///      report exists) before any funds move — the drain can therefore
    ///      only contain money no hunter can still claim. The balance
    ///      handle's ACL already covers this vault (holder) and the token
    ///      contract itself, and ERC-7984 grants the recipient decrypt
    ///      ACL on the transferred handle, so no extra FHE grant is made
    ///      here; the auditor gets no refund-receipt grant.
    function refund() external {
        if (msg.sender != program) revert NotProgram();
        if (refunded) revert AlreadyRefunded();
        if (paused) revert VaultIsPaused(); // unpause first: finalize pause accounting
        if (!canRefund()) revert RefundLocked();

        refunded = true; // CEI: terminal before the external token call
        euint64 balance = token.confidentialBalanceOf(address(this));
        refundReceipt = token.confidentialTransfer(program, balance);
        emit VaultRefunded(program);
    }

    // ---------------------------------------------------------------- views
    /// @notice Handles are public bytes32; decryption is ACL-gated off-chain
    ///         by the KMS/relayer, so returning a handle leaks no plaintext.
    function getReport(uint256 id)
        external
        view
        returns (
            address researcher,
            bytes32 reportHash,
            euint8 claimedSeverity,
            euint64 requestedReward,
            euint64 entitlement,
            euint64 receipt,
            uint64 deadline,
            Status status
        )
    {
        Report storage r = _reports[id];
        return (
            r.researcher,
            r.reportHash,
            r.claimedSeverity,
            r.requestedReward,
            r.entitlement,
            r.receipt,
            r.deadline,
            r.status
        );
    }

}
