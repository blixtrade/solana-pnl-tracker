import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "bin", "pnl.js");
const WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, WALLET, ...args], { encoding: "utf8", ...options });
}

for (const flags of [["--json", "--csv"], ["--csv", "--json"]]) {
  test(`${flags.join(" and ")} are rejected before any network call`, () => {
    const r = run(flags, {
      env: { ...process.env, SOLANA_RPC_URL: "http://127.0.0.1:1" },
      timeout: 2000,
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Pick either --json or --csv, not both\./);
  });
}

test("--top 0 is rejected before any network call", () => {
  const r = run(["--top", "0"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /--top must be a whole number of 1 or more/);
});

test("--top -1 is rejected before any network call", () => {
  const r = run(["--top", "-1"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /--top must be a whole number of 1 or more/);
});

test("a non-numeric --top is rejected", () => {
  const r = run(["--top", "abc"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /--top must be a whole number of 1 or more/);
});

test("a fractional --top is rejected", () => {
  const r = run(["--top", "2.5"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /--top must be a whole number of 1 or more/);
});

for (const bad of [["abc"], ["0"], ["-5"], ["12.5"], ["1001"], []]) {
  test(`--txs ${bad[0] ?? "(bare)"} is rejected before any network call`, () => {
    const r = run(["--txs", ...bad]);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /--txs must be a whole number between 10 and 1000/);
  });
}

test("rejects invalid or missing sort keys before RPC", () => {
  for (const args of [["--sort", "foo"], ["--sort"], ["--sort="]]) {
    const r = spawnSync(process.execPath, [cli, WALLET, ...args], {
      encoding: "utf8", timeout: 2000,
      env: { ...process.env, SOLANA_RPC_URL: "http://127.0.0.1:1" },
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--sort must be realized, roi, spent or open/);
  }
});
