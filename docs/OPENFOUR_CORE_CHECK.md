# Holdfast trade module inside OpenFour Core (local fork)

Result file: [deployments/openfour-core-fork.json](../deployments/openfour-core-fork.json), script: `scripts/openfour_core_fork.mjs`.

## What was run

1. Official toolkit: `four-meme-community/openfour-docs` at commit `079a45e` (`developer/fork-deploy`, `npm run fork`) against a local Hardhat node that forks BSC testnet (chainId 97, Cancun). It creates a developer-owned Registry, FeeRouter, Core, CreateDeployer and Tools proxy set. Nothing is written to the official Registry.
2. `node scripts/openfour_core_fork.mjs <fork-deployment.json>` registers `HoldfastTradeModule` and a preset ("Bonding V1" with the Holdfast trade slot) on that fork Registry, creates a token through `Core.createToken`, then trades through `Core.buy` / `Core.sell`.
3. The gate is the `HoldfastGate` already live on BSC testnet (read through the fork). The wallet admitted by the real testnet claim is impersonated on the fork; nobody's key is used.

## Result

| Case | Trader | Core result | Fee to the module's recipient |
|---|---|---|---|
| 1. inside the holders-only window | wallet admitted by the gate | buy succeeds | 0.39 % of the curve quote (module returns 40 bps; integer rounding) |
| 2. inside the window | any other wallet | `Core.buy` reverts with `CoreErrTradeRejected()`; the module itself answers `HoldersOnlyWindow` for the same inputs | none |
| 3. after the window (time moved +3,660 s) | any other wallet | buy succeeds | 0.99 % (base fee 100 bps) |
| 3b. after the window | admitted wallet | buy succeeds | 0.39 % (keeps the discount) |

A sell by the admitted wallet inside the window also succeeds: selling is never gated.

## Limits of this check

- Local fork, not BSC testnet: the OpenFour Registry on testnet is not writable by third parties, so the module is registered only on a developer-owned fork. OpenFour officials register modules on the real Registry after review.
- The admitted wallet is impersonated with `hardhat_impersonateAccount`; the gate state is real, the signature is not.
- `Tools.estimateBuy` does not apply the trade module, so an estimate for a refused wallet still succeeds; the refusal shows only in `Core.buy`.
- Core wraps a module rejection in `CoreErrTradeRejected()` instead of bubbling the module's `revertData`.
- Test token, synthetic holders, no mainnet, no real funds.

## Reproduce

```
git clone https://github.com/four-meme-community/openfour-docs && cd openfour-docs/developer && npm install --workspaces
# local node (one terminal): hardhat node with forking https://bsc-testnet.publicnode.com, chainId 97, hardfork cancun
cd fork-deploy && DEPLOYER_PRIVATE_KEY=<local key> RPC_URL=http://127.0.0.1:8545 npm run fork   # fund the key first with hardhat_setBalance
cd <holdfast> && DEPLOYER_PRIVATE_KEY=<same key> node scripts/openfour_core_fork.mjs <path>/out/fork-deployment.json
```

Two small local patches were needed in the toolkit: `new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 })` in `fork-from-chain.js` (instant mining made ethers reuse a stale nonce) and a Hardhat `chains: {97: {hardforkHistory: {shanghai: 0, cancun: 1}}}` entry.
