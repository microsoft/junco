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

test("resolveToolPath normalizes prefixes, Unicode spaces, file URLs and relative paths", () => {
  for (const [input, expected] of [
    ["@src/a.ts", "/work/repo/src/a.ts"],
    ["@@src/a.ts", "/work/repo/@src/a.ts"],
    ["a\u00a0b.ts", "/work/repo/a b.ts"],
    ["file:///work/a%20b.ts", "/work/a b.ts"],
    ["~/x", join(homedir(), "x")],
    ["~", homedir()],
    ["../x", "/work/x"],
  ]) {
    assert.equal(resolveToolPath("/work/repo", input), expected, input);
  }
});

test("displayToolPath distinguishes descendants from shared prefixes and parent paths", () => {
  for (const [path, expected] of [
    ["/work/repo/src/a.ts", "src/a.ts"],
    ["/work/repo", "."],
    ["/work/repository/a.ts", "/work/repository/a.ts"],
    ["/work/repo/..foo/a.ts", "..foo/a.ts"],
    ["/work/other/a.ts", "/work/other/a.ts"],
    ["/work", "/work"],
  ]) {
    assert.equal(displayToolPath("/work/repo", path), expected, path);
  }
});

test("normalizeEditableText removes only one leading BOM and folds mixed newlines", () => {
  assert.equal(normalizeEditableText("\ufeffa\r\nb\rc\n"), "a\nb\nc\n");
  assert.equal(normalizeEditableText("\ufeff\ufeffa\ufeffb"), "\ufeffa\ufeffb");
  assert.equal(normalizeEditableText("a\nb\n"), "a\nb\n");
  assert.equal(normalizeEditableText(""), "");
});

test("requireU32 accepts inclusive bounds and rejects invalid native integers", () => {
  assert.equal(requireU32("limit", 0, 0), 0);
  assert.equal(requireU32("limit", 1, 1), 1);
  assert.equal(requireU32("limit", 4_294_967_295, 0), 4_294_967_295);
  for (const [value, min] of [
    [0, 1],
    [-1, 0],
    [4_294_967_296, 0],
    [NaN, 0],
    [Infinity, 0],
    [1.5, 0],
  ]) {
    assert.throws(() => requireU32("limit", value, min), {
      message: `limit must be an integer between ${min} and 4294967295`,
    });
  }
});

test("boundedToolResult keeps short text and the result reference without truncation", () => {
  const result = { n: 1 };
  const bounded = boundedToolResult("hello", result);
  assert.deepEqual(bounded, {
    content: [{ type: "text", text: "hello" }],
    details: { result },
  });
  assert.equal(bounded.details.result, result);
});

test("boundedToolResult truncates by lines only past 2000 lines", () => {
  const expected = Array.from({ length: 2_000 }, (_, i) => `l${i}`).join("\n");
  const result = { n: 1 };
  assert.deepEqual(boundedToolResult(expected, result), {
    content: [{ type: "text", text: expected }],
    details: { result },
  });
  const bounded = boundedToolResult(`${expected}\noverflow`, result);
  assert.deepEqual(bounded.content, [
    { type: "text", text: `${expected}\n\n[2000 line limit reached]` },
  ]);
  assert.equal(bounded.details.result, result);
  assert.equal(bounded.details.truncation.truncated, true);
  assert.equal(bounded.details.truncation.truncatedBy, "lines");
  assert.equal(bounded.details.truncation.totalLines, 2_001);
  assert.equal(bounded.details.truncation.outputLines, 2_000);
  assert.equal(bounded.details.truncation.content, expected);
});

test("boundedToolResult truncates by bytes only past 50KB and keeps whole lines", () => {
  const fits = `head\n${"x".repeat(51_195)}`;
  const result = { n: 1 };
  assert.deepEqual(boundedToolResult(fits, result), {
    content: [{ type: "text", text: fits }],
    details: { result },
  });
  const bounded = boundedToolResult(`${fits}x`, result);
  assert.deepEqual(bounded.content, [
    { type: "text", text: "head\n\n[50.0KB limit reached]" },
  ]);
  assert.equal(bounded.details.result, result);
  const { truncation } = bounded.details;
  assert.equal(truncation.truncated, true);
  assert.equal(truncation.truncatedBy, "bytes");
  assert.equal(truncation.content, "head");
  assert.equal(truncation.totalBytes, 51_201);
  assert.equal(truncation.outputBytes, 4);
  assert.equal(truncation.totalLines, 2);
  assert.equal(truncation.outputLines, 1);
  assert.equal(truncation.lastLinePartial, false);
  assert.equal(truncation.firstLineExceedsLimit, false);
});

