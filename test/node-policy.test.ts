import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import {
  EdgeId,
  type Message,
  messageInputs,
  type NodeAvailability,
  triggerInputs,
} from "dataflow-engine";
import type { TSchema } from "typebox";
import {
  checkPolicy,
  latchControllerFailure,
  nodeInputs,
  nodePolicies,
  resolveRung,
  unseenValues,
} from "../src/node-policy.ts";

describe("unseenValues", () => {
  const a = EdgeId.create("a");
  const b = EdgeId.create("b");
  const lookup = (values: Map<typeof a, number>) => ({
    get: (id: typeof a) => values.get(id),
    has: (id: typeof a) => values.has(id),
    keys: () => values.keys(),
  });

  test("returns only fresh values", () => {
    const values = new Map([
      [a, 1],
      [b, 2],
    ]);
    const seen = new Map<typeof a, unknown>();
    const fresh = unseenValues(lookup(values), seen);
    assert.deepEqual([...fresh.keys()], [a, b]);
    assert.equal(fresh.get(a), 1);
    assert.equal(fresh.has(b), true);

    assert.deepEqual([...unseenValues(lookup(values), seen).keys()], []);

    values.set(a, 1);
    values.set(b, 3);
    const changed = unseenValues(lookup(values), seen);
    assert.deepEqual([...changed.keys()], [b]);
    assert.equal(changed.get(b), 3);
    assert.equal(changed.has(a), false);
  });
});

describe("checkPolicy", () => {
  test("rejects a missing policy", () => {
    assert.throws(
      () => checkPolicy(undefined, undefined),
      new TypeError("A policy is required"),
    );
    assert.throws(
      () => checkPolicy({} as never, undefined),
      new TypeError("A policy is required"),
    );
  });

  test("rejects a collection opened under another policy", () => {
    const p1 = { toNative() {} } as never;
    const p2 = { toNative() {} } as never;
    const collection = { policy: p1 } as never;
    assert.throws(
      () => checkPolicy(p2, collection),
      new TypeError("Collection policy does not match the selected policy"),
    );
    assert.doesNotThrow(() => checkPolicy(p1, collection));
  });
});

describe("latchControllerFailure", () => {
  test("rethrows the first cause for the same graph", () => {
    const graph = { signal: new AbortController().signal };
    const first = new Error("x");
    assert.throws(() => latchControllerFailure(graph, first), first);
    assert.throws(() => latchControllerFailure(graph, new Error("y")), first);
  });

  test("rethrows the cause unchanged when the signal is aborted", () => {
    const controller = new AbortController();
    const graph = { signal: controller.signal };
    controller.abort();
    const cause = new Error("z");
    assert.throws(() => latchControllerFailure(graph, cause), cause);

    const live = { signal: new AbortController().signal };
    const first = new Error("x");
    assert.throws(() => latchControllerFailure(live, first), first);
  });
});

describe("resolveRung", () => {
  const rung = (model: string, thinking?: "high") =>
    thinking === undefined ? { model } : { model, thinking };
  const ladder = {
    smol: rung("p/s"),
    low: rung("p/l"),
    med: rung("p/m", "high"),
    high: rung("p/a/b"),
    xhigh: rung("p/x"),
  } as never;

  test("maps a strength to its rung", () => {
    assert.deepEqual(resolveRung(ladder, 2), {
      provider: "p",
      modelId: "m",
      thinking: "high",
    });
    assert.equal(resolveRung(ladder, 0).thinking, "off");
  });

  test("keeps slashes in the model id", () => {
    assert.deepEqual(resolveRung(ladder, 3), {
      provider: "p",
      modelId: "a/b",
      thinking: "off",
    });
  });
});

describe("nodeInputs", () => {
  const a = EdgeId.create("a");
  const b = EdgeId.create("b");
  const messages = new Map<typeof a, readonly Message<TSchema>[]>([
    [a, [{} as Message<TSchema>]],
    [b, []],
  ]);
  const candidate = {
    view: {
      messages: {
        get: (id: typeof a) => messages.get(id),
        has: (id: typeof a) => messages.has(id),
        keys: () => messages.keys(),
      },
    },
    trigger: { kind: "all", rule: [b] },
    continuationOnly: false,
    satisfied: [b],
    status: "ready",
  } as unknown as NodeAvailability<TSchema, unknown>;

  test("reads every nonempty queue for an all-messages body", () => {
    const body = {};
    nodePolicies.set(body, { inputMode: "all-messages" });
    const inputs = nodeInputs(body, candidate);
    assert.deepEqual(inputs, messageInputs(candidate));
    assert.deepEqual([...inputs.keys()], [a]);
  });

  test("uses the trigger plan for a body without a policy", () => {
    const inputs = nodeInputs({}, candidate);
    assert.deepEqual(inputs, triggerInputs(candidate));
    assert.deepEqual([...inputs.keys()], [b]);
    assert.deepEqual(nodeInputs(undefined, candidate), inputs);
  });
});
