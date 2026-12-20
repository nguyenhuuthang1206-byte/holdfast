import * as snarkjs from "snarkjs";
import { id } from "ethers";
import { makeWorld, addressFor, MIN_SET, REVIEW, E } from "../src/scenario.mjs";
import { prove } from "../src/prover.mjs";
import { minimumBalances, tierOf } from "../src/engine.mjs";

const $ = (s) => document.querySelector(s);
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const tokens = (v) => (v / E).toLocaleString("en-US");
const PERK = id("holders-lounge");
const WHY = {
  NullifierSpent: "this registration already claimed this perk",
  BadProof: "the proof is bound to a different recipient, tier or perk",
  AnonymitySetTooSmall: "fewer than five holders qualify, so claiming would point at you",
};
let w, files, lastClaim, busy = false;

function line(list, text, cls) {
  const li = document.createElement("li");
  li.textContent = text;
  if (cls) li.className = cls;
  $(list).append(li);
  return li;
}
const explain = (e) => WHY[e.reason] ?? e.message.replace(/^[A-Z_]+: /, "");

async function load() {
  const get = (f) => fetch("assets/" + f).then((r) => { if (!r.ok) throw new Error("cannot load " + f); return r; });
  const [artifacts, wasm, zkey] = await Promise.all([
    get("artifacts.json").then((r) => r.json()),
    get("conviction.wasm").then((r) => r.arrayBuffer()),
    get("conviction.zkey").then((r) => r.arrayBuffer()),
  ]);
  files = { wasm: new Uint8Array(wasm), zkey: new Uint8Array(zkey) };
  w = await makeWorld(artifacts);
  w.chain.mine(1, REVIEW);
  const data = w.publicData();
  const min = minimumBalances(data.transfers, w.snapshot.blocks, Object.values(w.people).map((p) => p.wallet));
  for (const p of Object.values(w.people)) {
    const low = min.get(p.wallet.toLowerCase()) ?? 0n;
    const now = (await w.token.call(w.relayer, "balanceOf", p.wallet)).result[0];
    const tr = $("#holders tbody").insertRow();
    [p.name, short(p.wallet), tokens(now), tokens(low), tierOf(low, w.params.thresholds) || "none"].forEach((v, i) => {
      const td = tr.insertCell();
      td.textContent = v;
      if (i === 1) td.className = "mono";
      if (i === 2 || i === 3) td.className = "num";
    });
    $("#who").add(new Option(p.name, p.name));
  }
  $("#snapinfo").textContent = `Snapshot blocks: ${w.snapshot.blocks.join(", ")}. Holders at tier 1+: ${w.snapshot.setSize[0]}, tier 2+: ${w.snapshot.setSize[1]}, tier 3: ${w.snapshot.setSize[2]}.`;
  $("#recipient").value = addressFor("fresh-" + crypto.randomUUID());
  $("#go").textContent = "Prove and claim";
  document.querySelectorAll("button").forEach((b) => (b.disabled = false));
}

async function makeProof(who, minTier, recipient, snapshot = w.snapshot) {
  return prove({ snarkjs, ...files, identity: w.people[who].identity, snapshot, onchain: await w.onchain(),
    minTier, minSet: MIN_SET, scope: await w.scope(PERK), recipient });
}
const submit = (p, minTier, recipient) =>
  w.gate.call(w.relayer, "claim", w.epoch, minTier, PERK, recipient, p.nullifierHash, p.a, p.b, p.c);

async function claim(who, minTier, recipient) {
  $("#log").textContent = "";
  try {
    const rebuilt = await w.rebuild();
    line("#log", `Rebuilt the holder tree from public events; root matches the contract (${rebuilt.leafCount} leaves).`, "ok");
    const wait = line("#log", "Proving in your browser. Your secret never leaves this tab.");
    const t = performance.now();
    const proof = await makeProof(who, minTier, recipient, rebuilt);
    wait.textContent = `Proof built in ${((performance.now() - t) / 1000).toFixed(1)} s.`;
    wait.className = "ok";
    const { gas } = await submit(proof, minTier, recipient);
    lastClaim = { proof, minTier, recipient, who };
    line("#log", `Relayer submitted it. Contract admitted ${short(recipient)} (${Number(gas).toLocaleString("en-US")} gas).`, "ok");
    const crowd = rebuilt.setSize[minTier - 1];
    $("#naive").textContent = `"${who}" (${short(w.people[who].wallet)}, ${tokens(w.people[who].amount * E)} DEMO) joined the lounge. Anyone can follow that wallet from here.`;
    $("#ours").textContent = `${short(recipient)} holds tier ${minTier} or better. It could be any of ${crowd} holders. Record: nullifier ${proof.nullifierHash.toString(16).slice(0, 12)}…, no holder wallet, no commitment.`;
  } catch (e) {
    [...$("#log").children].filter((li) => !li.className).forEach((li) => li.remove());
    line("#log", explain(e), "bad");
  }
}

const attacks = {
  async redirect() {
    const to = addressFor("mine"), mine = addressFor("relayer-pocket");
    const p = await makeProof("ben", 2, to);
    await submit(p, 2, mine);
  },
  async replay() {
    if (!lastClaim) await claim("mai", 2, addressFor("fresh-replay"));
    if (!lastClaim) return;
    await submit(lastClaim.proof, lastClaim.minTier, lastClaim.recipient);
  },
  async flash() { await makeProof("flash", 2, addressFor("flash-fresh")); },
  async lie() { await makeProof("chi", 2, addressFor("chi-fresh"), { ...w.snapshot, root: w.snapshot.root + 1n }); },
};

async function guarded(fn) {
  if (busy) return;
  busy = true;
  document.body.setAttribute("aria-busy", "true");
  try { await fn(); } finally { busy = false; document.body.removeAttribute("aria-busy"); }
}

$("#form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const recipient = $("#recipient").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
    $("#log").textContent = "";
    return void line("#log", "Enter a 20-byte address starting with 0x.", "bad");
  }
  guarded(() => claim($("#who").value, Number($("#tier").value), recipient.toLowerCase()));
});
document.querySelectorAll("[data-attack]").forEach((b) =>
  b.addEventListener("click", () => guarded(async () => {
    try {
      await attacks[b.dataset.attack]();
      line("#attacklog", `${b.textContent}: it went through. That is a bug.`);
    } catch (e) { line("#attacklog", `${b.textContent}: ${explain(e)}.`.replace(/\.\.$/, "."), "bad"); }
  })));

load().catch((e) => { $("#go").textContent = "Could not start"; line("#log", e.message, "bad"); });