test("boundedToolResult records byte truncation when the first line exceeds the limit", () => {
  const result = { n: 1 };
  const bounded = boundedToolResult("x".repeat(60_000), result);
  assert.deepEqual(bounded.content, [
    { type: "text", text: "[50.0KB limit reached]" },
  ]);
  assert.equal(bounded.details.result, result);
  assert.equal(bounded.details.truncation.truncated, true);
  assert.equal(bounded.details.truncation.truncatedBy, "bytes");
  assert.equal(bounded.details.truncation.totalBytes, 60_000);
  assert.equal(bounded.details.truncation.firstLineExceedsLimit, true);
  assert.equal(bounded.details.truncation.content, "");
});

test("tool input and output checks preserve valid objects and identify schema violations", () => {
  const schema = Type.Object({ a: Type.Number() });
  const valid = { a: 1 };
  for (const [check, kind] of [
    [checkToolInput, "input"],
    [checkToolOutput, "output"],
  ]) {
    assert.equal(check("t", schema, valid), valid);
    assert.throws(() => check("t", schema, { a: "x" }), {
      message: `Invalid t ${kind}: /a must be number`,
    });
    assert.throws(() => check("t", schema, null), {
      message: `Invalid t ${kind}: must be object`,
    });
  }
});

test("throwIfAborted accepts absent or live signals and rejects an aborted signal", () => {
  assert.doesNotThrow(() => throwIfAborted(undefined));
  assert.doesNotThrow(() => throwIfAborted(new AbortController().signal));
  assert.throws(() => throwIfAborted(AbortSignal.abort()), {
    message: "Operation aborted",
  });
});

test("withNativeSignal passes undefined through and returns the native result", async () => {
  const result = { n: 1 };
  assert.equal(
    await withNativeSignal(undefined, async (signal) => {
      assert.equal(signal, undefined);
      return result;
    }),
    result,
  );
});

test("withNativeSignal rejects an already-aborted caller without starting work", async () => {
  let called = false;
  await assert.rejects(
    withNativeSignal(AbortSignal.abort(), async () => {
      called = true;
    }),
    { message: "Operation aborted" },
  );
  assert.equal(called, false);
});

test("withNativeSignal isolates onabort handlers and stops forwarding after success", async () => {
  const controller = new AbortController();
  let fired = 0;
  const handler = () => {
    fired += 1;
  };
  controller.signal.onabort = handler;
  let nativeSignal;
  assert.equal(
    await withNativeSignal(controller.signal, async (signal) => {
      nativeSignal = signal;
      assert.notEqual(signal, controller.signal);
      assert.equal(signal.aborted, false);
      signal.onabort = () => assert.fail("settled work must not be aborted");
      return "done";
    }),
    "done",
  );
  assert.equal(controller.signal.onabort, handler);
  controller.abort();
  assert.equal(fired, 1);
  assert.equal(nativeSignal.aborted, false);
});

test("withNativeSignal forwards cancellation but awaits native settlement before rejecting", async () => {
  const controller = new AbortController();
  let nativeSignal;
  let rejectNative;
  let settled = false;
  const running = withNativeSignal(controller.signal, (signal) => {
    nativeSignal = signal;
    return new Promise((_, reject) => {
      rejectNative = reject;
    });
  }).finally(() => {
    settled = true;
  });
  const rejection = assert.rejects(running, { message: "Operation aborted" });
  controller.abort();
  assert.equal(nativeSignal.aborted, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  rejectNative(new Error("native cancellation"));
  await rejection;
});

test("withNativeSignal returns a native success that settles after the caller aborted", async () => {
  const controller = new AbortController();
  const native = Promise.withResolvers();
  const result = { n: 1 };
  let nativeSignal;
  const running = withNativeSignal(controller.signal, (signal) => {
    nativeSignal = signal;
    return native.promise;
  });
  controller.abort();
  assert.equal(nativeSignal.aborted, true);
  native.resolve(result);
  assert.equal(await running, result);
});

test("withNativeSignal preserves non-cancellation failures and cleans up forwarding", async () => {
  const controller = new AbortController();
  const failure = new Error("native failure");
  let nativeSignal;
  await assert.rejects(
    withNativeSignal(controller.signal, async (signal) => {
      nativeSignal = signal;
      throw failure;
    }),
    (error) => error === failure,
  );
  controller.abort();
  assert.equal(nativeSignal.aborted, false);
});

test("trackPromise retains a pending promise until fulfilment and returns it unchanged", async () => {
  const pending = new Set();
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  assert.equal(trackPromise(pending, promise), promise);
  assert.equal(pending.has(promise), true);
  resolve("done");
  assert.equal(await promise, "done");
  assert.equal(pending.has(promise), false);
});

test("trackPromise removes a rejected promise and still rejects for an awaiting caller", async () => {
  const pending = new Set();
  const failure = new Error("work failed");
  let reject;
  const promise = new Promise((_, settle) => {
    reject = settle;
  });
  assert.equal(trackPromise(pending, promise), promise);
  assert.equal(pending.has(promise), true);
  const rejection = assert.rejects(promise, (error) => error === failure);
  reject(failure);
  await rejection;
  assert.equal(pending.has(promise), false);
});
