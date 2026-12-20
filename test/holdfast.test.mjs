import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as snarkjs from "snarkjs";
import { id, ZeroAddress } from "ethers";
import { makeWorld, addressFor, MIN_SET, REVIEW, E, THRESHOLDS } from "../src/scenario.mjs";
import { prove } from "../src/prover.mjs";
import { snapshotBlocks, minimumBalances, tierOf } from "../src/engine.mjs";

const artifacts = JSON.parse(readFileSync("docs/assets/artifacts.json"));
const wasm = "docs/assets/conviction.wasm", zkey = "docs/assets/conviction.zkey";
const PERK = id("holders-lounge");
let w, good;

const makeProof = async (who, over = {}) => {
  const scope = await w.scope(over.perk ?? PERK);
  return prove({ snarkjs, wasm, zkey, identity: w.people[who].identity, snapshot: w.snapshot,
    onchain: await w.onchain(), minTier: 2, minSet: MIN_SET, scope, recipient: addressFor("fresh-" + who), ...over });
};
const claim = (p, o = {}) => w.gate.call(w.relayer, "claim", w.epoch, o.minTier ?? 2, o.perk ?? PERK,
  o.recipient ?? addressFor("fresh-mai"), o.nullifierHash ?? p.nullifierHash, p.a, p.b, p.c);

before(async () => { w = await makeWorld(artifacts); });
after(async () => { await globalThis.curve_bn128?.terminate(); });

test("engine: minimum balance over snapshots ignores late buying", () => {
  const transfers = [
    { block: 1, index: 0, from: ZeroAddress, to: "0xa", value: 10n },
    { block: 50, index: 1, from: "0xa", to: "0xb", value: 10n },
  ];
  const min = minimumBalances(transfers, [10, 60], ["0xa", "0xb"]);
  assert.equal(min.get("0xa"), 0n);
  assert.equal(min.get("0xb"), 0n);
  assert.equal(tierOf(1_000_000n * E, THRESHOLDS), 2);
});

test("engine: snapshot blocks are deterministic, distinct and inside the window", () => {
  const seed = id("x"), a = snapshotBlocks(seed, 100, 200, 8);
  assert.deepEqual(a, snapshotBlocks(seed, 100, 200, 8));
  assert.equal(new Set(a).size, 8);
  assert.ok(a.every((b) => b >= 100 && b <= 200));
  assert.notDeepEqual(a, snapshotBlocks(id("y"), 100, 200, 8));
});

test("world: flash buyer and small holder get no leaf", () => {
  assert.deepEqual(w.snapshot.setSize, [8, 5, 1]);
  assert.equal(w.snapshot.pathFor(w.people.flash.identity.commitment), null);
  assert.equal(w.snapshot.pathFor(w.people.ivan.identity.commitment), null);
});

test("claim is rejected during the review window", async () => {
  good = await makeProof("mai");
  await assert.rejects(claim(good), { reason: "EpochNotActive" });
  w.chain.mine(1, REVIEW);
});

test("a relayer cannot redirect the perk to another wallet", async () => {
  await assert.rejects(claim(good, { recipient: addressFor("thief") }), { reason: "BadProof" });
});

test("a proof cannot be moved to another perk or a lower or higher tier", async () => {
  await assert.rejects(claim(good, { perk: id("airdrop") }), { reason: "BadProof" });
  await assert.rejects(claim(good, { minTier: 1 }), { reason: "BadProof" });
});

test("a forged nullifier does not verify", async () => {
  await assert.rejects(claim(good, { nullifierHash: good.nullifierHash + 1n }), { reason: "BadProof" });
});

test("a relayer submits and the fresh wallet is admitted", async () => {
  const { gas } = await claim(good);
  const scope = await w.scope(PERK);
  assert.equal((await w.gate.call(w.relayer, "admitted", scope, addressFor("fresh-mai"))).result[0], true);
  assert.equal((await w.gate.call(w.relayer, "admitted", scope, w.people.mai.wallet)).result[0], false);
  assert.ok(gas < 400_000n, `claim gas ${gas}`);
  console.log("# claim execution gas", gas.toString());
});

test("one registration gets one claim per perk", async () => {
  await assert.rejects(claim(good), { reason: "NullifierSpent" });
  const again = await makeProof("mai", { recipient: addressFor("fresh-mai-2") });
  await assert.rejects(claim(again, { recipient: addressFor("fresh-mai-2") }), { reason: "NullifierSpent" });
});

test("admission events carry no holder wallet and no commitment", () => {
  const seen = JSON.stringify(w.gate.events("Admitted").map((e) => [...e.args].map(String))).toLowerCase();
  assert.ok(!seen.includes(w.people.mai.wallet.toLowerCase().slice(2)));
  assert.ok(!seen.includes(w.people.mai.identity.commitment.toString()));
});

test("the gate refuses a crowd that is too small to hide in", async () => {
  await assert.rejects(makeProof("mai", { minTier: 3 }), /CROWD_TOO_SMALL/);
  const solo = await makeProof("mai", { minTier: 3, minSet: 1, perk: id("whales") });
  await assert.rejects(claim(solo, { minTier: 3, perk: id("whales") }), { reason: "AnonymitySetTooSmall" });
});

test("holders below the tier, flash buyers and strangers cannot prove", async () => {
  for (const who of ["gus", "flash", "ivan"]) await assert.rejects(makeProof(who), /NOT_ELIGIBLE/);
});

test("the holder refuses a root that does not match public data", async () => {
  const tampered = { ...w.snapshot, root: w.snapshot.root + 1n };
  await assert.rejects(makeProof("ben", { snapshot: tampered }), /AUDIT_FAILED/);
  const onchain = await w.onchain();
  const lied = { root: onchain.root, dataHash: onchain.dataHash, setSize: [50n, 50n, 50n] };
  await assert.rejects(makeProof("ben", { onchain: lied }), /AUDIT_FAILED/);
});

test("only the publisher can publish or revoke; a revoked epoch is dead", async () => {
  await assert.rejects(w.gate.call(w.relayer, "publishEpoch", 1n, id("d"), [9, 9, 9]), { reason: "NotPublisher" });
  await assert.rejects(w.gate.call(w.relayer, "revokeEpoch", w.epoch), { reason: "NotPublisher" });
  const ben = await makeProof("ben");
  await w.gate.call(w.creator, "revokeEpoch", w.epoch);
  await assert.rejects(claim(ben, { recipient: addressFor("fresh-ben") }), { reason: "EpochNotActive" });
});

test("registration is one per wallet and commitments cannot be copied", async () => {
  const { mai, ben } = w.people;
  await assert.rejects(w.gate.call(mai.wallet, "register", 5n), { reason: "AlreadyRegistered" });
  await assert.rejects(w.gate.call(addressFor("creator"), "register", ben.identity.commitment), { reason: "AlreadyRegistered" });
  await assert.rejects(w.gate.call(addressFor("creator"), "register", 0n), { reason: "BadCommitment" });
});
