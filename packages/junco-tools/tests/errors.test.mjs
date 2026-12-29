import assert from "node:assert/strict";
import test from "node:test";
import { disposeThenRethrow, errorGraph } from "../ts/errors.ts";

/** A child whose `return()` rejects with the given failure, which may be `undefined`. */
function child(log, name, ...failures) {
  return {
    async return() {
      log.push(name);
      if (failures.length > 0) throw failures[0];
    },
  };
}

test("disposeThenRethrow calls return() on each child once in order, then rethrows primary", async () => {
  for (const [primary, names] of [
    [new Error("primary"), []],
    ["boom", []],
    [new Error("primary"), ["a", "b"]],
  ]) {
    const log = [];
    await assert.rejects(
      disposeThenRethrow(
        names.map((name) => child(log, name)),
        primary,
        "m",
      ),
      (error) => {
        assert.equal(error, primary);
        return true;
      },
    );
    assert.deepEqual(log, names);
  }
});

test("disposeThenRethrow aggregates failures in child order and still disposes later children", async () => {
  const primary = new Error("primary");
  for (const [thrown, failures] of [
    [primary, [new Error("f1")]],
    [primary, [new Error("f1"), new Error("f2")]],
    ["boom", [undefined]],
    ["boom", [null]],
    ["boom", [0]],
  ]) {
    const log = [];
    const failing = failures.map((failure, i) => child(log, `f${i}`, failure));
    await assert.rejects(
      disposeThenRethrow(
        [...failing, child(log, "last")],
        thrown,
        "disposal failed",
      ),
      (error) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.message, "disposal failed");
        assert.equal(error.cause, thrown);
        const expected = [thrown, ...failures];
        assert.equal(error.errors.length, expected.length);
        for (const [i, value] of expected.entries())
          assert.equal(error.errors[i], value);
        return true;
      },
    );
    assert.deepEqual(log, [...failures.map((_, i) => `f${i}`), "last"]);
  }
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

test("errorGraph yields only the original value for a non-Error", () => {
  for (const value of [42, undefined, { cause: 1 }]) {
    const visited = [...errorGraph(value)];
    assert.equal(visited.length, 1);
    assert.equal(visited[0], value);
  }
});
