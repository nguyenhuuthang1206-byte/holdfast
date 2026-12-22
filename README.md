# Holdfast

**Prove you held a meme token without saying which wallet held it.**

Track: Four.meme, *Private Moves, Public Memes* (BNB Privacy Hackathon).

[Live demo](https://nguyenhuuthang1206-byte.github.io/holdfast/) (runs entirely in your browser) · [3-minute video](https://youtu.be/iZUho2h84L0)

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
| Chain | Tests and the browser demo run in an in-process EVM (ethereumjs). **The same contracts also ran on BSC testnet** (chain 97, see below). No mainnet deployment |
| Token, holders, balances | **Synthetic** test data (a demo token and ten throwaway wallets, on testnet too) |
| Relayer | On testnet the claim was sent by the deployer account, a stand-in for a relayer service |
| Snapshot seed | In the local EVM, simulated. On testnet, the hash of the first block mined after the window closed (computed off-chain, then published with the epoch, not derived by the contract) |
| OpenFour trade module | Written against the published OpenFour interfaces and tested in the local EVM. **Deployed and initialised on BSC testnet**, and **run through a real OpenFour Core on a local fork of BSC testnet** (three cases, see [docs/OPENFOUR_CORE_CHECK.md](docs/OPENFOUR_CORE_CHECK.md)). Not registered in OpenFour's official registry |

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

Tested in the local EVM (10 tests in `test/openfour.test.mjs`), deployed on BSC testnet (below), and run through Core on a developer-owned fork of the OpenFour testnet proxy set: an admitted wallet buys inside the holders-only window at 0.40 %, any other wallet is refused by Core, and after the window everyone buys at 1.00 % while the admitted wallet keeps 0.40 %. `node scripts/openfour_core_fork.mjs`, results in [deployments/openfour-core-fork.json](deployments/openfour-core-fork.json). Not registered in the official registry; that step belongs to OpenFour after review.

## Live on BSC testnet

Ran end to end on BSC testnet (chain 97) with real transactions. Addresses and every transaction hash are in [deployments/bsc-testnet.json](deployments/bsc-testnet.json); reproduce with `node scripts/testnet.mjs <env file with DEPLOYER_PRIVATE_KEY>` (needs a funded testnet key, about 0.05 tBNB).

| Contract | Address |
|---|---|
| HoldfastGate | [0x8C3E5C224a373aCC220eebeCCA06434d8C8531Ab](https://testnet.bscscan.com/address/0x8C3E5C224a373aCC220eebeCCA06434d8C8531Ab) |
| Groth16Verifier | [0x58C2639f392A13B89a5896c403ACfb77ECe79520](https://testnet.bscscan.com/address/0x58C2639f392A13B89a5896c403ACfb77ECe79520) |
| DemoMeme (test token) | [0xC829888A1A752fd6Ae86f7740208844e784A936D](https://testnet.bscscan.com/address/0xC829888A1A752fd6Ae86f7740208844e784A936D) |
| HoldfastTradeModule | [0x2db9D407e58dECc20eE4f3a8368A17Fb00889913](https://testnet.bscscan.com/address/0x2db9D407e58dECc20eE4f3a8368A17Fb00889913) |

What happened: ten wallets registered, the window ran for 600 blocks, a 9,000,000-token transfer landed right after it closed, and the snapshot was rebuilt from the on-chain events (8 qualifying leaves; 5 at tier 2 or above). One tier-2 holder claimed to a fresh wallet that was never funded; the claim was relayed by the deployer. Results checked on chain: the fresh wallet is admitted, the holding wallet is not, replaying the same proof reverts with `NullifierSpent`, and the late buyer cannot produce a proof (`NOT_ELIGIBLE`). The trade module then returned: stranger buy denied (`HoldersOnlyWindow`), admitted wallet allowed at 0.40 %, sell allowed at 1.00 %.

Not done: the contract source is not verified on the block explorer, the module is not registered in OpenFour's official registry (it ran in Core only on a local fork), and the review delay is 120 seconds here instead of the 3,600 seconds used in the local demo. The test token and holders are synthetic.

## Privacy model and threats

Full table in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Known limitations

- Not audited. The proving key comes from a one-machine development ceremony, so its creator could forge proofs. A real deployment needs a multi-party ceremony.
- The publisher is trusted for liveness and can revoke an epoch. A wrong root is detectable by anyone, but nothing on-chain slashes it.
- The snapshot seed and thresholds are published off-chain; only their hash is stored.
- Splitting a bag over several wallets gives several claims at lower tiers. That costs capital held for the whole window, like any holder gate.
- A holder can sell their secret to someone else. The proof shows that a qualifying registration exists, not who is typing.

## Next milestone

Submit the module for OpenFour review so it can be registered on the official registry. Derive the seed on-chain from a future block hash, run a relayer service, verify the sources on the explorer, and report real tier sizes for one live Four.meme token before anyone registers.

## Built for this hackathon

Circuit, contracts, snapshot engine, prover, tests and demo are new work. Libraries: [circom](https://github.com/iden3/circom) and [circomlib](https://github.com/iden3/circomlib), [snarkjs](https://github.com/iden3/snarkjs) (also generates `Verifier.sol`), [ethereumjs](https://github.com/ethereumjs/ethereumjs-monorepo), [ethers](https://github.com/ethers-io/ethers.js), [solc](https://github.com/ethereum/solc-js). Licensed GPL-3.0, matching snarkjs and circomlib.
