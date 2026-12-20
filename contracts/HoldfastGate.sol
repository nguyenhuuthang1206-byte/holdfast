// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.8.28;

interface IConvictionVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[5] calldata publicSignals
    ) external view returns (bool);
}

/// @title HoldfastGate
/// @notice Holder perks for a token, claimed from a wallet that is not linked
///         to the wallet that did the holding.
contract HoldfastGate {
    uint256 internal constant FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint8 public constant TIERS = 3;

    struct Epoch {
        uint256 root;
        bytes32 dataHash; // hash of snapshot blocks and thresholds, for auditors
        uint64 activeAfter;
        bool revoked;
        uint32[3] setSize; // leaves with tier >= 1, 2, 3
    }

    IConvictionVerifier public immutable verifier;
    address public immutable publisher;
    uint64 public immutable reviewDelay;
    uint32 public immutable minAnonymitySet;

    uint256 public epochCount;
    mapping(uint256 => Epoch) internal epochs;
    mapping(address => uint256) public commitmentOf;
    mapping(uint256 => bool) public commitmentTaken;
    mapping(uint256 => bool) public nullifierUsed;
    mapping(uint256 => mapping(address => bool)) public admitted; // scope => recipient

    event Registered(address indexed holder, uint256 commitment);
    event EpochPublished(uint256 indexed epoch, uint256 root, bytes32 dataHash, uint32[3] setSize, uint64 activeAfter);
    event EpochRevoked(uint256 indexed epoch);
    event Admitted(uint256 indexed epoch, bytes32 indexed perk, address indexed recipient, uint8 minTier);

    error NotPublisher();
    error BadCommitment();
    error AlreadyRegistered();
    error EpochNotActive();
    error BadTier();
    error AnonymitySetTooSmall(uint32 have, uint32 need);
    error NullifierSpent();
    error BadProof();

    constructor(IConvictionVerifier verifier_, uint64 reviewDelay_, uint32 minAnonymitySet_) {
        verifier = verifier_;
        publisher = msg.sender;
        reviewDelay = reviewDelay_;
        minAnonymitySet = minAnonymitySet_;
    }

    /// @notice Public on purpose: a proof later hides which registration it uses.
    function register(uint256 commitment) external {
        if (commitment == 0 || commitment >= FIELD) revert BadCommitment();
        if (commitmentOf[msg.sender] != 0 || commitmentTaken[commitment]) revert AlreadyRegistered();
        commitmentOf[msg.sender] = commitment;
        commitmentTaken[commitment] = true;
        emit Registered(msg.sender, commitment);
    }

    function publishEpoch(uint256 root, bytes32 dataHash, uint32[3] calldata setSize)
        external
        returns (uint256 epoch)
    {
        if (msg.sender != publisher) revert NotPublisher();
        epoch = ++epochCount;
        uint64 activeAfter = uint64(block.timestamp) + reviewDelay;
        epochs[epoch] = Epoch(root, dataHash, activeAfter, false, setSize);
        emit EpochPublished(epoch, root, dataHash, setSize, activeAfter);
    }

    function revokeEpoch(uint256 epoch) external {
        if (msg.sender != publisher) revert NotPublisher();
        epochs[epoch].revoked = true;
        emit EpochRevoked(epoch);
    }

    function epochInfo(uint256 epoch) external view returns (Epoch memory) {
        return epochs[epoch];
    }

    function scopeOf(uint256 epoch, bytes32 perk) public view returns (uint256) {
        return uint256(keccak256(abi.encode(block.chainid, address(this), epoch, perk))) % FIELD;
    }

    /// @notice Anyone may submit (relayer friendly): the recipient is bound inside the proof.
    function claim(
        uint256 epoch,
        uint8 minTier,
        bytes32 perk,
        address recipient,
        uint256 nullifierHash,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c
    ) external {
        Epoch storage e = epochs[epoch];
        if (e.root == 0 || e.revoked || block.timestamp < e.activeAfter) revert EpochNotActive();
        if (minTier == 0 || minTier > TIERS) revert BadTier();
        uint32 size = e.setSize[minTier - 1];
        if (size < minAnonymitySet) revert AnonymitySetTooSmall(size, minAnonymitySet);
        if (nullifierUsed[nullifierHash]) revert NullifierSpent();
        uint256 scope = scopeOf(epoch, perk);
        uint256[5] memory pub = [nullifierHash, e.root, uint256(minTier), scope, uint256(uint160(recipient))];
        if (!verifier.verifyProof(a, b, c, pub)) revert BadProof();
        nullifierUsed[nullifierHash] = true;
        admitted[scope][recipient] = true;
        emit Admitted(epoch, perk, recipient, minTier);
    }
}
