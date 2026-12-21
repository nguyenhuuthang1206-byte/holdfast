// Runs the whole Holdfast flow on BSC testnet (chainId 97) with real transactions.
// Usage: node scripts/testnet.mjs <path-to-.env-with-DEPLOYER_PRIVATE_KEY>
// The key is read from the file and never printed. Demo holder keys are throwaway, testnet only.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { JsonRpcProvider, Wallet, ContractFactory, Contract, AbiCoder, id, parseEther } from "ethers";
import * as snarkjs from "snarkjs";
import { buildSnapshot } from "../src/engine.mjs";
import { newIdentity, prove } from "../src/prover.mjs";
import { THRESHOLDS, MIN_SET, PEOPLE, E } from "../src/scenario.mjs";

const RPCS = ["https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://data-seed-prebsc-2-s1.bnbchain.org:8545"];
const envPath = process.argv[2];
const key = /DEPLOYER_PRIVATE_KEY=(0x[0-9a-fA-F]{64})/.exec(readFileSync(envPath, "utf8"))[1];
const stateFile = envPath.replace(/\.env$/, "holdfast_testnet_state.json"); // stays next to the key, git-ignored
const REVIEW = 120, WINDOW_BLOCKS = 600, PERK = id("holders-window");
const OPENFOUR_TESTNET_CORE = "0xd6DAC7815A3B007822E0829bcDB3f193041285Db"; // from openfour-docs source/bsctestnet.json

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let provider;
async function connect() {
  for (const u of RPCS) {
    try { const p = new JsonRpcProvider(u, 97, { staticNetwork: true }); await p.getBlockNumber(); return p; } catch {}
  }
  throw new Error("no BSC testnet RPC reachable");
}
const art = JSON.parse(readFileSync("docs/assets/artifacts.json"));
const wasm = "docs/assets/conviction.wasm", zkey = "docs/assets/conviction.zkey";
const retry = async (fn, n = 5) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= n) throw e; await sleep(1500 * (i + 1)); } } };
const sent = []; // {label, hash, block}
async function tx(label, p) { const t = await retry(() => p()); const r = await t.wait(); sent.push({ label, hash: t.hash, block: r.blockNumber }); console.log(label, r.blockNumber, t.hash); return r; }
async function logs(c, filter, from) {
  const to = await provider.getBlockNumber(), out = [];
  for (let a = from; a <= to; a += 400) out.push(...(await retry(() => c.queryFilter(filter, a, Math.min(a + 399, to)), 8)));
  return out;
}
async function waitBlock(n) { while ((await provider.getBlockNumber()) < n) await sleep(2000); }

provider = await connect();
const deployer = new Wallet(key, provider);
console.log("deployer", deployer.address, "balance", (await provider.getBalance(deployer.address)).toString());
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile)) : {};
const save = () => writeFileSync(stateFile, JSON.stringify(state, (k, v) => typeof v === "bigint" ? v.toString() + "n" : v));

async function deploy(name, a, args = []) {
  const f = new ContractFactory(a.abi, a.bytecode, deployer);
  const c = await retry(() => f.deploy(...args));
  const r = await c.deploymentTransaction().wait();
  sent.push({ label: "deploy " + name, hash: c.deploymentTransaction().hash, block: r.blockNumber });
  console.log("deploy", name, await c.getAddress(), r.blockNumber);
  return c;
}

const fromBlock = (await provider.getBlockNumber()) - 2;
const token = await deploy("DemoMeme", art.DemoMeme);
const verifier = await deploy("Groth16Verifier", art.Groth16Verifier);
const gate = await deploy("HoldfastGate", art.HoldfastGate, [await verifier.getAddress(), REVIEW, MIN_SET]);

// ten throwaway demo holders (testnet only)
const holders = PEOPLE.map(([name, amount]) => ({ name, amount, wallet: Wallet.createRandom(provider) }));
for (const h of holders) await tx("fund " + h.name, () => deployer.sendTransaction({ to: h.wallet.address, value: parseEther("0.004") }));
for (const h of holders) {
  h.identity = await newIdentity();
  await tx("register " + h.name, () => gate.connect(h.wallet).register(h.identity.commitment));
}
for (const h of holders) if (h.amount) await tx("transfer " + h.name, () => token.transfer(h.wallet.address, h.amount * E));
state.holders = holders.map((h) => ({ name: h.name, address: h.wallet.address, pk: h.wallet.privateKey, nullifier: h.identity.idNullifier, trapdoor: h.identity.idTrapdoor }));
save();

const start = (await provider.getBlockNumber()) + 1;
console.log("window starts at block", start, "waiting", WINDOW_BLOCKS, "blocks");
await waitBlock(start + WINDOW_BLOCKS);
const flash = holders.find((h) => h.name === "flash");
const fr = await tx("transfer flash (after window)", () => token.transfer(flash.wallet.address, 9_000_000n * E));
const end = fr.blockNumber - 1;
await waitBlock(fr.blockNumber + 1);
const seed = (await provider.getBlock(fr.blockNumber + 1)).hash; // block mined after the window closed
console.log("window", start, end, "seed block", fr.blockNumber + 1);

