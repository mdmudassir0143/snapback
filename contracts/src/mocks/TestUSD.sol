// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ERC20 } from "openzeppelin/token/ERC20/ERC20.sol";

/// @notice Freely mintable 6-decimal token for testnet demos. Never deploy to a mainnet.
contract TestUSD is ERC20 {
    constructor() ERC20("Snapback Test USD", "tUSD") { }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to_, uint256 amount_) external {
        _mint(to_, amount_);
    }
}
