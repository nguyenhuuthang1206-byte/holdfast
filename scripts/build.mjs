// compile circuit -> trusted setup (development ceremony) -> Solidity verifier -> contracts
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import * as snarkjs from "snarkjs";
import { getCurveFromName } from "ffjavascript";
import solc from "solc";

mkdirSync("build", { recursive: true });
mkdirSync("web/assets", { recursive: true });
const f = (n) => `build/${n}`;

if (!existsSync(f("conviction.zkey"))) {
  // The circom wasm build only writes next to a source file in the working directory.
  copyFileSync("circuits/conviction.circom", "conviction.circom");
  mkdirSync("conviction_js", { recursive: true });
  execFileSync(process.execPath, ["node_modules/circom2/cli.js", "conviction.circom",
    "--r1cs", "--wasm", "-l", "node_modules"], { stdio: "inherit" });
  renameSync("conviction.r1cs", f("conviction.r1cs"));
  renameSync("conviction_js/conviction.wasm", f("conviction.wasm"));
  rmSync("conviction_js", { recursive: true });
  rmSync("conviction.circom");
  const curve = await getCurveFromName("bn128");
  const rnd = () => randomBytes(64).toString("hex");
  await snarkjs.powersOfTau.newAccumulator(curve, 14, f("pot0.ptau"));
  await snarkjs.powersOfTau.contribute(f("pot0.ptau"), f("pot1.ptau"), "dev", rnd());
  await snarkjs.powersOfTau.preparePhase2(f("pot1.ptau"), f("pot.ptau"));
  await snarkjs.zKey.newZKey(f("conviction.r1cs"), f("pot.ptau"), f("c0.zkey"));
  await snarkjs.zKey.contribute(f("c0.zkey"), f("conviction.zkey"), "dev", rnd());
  await curve.terminate();
}
const vkey = await snarkjs.zKey.exportVerificationKey(f("conviction.zkey"));
writeFileSync(f("vkey.json"), JSON.stringify(vkey, null, 1));
const template = readFileSync("node_modules/snarkjs/templates/verifier_groth16.sol.ejs", "utf8");
const verifier = await snarkjs.zKey.exportSolidityVerifier(f("conviction.zkey"), { groth16: template });
writeFileSync("contracts/Verifier.sol", verifier);

const names = ["HoldfastGate", "DemoMeme", "Verifier", "OpenFourInterfaces", "HoldfastTradeModule"];
const input = {
  language: "Solidity",
  sources: Object.fromEntries(names.map((n) => [`${n}.sol`, { content: readFileSync(`contracts/${n}.sol`, "utf8") }])),
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
for (const e of out.errors ?? []) console.log(e.formattedMessage);
if (out.errors?.some((e) => e.severity === "error")) process.exit(1);
const artifacts = {};
for (const file of Object.values(out.contracts))
  for (const [name, c] of Object.entries(file))
    if (!name.startsWith("I")) artifacts[name] = { abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
writeFileSync("web/assets/artifacts.json", JSON.stringify(artifacts));
copyFileSync(f("conviction.wasm"), "web/assets/conviction.wasm");
copyFileSync(f("conviction.zkey"), "web/assets/conviction.zkey");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
console.log("contracts:", Object.keys(artifacts).join(", "), "| zkey", sha(f("conviction.zkey")).slice(0, 16));
process.exit(0);
