// Deterministic snapshot engine. Everything it reads is public, so any holder
// can rebuild the tree and compare the root before proving.
import { buildPoseidon } from "circomlibjs";
import { keccak256, solidityPackedKeccak256, AbiCoder } from "ethers";

export const DEPTH = 16;
const ZERO = "0x0000000000000000000000000000000000000000";

let poseidonPromise;
export async function hasher() {
  poseidonPromise ??= buildPoseidon("bn128");
  const p = await poseidonPromise;
  return (a, b) => p.F.toObject(p([a, b]));
}

/** Pick `count` blocks in [start, end] from a seed nobody knew while the window ran. */
export function snapshotBlocks(seed, start, end, count) {
  const span = BigInt(end - start + 1);
  if (BigInt(count) > span) throw new Error("window shorter than snapshot count");
  const out = new Set();
  for (let i = 0; out.size < count; i++) {
    const h = BigInt(solidityPackedKeccak256(["bytes32", "uint256"], [seed, i]));
    out.add(start + Number(h % span));
  }
  return [...out].sort((a, b) => a - b);
}

/** Lowest balance each account had across the snapshot blocks. */
export function minimumBalances(transfers, blocks, accounts) {
  const sorted = [...transfers].sort((a, b) => a.block - b.block || a.index - b.index);
  const bal = new Map();
  const min = new Map();
  let i = 0;
  for (const block of blocks) {
    for (; i < sorted.length && sorted[i].block <= block; i++) {
      const t = sorted[i];
      const from = t.from.toLowerCase(), to = t.to.toLowerCase();
      if (from !== ZERO) bal.set(from, (bal.get(from) ?? 0n) - t.value);
      bal.set(to, (bal.get(to) ?? 0n) + t.value);
    }
    for (const a of accounts) {
      const k = a.toLowerCase(), v = bal.get(k) ?? 0n;
      if (!min.has(k) || v < min.get(k)) min.set(k, v);
    }
  }
  return min;
}

export function tierOf(balance, thresholds) {
  let t = 0;
  while (t < thresholds.length && balance >= thresholds[t]) t++;
  return t;
}

export function dataHash(blocks, thresholds) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(["uint256[]", "uint256[]"], [blocks, thresholds]));
}

/** registrations: [{holder, commitment}], transfers: [{block,index,from,to,value}] */
export async function buildSnapshot({ registrations, transfers, seed, start, end, count, thresholds }) {
  const H = await hasher();
  const blocks = snapshotBlocks(seed, start, end, count);
  const min = minimumBalances(transfers, blocks, registrations.map((r) => r.holder));
  const leaves = registrations
    .map((r) => ({ commitment: r.commitment, tier: tierOf(min.get(r.holder.toLowerCase()) ?? 0n, thresholds) }))
    .filter((l) => l.tier > 0)
    .sort((a, b) => (a.commitment < b.commitment ? -1 : 1))
    .map((l) => ({ ...l, hash: H(l.commitment, BigInt(l.tier)) }));
  if (leaves.length > 2 ** DEPTH) throw new Error("tree full");

  const layers = [leaves.map((l) => l.hash)];
  const zeros = [0n];
  for (let d = 0; d < DEPTH; d++) {
    const cur = layers[d], next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(H(cur[i], cur[i + 1] ?? zeros[d]));
    layers.push(next);
    zeros.push(H(zeros[d], zeros[d]));
  }
  const root = layers[DEPTH][0] ?? zeros[DEPTH];
  const setSize = [1, 2, 3].map((t) => leaves.filter((l) => l.tier >= t).length);

  function pathFor(commitment) {
    let i = leaves.findIndex((l) => l.commitment === commitment);
    if (i < 0) return null;
    const tier = leaves[i].tier, pathElements = [], pathIndices = [];
    for (let d = 0; d < DEPTH; d++) {
      pathElements.push(layers[d][i ^ 1] ?? zeros[d]);
      pathIndices.push(i & 1);
      i >>= 1;
    }
    return { tier, pathElements, pathIndices };
  }
  return { blocks, root, setSize, dataHash: dataHash(blocks, thresholds), pathFor, leafCount: leaves.length };
}
