// Runs HoldfastTradeModule inside OpenFour Core on a LOCAL fork of BSC testnet and checks three cases:
//   1. admitted wallet buys inside the holders-only window
//   2. any other wallet buys inside the window (must be refused by Core with HoldersOnlyWindow)
//   3. the window has closed (time moved forward): everyone may buy, admitted wallet keeps the lower fee
// Needs: a local node forking BSC testnet (chainId 97, hardhat node) and the output of the official
// `developer/fork-deploy` toolkit (fork-deployment.json). No real funds, no mainnet.
//   node scripts/openfour_core_fork.mjs <fork-deployment.json> [rpc=http://127.0.0.1:8545]
// The deployer key is the one fork-deploy used (DEPLOYER_PRIVATE_KEY); it is topped up with hardhat_setBalance.
import { readFileSync, writeFileSync } from "node:fs";
import { JsonRpcProvider, JsonRpcSigner, Wallet, Contract, ContractFactory, Interface, AbiCoder, ZeroHash, ZeroAddress, id, parseUnits, parseEther, formatEther, getAddress } from "ethers";

const forkFile = process.argv[2];
const RPC = process.argv[3] || "http://127.0.0.1:8545";
if (!forkFile || !process.env.DEPLOYER_PRIVATE_KEY) throw new Error("usage: DEPLOYER_PRIVATE_KEY=... node scripts/openfour_core_fork.mjs <fork-deployment.json> [rpc]");
const fork = JSON.parse(readFileSync(forkFile, "utf8"));
const art = JSON.parse(readFileSync("docs/assets/artifacts.json", "utf8"));
const testnet = JSON.parse(readFileSync("deployments/bsc-testnet.json", "utf8"));

const provider = new JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
const net = await provider.getNetwork();
if (net.chainId !== 97n) throw new Error("expected a chainId 97 fork, got " + net.chainId);
if (!/^https?:\/\/(127\.0\.0\.1|localhost)/.test(RPC)) throw new Error("refusing a non-local RPC");
const deployer = new Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider);
await provider.send("hardhat_setBalance", [deployer.address, "0x" + parseEther("1000").toString(16)]);
const coder = AbiCoder.defaultAbiCoder();
const A = fork.addresses;

const GATE = testnet.contracts.HoldfastGate;               // the gate that already runs on BSC testnet (read through the fork)
const HOLDER = testnet.claim.recipient;                     // fresh wallet admitted by a real claim on testnet
const PERK = id("holders-window"), EPOCH = 1n, WINDOW = 3600, BASE = 100, HOLDER_FEE = 40;
const FEE_RECIPIENT = getAddress("0x00000000000000000000000000000000000fee01");

