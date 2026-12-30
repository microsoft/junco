import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, test } from "bun:test";
import { parseProfiles } from "../src/schema.js";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const runCli = (...args: string[]) => Bun.spawnSync([process.execPath, "--no-env-file", "src/cli.ts", ...args], {
  cwd, stdout: "pipe", stderr: "pipe",
});

describe("profile-fit CLI", () => {
  let directory: string;
  let output: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "profile-fit-"));
    output = join(directory, "profiles.json");
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  test("fits samples, writes valid profiles and reports under-sampled resources", () => {
    const result = runCli("fixtures/samples.jsonl", output);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    parseProfiles(readFileSync(output, "utf8"));
    assert.match(result.stdout.toString(), /under-sampled \(n < 5\): rare\/memory/);
    assert.equal(result.stderr.toString(), "");
  });

  test("applies pins to the fitted profiles", () => {
    const result = runCli("fixtures/samples.jsonl", output, "--pins", "fixtures/pins.json");
    assert.equal(result.exitCode, 0, result.stderr.toString());
    const profiles = parseProfiles(readFileSync(output, "utf8"));
    assert.equal(profiles.nodes.rerank!.runtime!.model.kind, "power");
    assert.equal(result.stderr.toString(), "");
  });

  test.each([
    ["one argument", []],
    ["three arguments without --pins", ["fixtures/pins.json"]],
  ])("prints usage and exits 2 for %s", (_name, extra) => {
    const args = extra.length === 0 ? [] : [output, ...extra];
    const result = runCli("fixtures/samples.jsonl", ...args);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr.toString(), /usage: profile-fit/);
    assert.equal(result.stdout.toString(), "");
    assert.equal(existsSync(output), false);
  });

  test.each([
    ["malformed JSON", "{"],
    ["an invalid unit", JSON.stringify({
      node: "worker", features: {}, resources: { memory: 1 }, units: { memory: "XX" },
    })],
  ])("reports %s and exits 1 without writing output", (_name, text) => {
    const input = join(directory, "samples.jsonl");
    writeFileSync(input, text);
    const result = runCli(input, output);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr.toString(), /samples line 1:/);
    assert.equal(result.stdout.toString(), "");
    assert.equal(existsSync(output), false);
  });
});
