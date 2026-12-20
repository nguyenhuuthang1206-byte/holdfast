import { hasher } from "./engine.mjs";

export async function newIdentity(randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const field = () => BigInt("0x" + [...randomBytes(31)].map((b) => b.toString(16).padStart(2, "0")).join(""));
  const idNullifier = field(), idTrapdoor = field();
  const H = await hasher();
  return { idNullifier, idTrapdoor, commitment: H(idNullifier, idTrapdoor) };
}

/**
 * Refuses to build a proof unless the published epoch matches what the holder
 * rebuilt from public data, and the crowd they would hide in is large enough.
 */
export async function prove({ snarkjs, wasm, zkey, identity, snapshot, onchain, minTier, minSet, scope, recipient }) {
  if (snapshot.root !== onchain.root) throw new Error("AUDIT_FAILED: published root differs from the rebuilt root");
  if (snapshot.dataHash !== onchain.dataHash) throw new Error("AUDIT_FAILED: snapshot parameters differ");
  snapshot.setSize.forEach((n, i) => {
    if (n !== Number(onchain.setSize[i])) throw new Error("AUDIT_FAILED: published set sizes are wrong");
  });
  if (snapshot.setSize[minTier - 1] < minSet)
    throw new Error(`CROWD_TOO_SMALL: only ${snapshot.setSize[minTier - 1]} holders qualify, need ${minSet}`);
  const path = snapshot.pathFor(identity.commitment);
  if (!path) throw new Error("NOT_ELIGIBLE: this wallet did not hold enough through the snapshots");
  if (path.tier < minTier) throw new Error(`NOT_ELIGIBLE: tier ${path.tier} is below ${minTier}`);

  const input = {
    idNullifier: identity.idNullifier, idTrapdoor: identity.idTrapdoor, tier: path.tier,
    pathElements: path.pathElements, pathIndices: path.pathIndices,
    root: snapshot.root, minTier, scope, signalHash: BigInt(recipient),
  };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
  const calldata = JSON.parse("[" + (await snarkjs.groth16.exportSolidityCallData(proof, publicSignals)) + "]");
  const [a, b, c] = calldata;
  return { a, b, c, nullifierHash: BigInt(publicSignals[0]), proof, publicSignals };
}