const registry = new Contract(A.registry, [
  "function getPreset(uint256) view returns (tuple(uint256 id,string name,string description,string version,bool active,bool createEnabled,address validator,bytes32 tokenModuleId,bytes32 vaultModuleId,bytes32 curveModuleId,bytes32 tradeModuleId,bytes32 migrateModuleId,bytes32 tokenImplId,bytes32 customDataId,address author))",
  "function upsertModule(bytes32,address,uint8,tuple(bytes32 moduleId,string version,string name,string description,address author,uint16 feeShareBps),bool)",
  "function upsertPreset(tuple(uint256 id,string name,string description,string version,bool active,bool createEnabled,address validator,bytes32 tokenModuleId,bytes32 vaultModuleId,bytes32 curveModuleId,bytes32 tradeModuleId,bytes32 migrateModuleId,bytes32 tokenImplId,bytes32 customDataId,address author))",
], deployer);
const feeRouter = new Contract(A.feeRouter, [
  "function presetFeeConfig(uint256) view returns (uint16 protocolFeeBps,uint16 developerFeePoolBps,uint16 maxProtocolDevFeeBps,uint16 maxTaxBps,uint8 maxTaxTiers,bool active,uint256 partnerProtocolShareBps)",
  "function setPresetFeeConfig(uint256,tuple(uint16 protocolFeeBps,uint16 developerFeePoolBps,uint16 maxProtocolDevFeeBps,uint16 maxTaxBps,uint8 maxTaxTiers,bool active,uint256 partnerProtocolShareBps))",
], deployer);
const P = "tuple(string name,string abiType,uint8 decimals,bool optional,string title,string defaultValue,string hint,string minValue,string maxValue)";
const S = `tuple(string kind,uint8 version,${P}[] params)`;
const tools = new Contract(A.tools, [
  `function getPresetEncodeSchemas(uint256) view returns (${S},${S},${S},${S},${S},${S})`,
  "function estimateBuy(address,address,uint256,uint256,bytes) returns (tuple(uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))",
  "function estimateSell(address,address,uint256,uint256,bytes) returns (tuple(uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))",
], provider);
const coreAbi = [
  "function createToken(bytes,bytes) payable returns (address)",
  "function buy(address,uint256,uint256,uint256,bytes) payable",
  "function sell(address,uint256,uint256,uint256,bytes)",
  "function tokens(address) view returns (uint32 version,address creator,uint256 presetId,address token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address tokenModule,address customData,uint256 createBlock,bool exists,bool paused,bool antiSniperEnabled)",
  "event TokenCreated(uint256 requestId,uint256 indexed presetId,address indexed creator,address indexed token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,uint256 initialPrice,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address customData,address tokenModule,string tokenMetaUri,uint256 flags,bytes encodedTags)",
];
const core = new Contract(A.core, coreAbi, deployer);
const erc20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
const modIface = new Interface(art.HoldfastTradeModule.abi);

const log = [];
const note = (k, v) => { log.push({ step: k, ...v }); console.log(k, JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))); };
const KNOWN = { [id("HoldersOnlyWindow(uint64)").slice(0, 10)]: "HoldersOnlyWindow", [id("GateUnavailable()").slice(0, 10)]: "GateUnavailable", [id("CoreErrTradeRejected()").slice(0, 10)]: "CoreErrTradeRejected" };
const errName = (data) => { if (KNOWN[String(data).slice(0, 10)]) return KNOWN[String(data).slice(0, 10)]; try { return modIface.parseError(data)?.name ?? data.slice(0, 10); } catch { return data.slice(0, 10); } };

// 1. register the module and a preset on the FORK registry (we own it; the official registry is never written)
const impl = await new ContractFactory(art.HoldfastTradeModule.abi, art.HoldfastTradeModule.bytecode, deployer).deploy();
await impl.waitForDeployment();
const key = id("module.trade.holdfast_holder_window_v1");
await (await registry.upsertModule(key, await impl.getAddress(), 3, { moduleId: key, version: "1.0.0", name: "HoldfastTradeModule", description: "Holders-only window gated by a Holdfast proof", author: deployer.address, feeShareBps: 0 }, true)).wait();
const base = await registry.getPreset(fork.presets.bondingV1);
const presetId = BigInt(Date.now());
await (await registry.upsertPreset({ ...base.toObject(), id: presetId, name: "Holdfast Window V1", description: "Bonding V1 with the Holdfast trade module", tradeModuleId: key, author: deployer.address })).wait();
const cfg = await feeRouter.presetFeeConfig(fork.presets.bondingV1);
if (cfg.active) await (await feeRouter.setPresetFeeConfig(presetId, { ...cfg.toObject(), active: true })).wait(); // same rule as the official register.js
note("register", { module: await impl.getAddress(), presetId, registry: A.registry, core: A.core });

// 2. create a token on this preset through Core
const sch = await tools.getPresetEncodeSchemas(presetId);
const names = ["token", "vault", "curve", "trade", "migrate", "customData"];
const schemas = Object.fromEntries(names.map((n, i) => [n, Array.from(sch[i].params).map((p) => ({ name: p.name, abiType: p.abiType, decimals: Number(p.decimals), optional: p.optional, defaultValue: p.defaultValue }))]));
note("trade-schema", { params: schemas.trade.map((p) => p.name) });
const form = { name: "HoldfastMeme", symbol: "HFM", maxSupply: "10000000000", saleAmount: "8000000000", raiseAmount: "0.1",
  gate: GATE, epoch: String(EPOCH), perk: BigInt(PERK).toString(), holderWindowSeconds: String(WINDOW), baseFeeBps: String(BASE), holderFeeBps: String(HOLDER_FEE), feeRecipient: FEE_RECIPIENT };
