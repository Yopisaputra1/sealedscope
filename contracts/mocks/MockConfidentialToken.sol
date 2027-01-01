// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title MockConfidentialToken — LOCAL TEST ONLY, never deploy for real.
/// @notice Plaintext stand-in for the ERC-7984 surface the vault uses, so
///         pause/refund accounting can be tested on Hardhat where no FHE
///         coprocessor exists. Handles encode the amount directly
///         (bytes32(uint256(amount))) — the opposite of confidential.
///         It mirrors ERC-7984's silent-cap transfer semantics: a transfer
///         above the balance moves only the balance instead of reverting.
contract MockConfidentialToken {
    mapping(address => uint64) public balances; // plaintext, test only

    function setBalance(address account, uint64 amount) external {
        balances[account] = amount;
    }

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return euint64.wrap(bytes32(uint256(balances[account])));
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred) {
        return _move(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred)
    {
        return _move(from, to, amount);
    }

    function isOperator(address, address) external pure returns (bool) {
        return true;
    }

    function _move(address from, address to, euint64 amount) internal returns (euint64) {
        uint256 requested = uint256(euint64.unwrap(amount));
        uint64 moved = requested > balances[from] ? balances[from] : uint64(requested);
        balances[from] -= moved;
        balances[to] += moved;
        return euint64.wrap(bytes32(uint256(moved)));
    }
}
