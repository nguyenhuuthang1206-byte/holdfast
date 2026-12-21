// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.8.28;

import {
    OpenFourTypes, ParamDescriptor, ModuleEncodeSchema,
    IOpenFourTradeModule, IOpenFourModuleSchema
} from "./OpenFourInterfaces.sol";

interface IHoldfastGateView {
    function scopeOf(uint256 epoch, bytes32 perk) external view returns (uint256);
    function admitted(uint256 scope, address recipient) external view returns (bool);
}

/// @title HoldfastTradeModule
/// @notice OpenFour trade module. For the first `holderWindow` seconds after init only wallets
///         admitted by a HoldfastGate perk may buy, and they pay a lower fee. After that
///         everyone may trade at the base fee. The gate admits a fresh wallet without
///         revealing which registered holder it belongs to.
/// @dev `evaluate` is view and never reverts: a rejection is `allowed = false` plus revert data.
contract HoldfastTradeModule is IOpenFourTradeModule, IOpenFourModuleSchema {
    struct Config {
        IHoldfastGateView gate;
        uint256 epoch;
        bytes32 perk;
        uint64 holderOnlyUntil;
        uint16 baseFeeBps;
        uint16 holderFeeBps;
        address feeRecipient;
    }

    string public constant TAG = "module.trade.holdfast_holder_window_v1";
    uint16 public constant MAX_FEE_BPS = 1_000;

    error HoldersOnlyWindow(uint64 opensAt);
    error WrongToken(address expected, address got);
    error NotInitialized();
    error GateUnavailable();

    address public boundToken;
    address public fourCore;
    bool public initialized;
    Config public config;
    bytes private _initParams;
    string private _moduleVersion;

    function init(address token, address fourCore_, bytes calldata params, string calldata moduleVersion_) external override {
        require(!initialized, "Trade: already initialized");
        require(fourCore_ != address(0) && token != address(0), "Trade: zero address");
        (address gate, uint256 epoch, uint256 perkId, uint256 windowSeconds, uint16 baseFee, uint16 holderFee, address recipient) =
            abi.decode(params, (address, uint256, uint256, uint256, uint16, uint16, address));
        require(gate.code.length > 0 && recipient != address(0), "Trade: gate is not a contract");
        require(baseFee <= MAX_FEE_BPS && holderFee <= baseFee, "Trade: bad fees");
        require(windowSeconds <= 30 days, "Trade: window too long");
        initialized = true;
        boundToken = token;
        fourCore = fourCore_;
        _initParams = params;
        _moduleVersion = moduleVersion_;
        config = Config(IHoldfastGateView(gate), epoch, bytes32(perkId), uint64(block.timestamp + windowSeconds), baseFee, holderFee, recipient);
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        return (bytes8(keccak256(bytes(TAG))), TAG, _moduleVersion);
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }

    function evaluate(OpenFourTypes.TradeContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.TradeResult memory result)
    {
        if (!initialized) return _deny(abi.encodeWithSelector(NotInitialized.selector));
        if (ctx.token != boundToken) return _deny(abi.encodeWithSelector(WrongToken.selector, boundToken, ctx.token));

        Config memory c = config;
        bool holder;
        // Only a buyer inside the holders-only window needs the gate; a gate failure then denies.
        bool needGate = ctx.isBuy && (ctx.timestamp < c.holderOnlyUntil || c.holderFeeBps < c.baseFeeBps);
        if (needGate) {
            try c.gate.scopeOf(c.epoch, c.perk) returns (uint256 scope) {
                try c.gate.admitted(scope, ctx.trader) returns (bool ok) { holder = ok; }
                catch { return _deny(abi.encodeWithSelector(GateUnavailable.selector)); }
            } catch {
                return _deny(abi.encodeWithSelector(GateUnavailable.selector));
            }
        }
        if (ctx.isBuy && ctx.timestamp < c.holderOnlyUntil && !holder) {
            return _deny(abi.encodeWithSelector(HoldersOnlyWindow.selector, c.holderOnlyUntil));
        }

        result.allowed = true;
        result.maxAmount = type(uint256).max;
        uint16 bps = holder ? c.holderFeeBps : c.baseFeeBps;
        if (bps > 0) {
            result.fees = new OpenFourTypes.FeeTier[](1);
            result.fees[0] = OpenFourTypes.FeeTier(c.feeRecipient, bps);
        }
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory s) {
        s.kind = "trade";
        s.version = 1;
        s.params = new ParamDescriptor[](7);
        s.params[0] = ParamDescriptor("gate", "address", 0, false, "Holdfast gate", "", "HoldfastGate that admits holders", "", "");
        s.params[1] = ParamDescriptor("epoch", "uint256", 0, false, "Epoch", "1", "Published snapshot epoch", "1", "");
        s.params[2] = ParamDescriptor("perk", "uint256", 0, false, "Perk id", "", "keccak256 of the perk name, as a number", "", "");
        s.params[3] = ParamDescriptor("holderWindowSeconds", "uint256", 0, false, "Holders-only seconds", "3600", "Duration from create; 0 disables the window", "0", "2592000");
        s.params[4] = ParamDescriptor("baseFeeBps", "uint16", 0, false, "Base fee (bps)", "100", "Fee for every other trader", "0", "1000");
        s.params[5] = ParamDescriptor("holderFeeBps", "uint16", 0, false, "Holder fee (bps)", "50", "Fee for admitted wallets, at most the base fee", "0", "1000");
        s.params[6] = ParamDescriptor("feeRecipient", "address", 0, false, "Fee recipient", "", "Receives the fee", "", "");
    }

    function _deny(bytes memory data) private pure returns (OpenFourTypes.TradeResult memory r) {
        r.allowed = false;
        r.revertData = data;
    }
}
