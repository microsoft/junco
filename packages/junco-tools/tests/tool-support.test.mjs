import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import {
  boundedToolResult,
  checkToolInput,
  checkToolOutput,
  displayToolPath,
  normalizeEditableText,
  requireU32,
  resolveToolPath,
  throwIfAborted,
  trackPromise,
  withNativeSignal,
} from "../dist/tool-support.js";

// Native-free: import the support module directly.
test("resolveToolPath normalizes the input before resolving", () => {
  assert.equal(
    resolveToolPath("/work/repo", "@src/a.ts"),
    "/work/repo/src/a.ts",
  );
  assert.equal(
    resolveToolPath("/work/repo", "a\u00A0b.ts"),
    "/work/repo/a b.ts",
  );
  assert.equal(resolveToolPath("/work/repo", "../a\u00A0b.ts"), "/work/a b.ts");
  assert.equal(resolveToolPath("/work/repo", "~/x"), join(homedir(), "x"));
  assert.equal(resolveToolPath("/work/repo", "../x"), "/work/x");
});

test("displayToolPath is cwd-relative only inside the cwd", () => {
  assert.equal(
    displayToolPath("/work/repo", "/work/repo/src/a.ts"),
    "src/a.ts",
  );
  assert.equal(displayToolPath("/work/repo", "/work/repo"), ".");
  assert.equal(
    displayToolPath("/work/repo", "/work/repository/a.ts"),
    "/work/repository/a.ts",
  );
  assert.equal(
    displayToolPath("/work/repo", "/work/repo/..foo/a.ts"),
    "..foo/a.ts",
  );
  assert.equal(
    displayToolPath("/work/repo", "/work/other/a.ts"),
    "/work/other/a.ts",
  );
});

test("normalizeEditableText drops one BOM and folds CR and CRLF", () => {
  assert.equal(normalizeEditableText("\uFEFFa\r\nb\rc\n"), "a\nb\nc\n");
  assert.equal(normalizeEditableText("\uFEFF\uFEFFa"), "\uFEFFa");
});

test("requireU32 accepts the u32 range and rejects everything else", () => {
  assert.equal(requireU32("limit", 4294967295, 0), 4294967295);
  assert.throws(
    () => requireU32("limit", 0, 1),
    /^Error: limit must be an integer between 1 and 4294967295$/,
  );
  for (const value of [4294967296, Number.NaN, 1.5]) {
    assert.throws(
      () => requireU32("limit", value, 0),
      /^Error: limit must be an integer between 0 and 4294967295$/,
    );
  }
});

test("boundedToolResult truncates by lines and by bytes", () => {
  const small = boundedToolResult("hello", { n: 1 });
  assert.deepEqual(small.content, [{ type: "text", text: "hello" }]);
  assert.deepEqual(small.details, { result: { n: 1 } });
  assert.equal("truncation" in small.details, false);

  const lines = boundedToolResult(Array(3000).fill("x").join("\n"), 1);
  assert.ok(lines.content[0].text.endsWith("[2000 line limit reached]"));
  assert.ok(lines.details.truncation);

  const bytes = boundedToolResult("x".repeat(60_000), 1);
  assert.ok(bytes.content[0].text.endsWith("[50.0KB limit reached]"));
  assert.ok(bytes.details.truncation);
});

test("checkToolInput and checkToolOutput name the first violation", () => {
  const schema = Type.Object({ a: Type.Number() });
  const input = { a: 1 };
  assert.equal(checkToolInput("t", schema, input), input);
  assert.throws(
    () => checkToolInput("t", schema, { a: "x" }),
    /^Error: Invalid t input: \/a must be number$/,
  );
  assert.equal(checkToolOutput("t", schema, input), input);
  assert.throws(
    () => checkToolOutput("t", schema, { a: "x" }),
    /^Error: Invalid t output: \/a must be number$/,
  );
});

test("throwIfAborted rejects only an aborted signal", () => {
  throwIfAborted(undefined);
  throwIfAborted(new AbortController().signal);
  assert.throws(
    () => throwIfAborted(AbortSignal.abort()),
    /^Error: Operation aborted$/,
  );
});

test("withNativeSignal forwards cancellation through a private signal", async () => {
  assert.equal(
    await withNativeSignal(undefined, async (signal) => signal),
    undefined,
  );

  const caller = new AbortController();
  let received;
  const pending = withNativeSignal(caller.signal, (signal) => {
    received = signal;
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("native"))),
    );
  });
  assert.notEqual(received, caller.signal);
  assert.equal(received.aborted, false);
  caller.abort();
  await assert.rejects(pending, /^Error: Operation aborted$/);
  assert.equal(received.aborted, true);

  let called = false;
  await assert.rejects(
    withNativeSignal(AbortSignal.abort(), async () => {
      called = true;
    }),
    /^Error: Operation aborted$/,
  );
  assert.equal(called, false);
});

test("trackPromise holds a promise until it settles", async () => {
  const pending = new Set();

  let resolve;
  const fulfilled = new Promise((r) => {
    resolve = r;
  });
  assert.equal(trackPromise(pending, fulfilled), fulfilled);
  assert.equal(pending.has(fulfilled), true);
  resolve(1);
  await fulfilled;
  await Promise.resolve();
  assert.equal(pending.size, 0);

  let reject;
  const rejected = new Promise((_, r) => {
    reject = r;
  });
  trackPromise(pending, rejected).catch(() => {});
  assert.equal(pending.has(rejected), true);
  reject(new Error("boom"));
  await assert.rejects(rejected);
  await Promise.resolve();
  assert.equal(pending.size, 0);
});