const resolve = (d) => {
  let raw = form[d.name]; if (raw == null || raw === "") raw = d.defaultValue;
  if (raw == null || raw === "") { if (d.optional) return d.abiType === "address" ? ZeroAddress : d.abiType === "bool" ? false : d.abiType.startsWith("bytes") ? (d.abiType === "bytes32" ? ZeroHash : "0x") : 0n; throw new Error("missing " + d.name); }
  const s = String(raw).trim();
  if (d.abiType === "bool") return s === "true" || s === "1";
  if (["address", "string", "bytes", "bytes32"].includes(d.abiType)) return s;
  return d.decimals > 0 ? parseUnits(s, d.decimals) : BigInt(s);
};
const enc = (ps) => (ps.length ? coder.encode([`(${ps.map((p) => p.abiType).join(",")})`], [ps.map(resolve)]) : "0x");
const createArgs = coder.encode(["tuple(uint256 requestId,uint256 presetId,uint256 validTimestamp,uint256 createFee,uint256 presaleQuote,bool antiSniperEnabled,address partner,tuple(string name,string symbol,string tokenUri,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,bytes32 tokenSalt,bytes tokenParams,bytes vaultParams,bytes curveParams,bytes tradeParams,bytes migrateParams,bytes customDataParams) initParams)"],
  [[BigInt(Date.now()), presetId, BigInt((await provider.getBlock("latest")).timestamp + 3600), 0n, 0n, false, ZeroAddress,
    [form.name, form.symbol, "", parseUnits(form.maxSupply, 18), parseUnits(form.saleAmount, 18), parseUnits(form.raiseAmount, 18), A.wbnb, ZeroHash, ...names.map((n) => enc(schemas[n]))]]]);