const regs = (await logs(gate, gate.filters.Registered(), fromBlock)).map((e) => ({ holder: e.args[0], commitment: e.args[1] }));
const trs = (await logs(token, token.filters.Transfer(), fromBlock)).map((e) => ({ block: e.blockNumber, index: e.index, from: e.args[0], to: e.args[1], value: e.args[2] }));
const snapshot = await buildSnapshot({ registrations: regs, transfers: trs, seed, start, end, count: 8, thresholds: THRESHOLDS });
console.log("leaves", snapshot.leafCount, "setSize", snapshot.setSize);
const pub = await tx("publishEpoch", () => gate.publishEpoch(snapshot.root, snapshot.dataHash, snapshot.setSize));
const epoch = 1n;
await sleep((REVIEW + 15) * 1000);

const mai = holders.find((h) => h.name === "mai");
const fresh = Wallet.createRandom(); // never funded: the claim is relayed by the deployer
const scope = await gate.scopeOf(epoch, PERK);
const onchain = await gate.epochInfo(epoch);
const p = await prove({ snarkjs, wasm, zkey, identity: mai.identity, snapshot, onchain: { root: onchain.root, dataHash: onchain.dataHash, setSize: onchain.setSize }, minTier: 2, minSet: MIN_SET, scope, recipient: fresh.address });
const cl = await tx("claim (relayed)", () => gate.claim(epoch, 2, PERK, fresh.address, p.nullifierHash, p.a, p.b, p.c));
const checks = { admittedFresh: await gate.admitted(scope, fresh.address), admittedHoldingWallet: await gate.admitted(scope, mai.wallet.address) };
let replay = "accepted"; try { await gate.claim.staticCall(epoch, 2, PERK, fresh.address, p.nullifierHash, p.a, p.b, p.c); } catch (e) { replay = e.revert?.name ?? "reverted"; }
let flashProof = "proved"; try { await prove({ snarkjs, wasm, zkey, identity: flash.identity, snapshot, onchain: { root: onchain.root, dataHash: onchain.dataHash, setSize: onchain.setSize }, minTier: 2, minSet: MIN_SET, scope, recipient: flash.wallet.address }); } catch (e) { flashProof = e.message.split(":")[0]; }
console.log(checks, "replay:", replay, "flash:", flashProof);

// OpenFour trade module bound to the OpenFour testnet Core address (not registered in the Core)
const module_ = await deploy("HoldfastTradeModule", art.HoldfastTradeModule);
const params = AbiCoder.defaultAbiCoder().encode(["address", "uint256", "uint256", "uint256", "uint16", "uint16", "address"],
  [await gate.getAddress(), epoch, BigInt(PERK), 3600, 100, 40, deployer.address]);
await tx("module init", () => module_.init(token.target, OPENFOUR_TESTNET_CORE, params, "1.0.0"));
const ctx = (trader, isBuy = true) => ({ token: token.target, trader, amount: 1n, isBuy, timestamp: Math.floor(Date.now() / 1000), blockNumber: 0n, remainingForSale: 0n, totalRaised: 0n, curveQuote: 0n, proof: "0x" });
const ev = async (t, b) => { const r = await module_.evaluate(ctx(t, b)); return { allowed: r.allowed, fees: r.fees.map((f) => Number(f.bps)), err: r.revertData === "0x" ? null : module_.interface.parseError(r.revertData)?.name }; };
const evals = { stranger: await ev(flash.wallet.address), holder: await ev(fresh.address), holdingWallet: await ev(mai.wallet.address), sell: await ev(flash.wallet.address, false) };
console.log(JSON.stringify(evals));

const out = {
  network: "BSC Testnet", chainId: 97, deployedBy: deployer.address, window: { start, end, seedBlock: fr.blockNumber + 1 },
  contracts: { DemoMeme: await token.getAddress(), Groth16Verifier: await verifier.getAddress(), HoldfastGate: await gate.getAddress(), HoldfastTradeModule: await module_.getAddress() },
  openFourCoreUsedAsBinding: OPENFOUR_TESTNET_CORE, snapshot: { leaves: snapshot.leafCount, setSize: snapshot.setSize, root: snapshot.root.toString() },
  claim: { recipient: fresh.address, admitted: checks.admittedFresh, holdingWalletAdmitted: checks.admittedHoldingWallet, replay, nonHolderProof: flashProof },
  moduleEvaluate: evals, transactions: sent,
};
writeFileSync("deployments/bsc-testnet.json", JSON.stringify(out, null, 2));
console.log("done; leftover", (await provider.getBalance(deployer.address)).toString());
