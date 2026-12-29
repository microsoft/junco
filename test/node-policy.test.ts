import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import {
  admitToolCall,
  DataflowDefinitionError,
  Edge,
  EdgeId,
  isUsageLimitError,
  messageInputs,
  type NodeAvailability,
  runWithUsageBudgets,
  TriggerRule,
  triggerInputs,
  UsageBudget,
} from "dataflow-engine";
import { EmptyPolicy, LockPolicy, type ToolCollection } from "junco-tools";
import { Type } from "typebox";
import {
  checkPolicy,
  type Ladder,
  latchControllerFailure,
  nodeInputs,
  nodePolicies,
  resolveRung,
  rethrowControllerFailure,
  unseenValues,
} from "../src/node-policy.ts";

/** What `work` throws, `undefined` included; fails when it returns. */
function thrownBy(work: () => void): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  assert.fail("expected a throw");
}

describe("unseenValues", () => {
  const a = EdgeId.create("a");
  const b = EdgeId.create("b");
  const inbound = () =>
    new Map([
      [a, 1],
      [b, 2],
    ]);

  test("delivers every value on the first read", () => {
    const fresh = unseenValues(inbound(), new Map());
    assert.deepEqual([...fresh.keys()], [a, b]);
    assert.equal(fresh.get(a), 1);
    assert.equal(fresh.has(b), true);
  });

  test("skips values already seen", () => {
    const values = inbound();
    const seen = new Map<typeof a, unknown>();
    unseenValues(values, seen);

    const repeated = unseenValues(values, seen);
    assert.deepEqual([...repeated.keys()], []);
    assert.equal(repeated.get(a), undefined);
    assert.equal(repeated.has(a), false);
  });

  test("delivers a value again once it changes", () => {
    const values = inbound();
    const seen = new Map<typeof a, unknown>();
    unseenValues(values, seen);

    values.set(b, 3);
    const changed = unseenValues(values, seen);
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
    assert.throws(() => {
      // @ts-expect-error a policy must implement toNative
      checkPolicy({}, undefined);
    }, new TypeError("A policy is required"));
  });

  test("rejects a collection opened under another policy", () => {
    const opened = { policy: LockPolicy } satisfies Pick<
      ToolCollection,
      "policy"
    >;
    const collection = opened as ToolCollection;
    assert.throws(
      () => checkPolicy(EmptyPolicy, collection),
      new TypeError("Collection policy does not match the selected policy"),
    );
    assert.doesNotThrow(() => checkPolicy(LockPolicy, collection));
  });
});

describe("latchControllerFailure", () => {
  const live = () => ({ signal: new AbortController().signal });

  test.each([
    ["an error", new Error("x")],
    ["undefined", undefined],
  ])("keeps throwing the first cause: %s", (_, first) => {
    const graph = live();
    assert.equal(
      thrownBy(() => latchControllerFailure(graph, first)),
      first,
    );
    assert.equal(
      thrownBy(() => latchControllerFailure(graph, new Error("x"))),
      first,
    );
    assert.equal(
      thrownBy(() => rethrowControllerFailure(graph)),
      first,
    );
  });

  test("rethrows without latching on an aborted graph", () => {
    const graph = { signal: AbortSignal.abort() };
    const cause = new Error("z");
    assert.equal(
      thrownBy(() => latchControllerFailure(graph, cause)),
      cause,
    );
    assert.doesNotThrow(() => rethrowControllerFailure(graph));
  });

  test("rethrows a definition error without latching", () => {
    const graph = live();
    const cause = new DataflowDefinitionError("bad wiring");
    assert.equal(
      thrownBy(() => latchControllerFailure(graph, cause)),
      cause,
    );
    assert.doesNotThrow(() => rethrowControllerFailure(graph));
  });

  test("rethrows a wrapped usage-limit failure without latching", () => {
    const graph = live();
    const denied = thrownBy(() =>
      runWithUsageBudgets(
        [new UsageBudget("evaluation", { tools: 0 })],
        "n",
        admitToolCall,
      ),
    );
    assert.ok(isUsageLimitError(denied));
    const cause = new Error("wrapped", { cause: denied });
    assert.equal(
      thrownBy(() => latchControllerFailure(graph, cause)),
      cause,
    );
    assert.doesNotThrow(() => rethrowControllerFailure(graph));
  });
});

describe("rethrowControllerFailure", () => {
  const latched = (cause: unknown) => {
    const graph = { signal: new AbortController().signal };
    thrownBy(() => latchControllerFailure(graph, cause));
    return graph;
  };

  test("propagates the child's cause to an unlatched parent", () => {
    const cause = new Error("child");
    const parent = {};
    assert.equal(
      thrownBy(() => rethrowControllerFailure(latched(cause), parent)),
      cause,
    );
    assert.equal(
      thrownBy(() => rethrowControllerFailure(parent)),
      cause,
    );
  });

  test("keeps a parent's earlier cause", () => {
    const cause = new Error("child");
    const earlier = new Error("parent");
    const parent = latched(earlier);
    assert.equal(
      thrownBy(() => rethrowControllerFailure(latched(cause), parent)),
      cause,
    );
    assert.equal(
      thrownBy(() => rethrowControllerFailure(parent)),
      earlier,
    );
  });
});

describe("resolveRung", () => {
  const ladder = {
    smol: { model: "p/s" },
    low: { model: "p/l" },
    med: { model: "p/m", thinking: "high" },
    high: { model: "p/a/b" },
    xhigh: { model: "p/x" },
  } satisfies Ladder;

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
  const schema = Type.String();
  const a = Edge.message("a", schema);
  const b = Edge.message("b", schema);
  const candidate = {
    view: {
      messages: new Map([
        [a.id, ["first", "second"]],
        [b.id, ["third"]],
        [EdgeId.create("empty"), []],
      ]),
      values: new Map(),
    },
    trigger: TriggerRule.when(b),
    continuationOnly: false,
    satisfied: [b.id],
    status: "ready",
  } satisfies NodeAvailability<typeof schema, never>;

  test("reads every nonempty queue for an all-messages body", () => {
    const body = {};
    nodePolicies.set(body, { inputMode: "all-messages" });
    const inputs = nodeInputs(body, candidate);
    assert.deepEqual(inputs, messageInputs(candidate));
    assert.deepEqual([...inputs.keys()], [a.id, b.id]);
  });

  test("uses the trigger plan unless the policy reads all messages", () => {
    const persistent = {};
    nodePolicies.set(persistent, { persistent: true });
    for (const body of [undefined, {}, persistent]) {
      const inputs = nodeInputs(body, candidate);
      assert.deepEqual(inputs, triggerInputs(candidate));
      assert.deepEqual([...inputs.keys()], [b.id]);
    }
  });
});
