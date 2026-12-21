import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as snarkjs from "snarkjs";
import { id, AbiCoder, keccak256, toUtf8Bytes } from "ethers";
import { makeWorld, addressFor, MIN_SET, REVIEW } from "../src/scenario.mjs";
import { prove } from "../src/prover.mjs";

const artifacts = JSON.parse(readFileSync("docs/assets/artifacts.json"));
const wasm = "docs/assets/conviction.wasm", zkey = "docs/assets/conviction.zkey";
const PERK = id("holders-window");
const WINDOW = 7200, BASE = 100, HOLDER = 40;
let w, mod, tokenAddr;
const holderWallet = addressFor("fresh-mai"), stranger = addressFor("stranger"), recipient = addressFor("fee-recipient");

const ctx = (over = {}) => ({
  token: tokenAddr, trader: stranger, amount: 1n, isBuy: true, timestamp: w.chain.timestamp,
  blockNumber: w.chain.blockNumber, remainingForSale: 0n, totalRaised: 0n, curveQuote: 0n, proof: "0x", ...over,
});
const evaluate = async (over) => {
  const r = (await mod.call(w.relayer, "evaluate", ctx(over))).result[0];
  return { allowed: r.allowed, fees: r.fees.map((f) => [f.recipient, Number(f.bps)]), revertData: r.revertData };
};
const errName = (data) => mod.iface.parseError(data)?.name;

before(async () => {
  w = await makeWorld(artifacts);
  tokenAddr = w.token.address;
  const scope = await w.scope(PERK);
  w.chain.mine(1, REVIEW);
  const p = await prove({ snarkjs, wasm, zkey, identity: w.people.mai.identity, snapshot: w.snapshot,
    onchain: await w.onchain(), minTier: 2, minSet: MIN_SET, scope, recipient: holderWallet });
  await w.gate.call(w.relayer, "claim", w.epoch, 2, PERK, holderWallet, p.nullifierHash, p.a, p.b, p.c);
  mod = await w.chain.deploy(w.creator, artifacts.HoldfastTradeModule);
  await w.chain.fund(stranger);
});
after(async () => { await globalThis.curve_bn128?.terminate(); });

const params = () => AbiCoder.defaultAbiCoder().encode(
  ["address", "uint256", "uint256", "uint256", "uint16", "uint16", "address"],
  [w.gate.address, w.epoch, BigInt(PERK), WINDOW, BASE, HOLDER, recipient]);

test("module refuses to evaluate before init and never reverts", async () => {
  const r = await evaluate();
  assert.equal(r.allowed, false);
  assert.equal(errName(r.revertData), "NotInitialized");
});

test("init validates its params and runs once", async () => {
  const bad = AbiCoder.defaultAbiCoder().encode(
    ["address", "uint256", "uint256", "uint256", "uint16", "uint16", "address"],
    [w.gate.address, 1n, BigInt(PERK), WINDOW, 50, 80, recipient]);
  await assert.rejects(mod.call(w.creator, "init", tokenAddr, addressFor("core"), bad, "1.0.0"));
  await mod.call(w.creator, "init", tokenAddr, addressFor("core"), params(), "1.0.0");
  await assert.rejects(mod.call(w.creator, "init", tokenAddr, addressFor("core"), params(), "1.0.0"));
});

test("descriptor and schema follow the OpenFour conventions", async () => {
  const [tagId, tag, version] = (await mod.call(w.relayer, "descriptor")).result;
  assert.equal(tag, "module.trade.holdfast_holder_window_v1");
  assert.equal(tagId, "0x" + keccak256(toUtf8Bytes(tag)).slice(2, 18));
  assert.equal(version, "1.0.0");
  const s = (await mod.call(w.relayer, "moduleEncodeSchema")).result[0];
  assert.equal(s.kind, "trade");
  assert.deepEqual(s.params.map((p) => p.abiType),
    ["address", "uint256", "uint256", "uint256", "uint16", "uint16", "address"]);
  assert.equal((await mod.call(w.relayer, "getInitParams")).result[0], params());
});

test("holders-only window: a stranger cannot buy, an admitted fresh wallet can at the holder fee", async () => {
  const s = await evaluate();
  assert.equal(s.allowed, false);
  assert.equal(errName(s.revertData), "HoldersOnlyWindow");
  const h = await evaluate({ trader: holderWallet });
  assert.equal(h.allowed, true);
  assert.deepEqual(h.fees, [[recipient, HOLDER]]);
});

test("the holding wallet itself is not admitted, so the link stays hidden", async () => {
  const r = await evaluate({ trader: w.people.mai.wallet });
  assert.equal(r.allowed, false);
});

test("selling is not gated and pays the base fee", async () => {
  const r = await evaluate({ isBuy: false });
  assert.equal(r.allowed, true);
  assert.deepEqual(r.fees, [[recipient, BASE]]);
});

test("another token is refused", async () => {
  const r = await evaluate({ token: addressFor("other-token") });
  assert.equal(r.allowed, false);
  assert.equal(errName(r.revertData), "WrongToken");
});

test("after the window everyone buys at the base fee, holders keep the discount", async () => {
  w.chain.mine(1, WINDOW + 10);
  const s = await evaluate({ timestamp: w.chain.timestamp });
  assert.equal(s.allowed, true);
  assert.deepEqual(s.fees, [[recipient, BASE]]);
  const h = await evaluate({ trader: holderWallet, timestamp: w.chain.timestamp });
  assert.deepEqual(h.fees, [[recipient, HOLDER]]);
});

test("a gate address without code is refused at init", async () => {
  const m = await w.chain.deploy(w.creator, artifacts.HoldfastTradeModule);
  const p = AbiCoder.defaultAbiCoder().encode(
    ["address", "uint256", "uint256", "uint256", "uint16", "uint16", "address"],
    [addressFor("not-a-gate"), 1n, BigInt(PERK), WINDOW, BASE, HOLDER, recipient]);
  await assert.rejects(m.call(w.creator, "init", tokenAddr, addressFor("core"), p, "1.0.0"));
});

test("a gate that fails makes the module deny instead of reverting", async () => {
  const broken = await w.chain.deploy(w.creator, artifacts.HoldfastTradeModule);
  const p = AbiCoder.defaultAbiCoder().encode(
    ["address", "uint256", "uint256", "uint256", "uint16", "uint16", "address"],
    [tokenAddr, 1n, BigInt(PERK), WINDOW, BASE, HOLDER, recipient]); // a contract that has no scopeOf
  await broken.call(w.creator, "init", tokenAddr, addressFor("core"), p, "1.0.0");
  const r = (await broken.call(w.relayer, "evaluate", ctx())).result[0];
  assert.equal(r.allowed, false);
  assert.equal(broken.iface.parseError(r.revertData)?.name, "GateUnavailable");
});
