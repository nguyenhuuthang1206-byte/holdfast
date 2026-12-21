// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// Types and interfaces that a trade module has to implement, reproduced from
// https://github.com/four-meme-community/openfour-docs (contracts/interfaces and
// contracts/libraries/OpenFourTypes.sol, MIT). Only the parts used by HoldfastTradeModule.

struct ParamDescriptor {
    string name;
    string abiType;
    uint8 decimals;
    bool optional;
    string title;
    string defaultValue;
    string hint;
    string minValue;
    string maxValue;
}

struct ModuleEncodeSchema {
    string kind;
    uint8 version;
    ParamDescriptor[] params;
}

library OpenFourTypes {
    error TradeNotAllowed();

    struct FeeTier {
        address recipient;
        uint16 bps;
    }

    struct TradeContext {
        address token;
        address trader;
        uint256 amount;
        bool isBuy;
        uint256 timestamp;
        uint256 blockNumber;
        uint256 remainingForSale;
        uint256 totalRaised;
        uint256 curveQuote;
        bytes proof;
    }

    struct TradeResult {
        bool allowed;
        uint256 minAmount;
        uint256 maxAmount;
        FeeTier[] fees;
        bytes revertData;
    }
}

interface ITagDescriptor {
    function descriptor() external view returns (bytes8 tagId, string memory tag, string memory version);
}

interface IOpenFourModuleSchema {
    function moduleEncodeSchema() external pure returns (ModuleEncodeSchema memory);
}

interface IOpenFourTradeModule is ITagDescriptor {
    function init(address token, address fourCore, bytes calldata params, string calldata moduleVersion) external;

    function evaluate(OpenFourTypes.TradeContext calldata ctx)
        external
        view
        returns (OpenFourTypes.TradeResult memory result);

    function getInitParams() external view returns (bytes memory);
}
