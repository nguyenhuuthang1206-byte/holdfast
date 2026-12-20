// Shared world for the tests and the browser demo. All holders are synthetic.
import { id, getAddress, keccak256, toUtf8Bytes } from "ethers";
import { localChain } from "./chain.mjs";
import { buildSnapshot } from "./engine.mjs";
import { newIdentity } from "./prover.mjs";

export const E = 10n ** 18n;
export const THRESHOLDS = [100_000n * E, 1_000_000n * E, 5_000_000n * E];
export const MIN_SET = 5;
export const REVIEW = 3600;
export const addressFor = (label) => getAddress("0x" + keccak256(toUtf8Bytes(label)).slice(-40));

// balance in whole tokens; `flash` receives just before the window closes
export const PEOPLE = [
  ["mai", 6_200_000n], ["ben", 2_400_000n], ["chi", 1_500_000n], ["dev", 1_100_000n],
  ["eli", 1_050_000n], ["fay", 800_000n], ["gus", 350_000n], ["hana", 120_000n],
  ["ivan", 40_000n], ["flash", 0n],
];

export async function makeWorld(artifacts, { randomBytes, holdBlocks = 4000 } = {}) {
  const chain = await localChain();
  const creator = addressFor("creator"), relayer = addressFor("relayer");
  await chain.fund(creator); await chain.fund(relayer);
  const token = await chain.deploy(creator, artifacts.DemoMeme);
  const verifier = await chain.deploy(creator, artifacts.Groth16Verifier);
  const gate = await chain.deploy(creator, artifacts.HoldfastGate, [verifier.address, REVIEW, MIN_SET]);

  const people = {};
  for (const [name, amount] of PEOPLE) {
    const wallet = addressFor(name);
    await chain.fund(wallet);
    const identity = await newIdentity(randomBytes);
    if (amount) await token.call(creator, "transfer", wallet, amount * E);
    await gate.call(wallet, "register", identity.commitment);
    people[name] = { name, wallet, identity, amount };
  }
  const start = chain.blockNumber;
  chain.mine(holdBlocks);
  await token.call(creator, "transfer", people.flash.wallet, 9_000_000n * E);
  const end = chain.blockNumber - 1;

  const publicData = () => ({
    registrations: gate.events("Registered").map((e) => ({ holder: e.args[0], commitment: e.args[1] })),
    transfers: token.events("Transfer").map((e) => ({ block: e.block, index: e.index, from: e.args[0], to: e.args[1], value: e.args[2] })),
  });
  const seed = id(`window-${start}-${end}`); // on mainnet: hash of a block mined after the window
  const params = { seed, start, end, count: 8, thresholds: THRESHOLDS };
  const rebuild = () => buildSnapshot({ ...publicData(), ...params });
  const snapshot = await rebuild();

  await gate.call(creator, "publishEpoch", snapshot.root, snapshot.dataHash, snapshot.setSize);
  const epoch = 1n;
  const onchain = async () => (await gate.call(relayer, "epochInfo", epoch)).result[0];
  const scope = async (perk) => (await gate.call(relayer, "scopeOf", epoch, perk)).result[0];
  return { chain, token, gate, verifier, people, creator, relayer, snapshot, rebuild, publicData, params, epoch, onchain, scope };
}
