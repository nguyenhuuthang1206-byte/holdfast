# Holdfast

**Prove you held a meme token without saying which wallet held it.**

Track: Four.meme, *Private Moves, Public Memes* (BNB Privacy Hackathon).

[Live demo](https://nguyenhuuthang1206-byte.github.io/holdfast/) (runs entirely in your browser) · [2-minute video](https://youtu.be/NcQ0YN_LyJk)

## The problem

Holder lounges, allowlists and loyalty perks ask you to connect the wallet that holds the tokens. That one signature tells the project, and anyone reading the chain, how large your position is, what else you own and which perks belong to that wallet. Large holders then either skip the perk or become a target for copy traders and phishing.

## What Holdfast does

1. A holding wallet registers a commitment to a secret, once, in public.
2. After a holding window, snapshot blocks are picked from a seed. Your **tier is your lowest balance** across those blocks, so buying just before the deadline earns nothing.
3. Anyone can rebuild the Merkle tree of `(commitment, tier)` from public events. The publisher posts its root and the number of holders in each tier.
4. A **fresh wallet** claims the perk with a Groth16 proof: *I know the secret of one leaf in this tree with tier ≥ N.* The leaf stays hidden.

Before proving, the holder's client rebuilds the tree itself and refuses if the published root or set sizes differ. The contract refuses any claim where fewer than five holders qualify, because a crowd of one hides nobody.

## Run it

Node 20 or newer.

```
npm install
npm test          # 25 tests against the compiled contracts and real proofs
npm run serve     # http://127.0.0.1:8765
npm run build     # recompile circuit, new development setup, contracts and site
```

## What is real and what is simulated

| Part | Status |
|---|---|
| Circom circuit, Groth16 proofs, Solidity verifier and gate | Real, executed |
| Chain | **Simulated**: in-process EVM (ethereumjs). No BSC testnet or mainnet deployment |
| Token, holders, balances | **Synthetic** test data |
| Relayer | **Simulated** by a second account |
| Snapshot seed | **Simulated**; on a live chain it should be the hash of a block mined after the window |
| OpenFour trade module | Written against the published OpenFour interfaces and tested in the local EVM. **Not deployed**, not run inside OpenFour Core |

Measured in the local EVM: a claim costs about 273,000 execution gas. The circuit has 9,903 constraints and supports 65,536 holders.

## Architecture

```
holding wallet ──register(commitment)──▶ HoldfastGate ◀──publishEpoch(root, sizes)── publisher
       │                                       ▲
 Transfer events ──▶ snapshot engine ──▶ tree  │ claim(proof, recipient)
                         (anyone can rebuild)  │
              browser prover ──▶ relayer ──────┘   recipient = fresh wallet
```

- `circuits/conviction.circom` membership, tier threshold, per-perk nullifier, recipient binding
- `contracts/HoldfastGate.sol` registry, epochs with a review delay, claims
- `src/engine.mjs` deterministic snapshot and tree
- `src/prover.mjs` audit, then prove

## Fit with Four.meme and OpenFour

The engine only needs `Transfer` events, so a token launched on Four.meme needs no change.

`contracts/HoldfastTradeModule.sol` is an OpenFour **trade module** (`IOpenFourTradeModule`, `ITagDescriptor`, `IOpenFourModuleSchema`, interfaces copied from [openfour-docs](https://github.com/four-meme-community/openfour-docs), MIT). Params: gate, epoch, perk, holders-only seconds, base fee, holder fee, fee recipient.

- For the first N seconds after creation only wallets admitted by the gate may **buy**; they pay the holder fee. Selling is never gated.
- After the window everyone trades at the base fee; admitted wallets keep the discount.
- `evaluate` is `view` and never reverts. An unknown token, an uninitialised module or a failing gate returns `allowed = false` with encoded revert data. A gate address without code is refused at `init`.
- The wallet that did the holding is never the admitted wallet, so the trade does not link back to it.

Tested in the local EVM (10 tests in `test/openfour.test.mjs`). Not tested against OpenFour Core, not registered in the OpenFour registry, no BSC testnet deployment yet.

## Privacy model and threats

Full table in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Known limitations

- Not audited. The proving key comes from a one-machine development ceremony, so its creator could forge proofs. A real deployment needs a multi-party ceremony.
- The publisher is trusted for liveness and can revoke an epoch. A wrong root is detectable by anyone, but nothing on-chain slashes it.
- The snapshot seed and thresholds are published off-chain; only their hash is stored.
- Splitting a bag over several wallets gives several claims at lower tiers. That costs capital held for the whole window, like any holder gate.
- A holder can sell their secret to someone else. The proof shows that a qualifying registration exists, not who is typing.

## Next milestone

Deploy the gate, verifier and trade module to BSC testnet and exercise the module through OpenFour Core. Derive the seed on-chain from a future block hash, run a relayer, and report real tier sizes for one live Four.meme token before anyone registers.

## Built for this hackathon

Circuit, contracts, snapshot engine, prover, tests and demo are new work. Libraries: [circom](https://github.com/iden3/circom) and [circomlib](https://github.com/iden3/circomlib), [snarkjs](https://github.com/iden3/snarkjs) (also generates `Verifier.sol`), [ethereumjs](https://github.com/ethereumjs/ethereumjs-monorepo), [ethers](https://github.com/ethers-io/ethers.js), [solc](https://github.com/ethereum/solc-js). Licensed GPL-3.0, matching snarkjs and circomlib.
