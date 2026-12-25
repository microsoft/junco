import assert from "node:assert/strict";
import test from "node:test";
import { disposeThenRethrow, errorGraph } from "../ts/errors.ts";

function child(log, name, failure) {
  return {
    async return() {
      log.push(name);
      if (failure !== undefined) throw failure;
    },
  };
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected rejection");
}

test("disposeThenRethrow rethrows the identical primary without children", async () => {
  const primary = new Error("primary");
  assert.equal(await rejection(disposeThenRethrow([], primary, "m")), primary);
});

test("disposeThenRethrow returns every child once in order, then rethrows primary", async () => {
  const log = [];
  const primary = new Error("primary");
  const error = await rejection(
    disposeThenRethrow([child(log, "a"), child(log, "b")], primary, "m"),
  );
  assert.equal(error, primary);
  assert.deepEqual(log, ["a", "b"]);
});

test("disposeThenRethrow aggregates one failure and still disposes later children", async () => {
  const log = [];
  const primary = new Error("primary");
  const f1 = new Error("f1");
  const error = await rejection(
    disposeThenRethrow(
      [child(log, "a", f1), child(log, "b")],
      primary,
      "disposal failed",
    ),
  );
  assert.ok(error instanceof AggregateError);
  assert.equal(error.message, "disposal failed");
  assert.deepEqual(error.errors, [primary, f1]);
  assert.equal(error.cause, primary);
  assert.deepEqual(log, ["a", "b"]);
});

test("disposeThenRethrow collects failures in child order", async () => {
  const log = [];
  const primary = new Error("primary");
  const f1 = new Error("f1");
  const f2 = new Error("f2");
  const error = await rejection(
    disposeThenRethrow(
      [child(log, "a", f1), child(log, "b", f2), child(log, "c")],
      primary,
      "m",
    ),
  );
  assert.deepEqual(error.errors, [primary, f1, f2]);
  assert.deepEqual(log, ["a", "b", "c"]);
});

test("disposeThenRethrow accepts a non-Error primary", async () => {
  assert.equal(await rejection(disposeThenRethrow([], "boom", "m")), "boom");
  const failure = new Error("f");
  const error = await rejection(
    disposeThenRethrow([child([], "a", failure)], "boom", "m"),
  );
  assert.ok(error instanceof AggregateError);
  assert.equal(error.errors[0], "boom");
  assert.equal(error.cause, "boom");
});

test("errorGraph walks errors then cause depth-first in preorder", () => {
  const leaf = new Error("leaf");
  const c1 = new Error("c1", { cause: leaf });
  const c2 = new Error("c2");
  const agg = new AggregateError([c1, "s"], "agg", { cause: c2 });
  assert.deepEqual([...errorGraph(agg)], [agg, c1, leaf, "s", c2]);
});

test("errorGraph terminates on a self-referential cause", () => {
  const e = new Error("e");
  e.cause = e;
  assert.deepEqual([...errorGraph(e)], [e]);
});

test("errorGraph yields a shared value once", () => {
  const shared = new Error("shared");
  const agg = new AggregateError([shared, shared], "d");
  assert.deepEqual([...errorGraph(agg)], [agg, shared]);
});

test("errorGraph follows cause only on Error instances", () => {
  assert.deepEqual([...errorGraph(42)], [42]);
  const plain = { cause: 1 };
  assert.deepEqual([...errorGraph(plain)], [plain]);
});

test("errorGraph yields undefined once", () => {
  assert.deepEqual([...errorGraph(undefined)], [undefined]);
});