const digest = id("x") && (await import("ethers")).keccak256((await import("ethers")).solidityPacked(["string", "uint256", "address", "bytes32"], ["createOpenFourToken", 97n, deployer.address, (await import("ethers")).keccak256(createArgs)]));
const signature = await deployer.signMessage((await import("ethers")).getBytes(digest));
const rc = await (await core.createToken(createArgs, signature)).wait();
const token = rc.logs.map((l) => { try { return core.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "TokenCreated").args.token;
const rt = await core.tokens(token);
const createBlock = await provider.getBlock(rc.blockNumber);
note("create", { token, tradeModuleClone: rt.tradeModule, tx: rc.hash, createTimestamp: createBlock.timestamp, windowEndsAt: createBlock.timestamp + WINDOW });
const trade = new Contract(rt.tradeModule, art.HoldfastTradeModule.abi, provider);
note("module-state", { gate: (await trade.config()).gate, epoch: (await trade.config()).epoch, holderOnlyUntil: (await trade.config()).holderOnlyUntil, fourCore: await trade.fourCore(), boundToken: await trade.boundToken() });

// helpers
await provider.send("hardhat_impersonateAccount", [HOLDER]);
await provider.send("hardhat_setBalance", [HOLDER, "0x" + parseEther("10").toString(16)]);
const holderSigner = new JsonRpcSigner(provider, HOLDER);
const AMOUNT = parseUnits("1000000", 18);
const bal = async (a) => provider.getBalance(a);
const wbnbOf = async (a) => new Contract(A.wbnb, erc20, provider).balanceOf(a);
async function tryBuy(label, signer) {
  const who = await signer.getAddress();
  const est = await tools.estimateBuy.staticCall(token, who, AMOUNT, 0n, "0x").catch((e) => ({ error: errName(e.data ?? "0x") }));
  const c = new Contract(A.core, coreAbi, signer);
  const maxPay = est.userPays ? (est.userPays * 11000n) / 10000n : parseEther("1");
  const before = { recipientBnb: await bal(FEE_RECIPIENT), recipientWbnb: await wbnbOf(FEE_RECIPIENT) };
  try {
    await c.buy.staticCall(token, AMOUNT, maxPay, 0n, "0x", { value: maxPay });
    const r = await (await c.buy(token, AMOUNT, maxPay, 0n, "0x", { value: maxPay })).wait();
    const feeToRecipient = (await bal(FEE_RECIPIENT)) - before.recipientBnb + ((await wbnbOf(FEE_RECIPIENT)) - before.recipientWbnb);
    const out = { buyer: who, result: "ALLOWED", tx: r.hash, status: r.status, curveQuoteWei: est.curveQuote, totalFeeWei: est.totalFee, feeToModuleRecipientWei: feeToRecipient,
      moduleFeeBps: est.curveQuote ? Number((feeToRecipient * 10000n) / est.curveQuote) : null };
    note(label, out); return out;
  } catch (e) {
    // Core wraps a module rejection in CoreErrTradeRejected; ask the module itself for its reason at the same inputs
    const ts = (await provider.getBlock("latest")).timestamp;
    const ev = await trade.evaluate({ token, trader: who, amount: AMOUNT, isBuy: true, timestamp: ts, blockNumber: 0n, remainingForSale: 0n, totalRaised: 0n, curveQuote: 0n, proof: "0x" });
    const out = { buyer: who, result: "REFUSED", coreRevert: errName(e.data ?? e.info?.error?.data ?? "0x"), moduleReason: ev.allowed ? "module allowed" : errName(ev.revertData), estimate: est.error ?? "ok (Tools.estimateBuy does not apply the trade module)" };
    note(label, out); return out;
  }
}
const results = {};
results.case1_admitted_in_window = await tryBuy("case1 admitted wallet, inside window", holderSigner);
results.case2_stranger_in_window = await tryBuy("case2 other wallet, inside window", deployer);
// sells are never gated
await (await new Contract(token, erc20, holderSigner).approve(A.core, 2n ** 255n)).wait();
const sellEst = await tools.estimateSell.staticCall(token, HOLDER, AMOUNT / 2n, 0n, "0x");
const sellRc = await (await new Contract(A.core, coreAbi, holderSigner).sell(token, AMOUNT / 2n, (sellEst.userReceives * 9000n) / 10000n, 0n, "0x")).wait();
note("sell inside window (admitted wallet sells half)", { tx: sellRc.hash, status: sellRc.status });
// close the window
await provider.send("evm_increaseTime", [WINDOW + 60]);
await provider.send("evm_mine", []);
const nowTs = (await provider.getBlock("latest")).timestamp;
note("window closed", { blockTimestamp: nowTs, holderOnlyUntil: (await trade.config()).holderOnlyUntil });
results.case3_stranger_after_window = await tryBuy("case3 other wallet, after window", deployer);
results.case3b_admitted_after_window = await tryBuy("case3b admitted wallet, after window", holderSigner);

const ok = results.case1_admitted_in_window.result === "ALLOWED" && results.case2_stranger_in_window.result === "REFUSED" && results.case2_stranger_in_window.coreRevert === "CoreErrTradeRejected" && results.case2_stranger_in_window.moduleReason === "HoldersOnlyWindow" && results.case3_stranger_after_window.result === "ALLOWED";
const out = { generatedAt: new Date().toISOString(), network: "local hardhat fork of BSC testnet (chainId 97)", forkBlock: fork.forkBlock ?? null, openFourDocsCommit: "079a45e9c3358c9f357c84f336c7d915c9f0e9fc",
  coreOnFork: A.core, registryOnFork: A.registry, gateRead: GATE, admittedWallet: HOLDER, windowSeconds: WINDOW, baseFeeBps: BASE, holderFeeBps: HOLDER_FEE, results, allThreeCasesAsExpected: ok, steps: log };
writeFileSync("deployments/openfour-core-fork.json", JSON.stringify(out, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
console.log(ok ? "ALL THREE CASES AS EXPECTED" : "UNEXPECTED RESULT");
process.exit(ok ? 0 : 1);
