import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import { DataflowNodeError, NodeId } from "dataflow-engine";
import { cancellation, settleAll } from "../src/agent-operations.ts";

describe("settleAll", () => {
  test("resolves only after every member completes", async () => {
    const gate = Promise.withResolvers<void>();
    let settled = false;
    const operation = settleAll(
      [gate.promise, undefined],
      (member) => member,
      "Graph failed",
    ).then(() => {
      settled = true;
    });

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    gate.resolve();
    await operation;
  });

  test("settles every member after synchronous and asynchronous failures", async () => {
    const started: string[] = [];
    const syncError = new Error("sync x");
    const operation = settleAll(
      ["x", "y", "z"],
      (member) => {
        started.push(member);
        if (member === "x") throw syncError;
        if (member === "z")
          return Promise.resolve().then(() => Promise.reject("z"));
        return Promise.resolve();
      },
      "Graph failed",
    );

    assert.deepEqual(started, ["x", "y", "z"]);
    await assert.rejects(operation, (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.message, "Graph failed");
      assert.equal(error.errors.length, 2);
      assert.equal(error.errors[0], syncError);
      assert.equal(error.errors[1], "z");
      return true;
    });
  });

  test("reports failures in member order rather than settlement order", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const firstError = new Error("member 1");
    const secondError = new Error("member 2");
    const operation = settleAll(
      [first, second],
      (gate) => gate.promise,
      "Graph failed",
    );
    second.reject(secondError);
    first.reject(firstError);

    await assert.rejects(operation, (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      assert.equal(error.errors[0], firstError);
      assert.equal(error.errors[1], secondError);
      return true;
    });
  });

  test("resolves for an empty member list without calling the request", async () => {
    await settleAll(
      [],
      () => assert.fail("No member should be requested"),
      "Graph failed",
    );
  });
});

describe("cancellation", () => {
  const worker = NodeId.create("Worker");

  test("returns the abort reason through zero, one or two node errors", () => {
    const reason = new Error("cancelled");
    const signal = AbortSignal.abort(reason);
    const wrapped = new DataflowNodeError(worker, reason);
    const nested = new DataflowNodeError(worker, wrapped);

    for (const error of [reason, wrapped, nested])
      assert.equal(cancellation(signal, error), reason);
  });

  test.each([
    ["a live", new AbortController().signal],
    ["an aborted", AbortSignal.abort(new Error("cancelled"))],
  ])(
    "preserves unrelated errors and their node wrappers under %s signal",
    (_, signal) => {
      const error = new Error("cancelled");
      const wrapped = new DataflowNodeError(worker, error);

      for (const failure of [error, wrapped])
        assert.equal(cancellation(signal, failure), failure);
    },
  );

  test("preserves a node error caused by undefined under a live signal", () => {
    const wrapped = new DataflowNodeError(worker, undefined);
    assert.equal(cancellation(new AbortController().signal, wrapped), wrapped);
  });
});
