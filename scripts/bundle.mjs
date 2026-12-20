// Static site for GitHub Pages: everything runs in the visitor's browser.
import { build } from "esbuild";
import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";

mkdirSync("docs/assets", { recursive: true });
await build({
  entryPoints: ["web/app.js"], bundle: true, format: "esm", platform: "browser", minify: true,
  outfile: "docs/app.js", define: { global: "globalThis" }, alias: { assert: "./web/assert-shim.js" }, logLevel: "warning",
});
for (const f of ["index.html", "style.css"]) copyFileSync(`web/${f}`, `docs/${f}`);
for (const f of ["artifacts.json", "conviction.wasm", "conviction.zkey"])
  copyFileSync(`web/assets/${f}`, `docs/assets/${f}`);
writeFileSync("docs/.nojekyll", "");
console.log("site written to docs/");
