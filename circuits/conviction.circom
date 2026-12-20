pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/mux1.circom";

// Proves: "my registered identity sits in the published snapshot tree with a
// conviction tier of at least minTier" without saying which leaf it is.
template Conviction(depth) {
    signal input idNullifier;
    signal input idTrapdoor;
    signal input tier;
    signal input pathElements[depth];
    signal input pathIndices[depth];

    signal input root;
    signal input minTier;
    signal input scope;   // chain, gate, epoch and perk
    signal input signalHash; // recipient wallet, so a relayer cannot redirect

    signal output nullifierHash;

    component id = Poseidon(2);
    id.inputs[0] <== idNullifier;
    id.inputs[1] <== idTrapdoor;

    component leaf = Poseidon(2);
    leaf.inputs[0] <== id.out;
    leaf.inputs[1] <== tier;

    component hashers[depth];
    component mux[depth];
    signal node[depth + 1];
    node[0] <== leaf.out;

    for (var i = 0; i < depth; i++) {
        pathIndices[i] * (1 - pathIndices[i]) === 0;
        mux[i] = MultiMux1(2);
        mux[i].c[0][0] <== node[i];
        mux[i].c[0][1] <== pathElements[i];
        mux[i].c[1][0] <== pathElements[i];
        mux[i].c[1][1] <== node[i];
        mux[i].s <== pathIndices[i];
        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== mux[i].out[0];
        hashers[i].inputs[1] <== mux[i].out[1];
        node[i + 1] <== hashers[i].out;
    }
    root === node[depth];

    component tierBits = Num2Bits(8);
    tierBits.in <== tier;
    component minBits = Num2Bits(8);
    minBits.in <== minTier;
    component enough = GreaterEqThan(8);
    enough.in[0] <== tier;
    enough.in[1] <== minTier;
    enough.out === 1;

    component n = Poseidon(2);
    n.inputs[0] <== scope;
    n.inputs[1] <== idNullifier;
    nullifierHash <== n.out;

    signal signalSquared;
    signalSquared <== signalHash * signalHash;
}

component main {public [root, minTier, scope, signalHash]} = Conviction(16);
