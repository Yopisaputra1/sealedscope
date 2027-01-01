#!/usr/bin/env node
// Runs every Node test suite in test/, except the Hardhat contract suite
// (run via `npx hardhat test`) and the live dispute E2E (needs Supabase
// dummy credentials, run manually). Exits non-zero on the first failure
// summary if any suite fails.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const SKIP = new Set(["SealedScopeVault.test.js", "dispute-e2e.test.js"]);
const dir = path.join(__dirname, "..", "test");
const files = fs.readdirSync(dir)
  .filter((f) => f.endsWith(".test.js") && !SKIP.has(f))
  .sort();

let failed = 0;
for (const file of files) {
  const res = spawnSync(process.execPath, [path.join(dir, file)], { encoding: "utf8" });
  const last = (res.stdout || "").trim().split("\n").pop() || "";
  if (res.status === 0) {
    console.log(`ok   ${file} ${last}`);
  } else {
    failed++;
    console.log(`FAIL ${file}`);
    process.stdout.write(res.stdout || "");
    process.stderr.write(res.stderr || "");
  }
}
console.log(`\n${files.length - failed}/${files.length} node test suites passed`);
process.exit(failed ? 1 : 0);
