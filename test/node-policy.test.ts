import { test } from "bun:test";
import assert from "node:assert/strict";
import { EdgeId, messageInputs, triggerInputs } from "dataflow-engine";
import {
  checkPolicy,
  type Ladder,
  latchControllerFailure,
  nodeInputs,
  nodePolicies,
  resolveRung,
  unseenValues,
} from "../src/node-policy.ts";

test("unseenValues returns only fresh values", () => {
  const a = EdgeId.create("a");
  const b = EdgeId.create("b");
  const values = new Map<EdgeId, number>([
    [a, 1],
    [b, 2],
  ]);
  const seen = new Map<EdgeId, unknown>();

  const first = unseenValues(values, seen);
  assert.deepEqual([...first.keys()], [a, b]);
  assert.equal(first.get(a), 1);
  assert.equal(first.has(b), true);

  assert.deepEqual([...unseenValues(values, seen).keys()], []);

  values.set(a, 1);
  values.set(b, 3);
  const changed = unseenValues(values, seen);
  assert.deepEqual([...changed.keys()], [b]);
  assert.equal(changed.get(b), 3);
  assert.equal(changed.has(a), false);
});

test("checkPolicy rejects a missing policy", () => {
  for (const policy of [undefined, {}]) {
    assert.throws(
      () => checkPolicy(policy as never, undefined),
      new TypeError("A policy is required"),
    );
  }
});

test("checkPolicy rejects a collection opened under another policy", () => {
  const p1 = { toNative() {} };
  const p2 = { toNative() {} };
  const collection = { policy: p1 };
  assert.throws(
    () => checkPolicy(p2 as never, collection as never),
    new TypeError("Collection policy does not match the selected policy"),
  );
  assert.doesNotThrow(() => checkPolicy(p1 as never, collection as never));
});

test("latchControllerFailure rethrows the first cause for the same graph", () => {
  const graph = { signal: new AbortController().signal };
  const x = new Error("x");
  assert.throws(() => latchControllerFailure(graph, x), x);
  assert.throws(() => latchControllerFailure(graph, new Error("y")), x);
});

test("latchControllerFailure rethrows an aborted cause without latching it", () => {
  const controller = new AbortController();
  const graph = { signal: controller.signal };
  controller.abort();
  const z = new Error("z");
  assert.throws(() => latchControllerFailure(graph, z), z);

  const live = { signal: new AbortController().signal };
  const x = new Error("x");
  assert.throws(() => latchControllerFailure(live, x), x);
});

test("resolveRung maps a strength to its rung", () => {
  const rung = (model: string, thinking?: "high") =>
    thinking === undefined ? { model } : { model, thinking };
  const ladder = {
    smol: rung("p/smol"),
    low: rung("p/a/b"),
    med: rung("p/m", "high"),
    high: rung("p/m"),
    xhigh: rung("p/m"),
  } as Ladder;

  assert.deepEqual(resolveRung(ladder, 2), {
    provider: "p",
    modelId: "m",
    thinking: "high",
  });
  assert.equal(resolveRung(ladder, 0).thinking, "off");
  assert.deepEqual(resolveRung(ladder, 1), {
    provider: "p",
    modelId: "a/b",
    thinking: "off",
  });
});

test("nodeInputs reads by the body's input mode", () => {
  const a = EdgeId.create("a");
  const b = EdgeId.create("b");
  const candidate = {
    view: {
      messages: new Map([
        [a, [{}]],
        [b, [{}]],
      ]),
    },
    trigger: { kind: "any", rule: [a, b] },
    continuationOnly: false,
    satisfied: [b],
    status: "ready",
  } as never;

  const allMessages = {};
  nodePolicies.set(allMessages, { inputMode: "all-messages" });
  assert.deepEqual(
    nodeInputs(allMessages, candidate),
    messageInputs(candidate),
  );
  assert.deepEqual([...nodeInputs(allMessages, candidate).keys()], [a, b]);

  for (const body of [{}, undefined]) {
    assert.deepEqual(nodeInputs(body, candidate), triggerInputs(candidate));
  }
  assert.deepEqual([...nodeInputs({}, candidate).keys()], [b]);
});
