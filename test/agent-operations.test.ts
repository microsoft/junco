import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import { DataflowNodeError, NodeId } from "dataflow-engine";
import { cancellation, settleAll } from "../src/agent-operations.ts";

describe("settleAll", () => {
  test("starts every member synchronously in order", async () => {
    const started: string[] = [];
    const operation = settleAll(
      ["a", "b"],
      (member) => {
        started.push(member);
        return Promise.resolve();
      },
      "Graph failed",
    );

    assert.deepEqual(started, ["a", "b"]);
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
    const settled: number[] = [];
    const failures = [new Error("member 1"), new Error("member 2")];
    const operation = settleAll(
      [1, 2],
      (member) =>
        new Promise((_, reject) => {
          setTimeout(
            () => {
              settled.push(member);
              reject(failures[member - 1]);
            },
            member === 1 ? 20 : 1,
          );
        }),
      "Graph failed",
    );

    await assert.rejects(operation, (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(settled, [2, 1]);
      assert.deepEqual(
        error.errors.map((failure: Error) => failure.message),
        ["member 1", "member 2"],
      );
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

  test("preserves the error when the signal is not aborted", () => {
    const controller = new AbortController();
    const error = new Error("failure");
    const wrapped = new DataflowNodeError(worker, error);

    for (const failure of [error, wrapped])
      assert.equal(cancellation(controller.signal, failure), failure);
  });

  test("returns the abort reason when it is the error", () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);

    assert.equal(
      cancellation(controller.signal, reason),
      controller.signal.reason,
    );
  });

  test("unwraps the abort reason from one or two node errors", () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);
    const wrapped = new DataflowNodeError(worker, reason);
    const nested = new DataflowNodeError(worker, wrapped);

    for (const error of [wrapped, nested])
      assert.equal(
        cancellation(controller.signal, error),
        controller.signal.reason,
      );
  });

  test("preserves unrelated errors and their node wrappers after abort", () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const error = new Error("cancelled");
    const wrapped = new DataflowNodeError(worker, error);

    for (const failure of [error, wrapped])
      assert.equal(cancellation(controller.signal, failure), failure);
  });
});
