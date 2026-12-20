// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.8.28;

/// @notice Test asset for the local simulation. Not a real token.
contract DemoMeme {
    string public constant name = "Demo Meme";
    string public constant symbol = "DEMO";
    uint8 public constant decimals = 18;
    mapping(address => uint256) public balanceOf;
    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor() {
        balanceOf[msg.sender] = 1_000_000_000 ether;
        emit Transfer(address(0), msg.sender, 1_000_000_000 ether);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }
}
