import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import { DataflowNodeError, NodeId } from "dataflow-engine";
import { cancellation, settleAll } from "../src/agent-operations.ts";

const worker = NodeId.create("Worker");

describe("settleAll", () => {
  test("starts every member in order, synchronously", async () => {
    const started: string[] = [];
    const done = settleAll(
      ["a", "b"],
      (member) => {
        started.push(member);
      },
      "Graph failed",
    );
    assert.deepEqual(started, ["a", "b"]);
    await done;
  });

  test("counts a synchronous throw as that member's failure", async () => {
    const started: string[] = [];
    const syncError = new Error("sync x");
    await assert.rejects(
      settleAll(
        ["x", "y", "z"],
        (member) => {
          started.push(member);
          if (member === "x") throw syncError;
          if (member === "y") return Promise.resolve();
          return Promise.resolve().then(() => {
            throw "z";
          });
        },
        "Graph failed",
      ),
      (error) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.message, "Graph failed");
        assert.deepEqual(error.errors, [syncError, "z"]);
        return true;
      },
    );
    assert.deepEqual(started, ["x", "y", "z"]);
  });

  test("reports failures in member order, not settle order", async () => {
    await assert.rejects(
      settleAll(
        [
          { name: "member 1", ms: 20 },
          { name: "member 2", ms: 1 },
        ],
        ({ name, ms }) =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error(name)), ms);
          }),
        "Graph failed",
      ),
      (error) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(
          error.errors.map((failure: Error) => failure.message),
          ["member 1", "member 2"],
        );
        return true;
      },
    );
  });

  test("resolves for an empty member list", async () => {
    await settleAll(
      [],
      () => assert.fail("no member to start"),
      "Graph failed",
    );
  });
});

describe("cancellation", () => {
  const aborted = (reason: unknown) => {
    const controller = new AbortController();
    controller.abort(reason);
    return controller.signal;
  };

  test("returns the error unchanged when the signal is not aborted", () => {
    const error = new Error("boom");
    assert.equal(cancellation(new AbortController().signal, error), error);
  });

  test("returns the reason when the error is the reason", () => {
    const reason = new Error("stop");
    assert.equal(cancellation(aborted(reason), reason), reason);
  });

  test("returns the reason when the error wraps it, at any depth", () => {
    const reason = new Error("stop");
    const signal = aborted(reason);
    const wrapped = new DataflowNodeError(worker, reason);
    assert.equal(cancellation(signal, wrapped), reason);
    assert.equal(
      cancellation(signal, new DataflowNodeError(worker, wrapped)),
      reason,
    );
  });

  test("returns an unrelated error unchanged, even when wrapped", () => {
    const signal = aborted(new Error("stop"));
    const unrelated = new Error("other");
    assert.equal(cancellation(signal, unrelated), unrelated);
    const wrapped = new DataflowNodeError(worker, unrelated);
    assert.equal(cancellation(signal, wrapped), wrapped);
  });
});
