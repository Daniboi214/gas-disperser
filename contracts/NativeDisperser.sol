// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Distributes the exact msg.value as equal native-coin transfers.
/// @dev A failed recipient transfer reverts the entire batch. No funds are retained.
contract NativeDisperser {
    uint256 public constant MAX_RECIPIENTS = 200;

    error InvalidBatchSize();
    error InvalidAmount();
    error IncorrectValue();
    error ZeroRecipient(uint256 index);
    error TransferFailed(uint256 index);

    function disperse(address[] calldata recipients, uint256 amountEach) external payable {
        uint256 count = recipients.length;
        if (count == 0 || count > MAX_RECIPIENTS) revert InvalidBatchSize();
        if (amountEach == 0) revert InvalidAmount();
        if (msg.value != amountEach * count) revert IncorrectValue();

        for (uint256 i; i < count; ++i) {
            address recipient = recipients[i];
            if (recipient == address(0)) revert ZeroRecipient(i);
            (bool ok, ) = payable(recipient).call{value: amountEach}("");
            if (!ok) revert TransferFailed(i);
        }
    }
}
