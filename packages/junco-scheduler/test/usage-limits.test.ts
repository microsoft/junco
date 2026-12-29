import { test } from "bun:test";
import assert from "node:assert/strict";
import { NodeId } from "dataflow-engine";
import type { NodeModel } from "../src/scheduler.ts";
import {
  copyUsageLimits,
  type UsageLimitDefinition,
  usageBudgets,
} from "../src/usage-limits.ts";

const node = (name: string): NodeModel => ({
  nodeId: NodeId.create(name),
  modelStrength: 2,
  readEdges: [],
});

const actDef: UsageLimitDefinition = {
  scope: "activation",
  limits: { tools: 3 },
};
const evalDef: UsageLimitDefinition = {
  scope: "evaluation",
  limits: { tools: 2 },
};
const batchDef: UsageLimitDefinition = {
  scope: "batch",
  limits: { tools: 1 },
};

const budgetsOf = (
  entries: NodeModel[],
  evaluation = new Map(),
  name?: string,
) => usageBudgets(entries, evaluation).get(NodeId.create(name ?? "x"));

test("limits merge outermost first, deduplicated by definition identity", () => {
  assert.equal(
    usageBudgets([copyUsageLimits(node("a"), node("a1"))], new Map()).size,
    0,
  );

  const s = copyUsageLimits(node("s"), node("s"), actDef);
  const inherited = budgetsOf([copyUsageLimits(s, node("c"))], undefined, "c");
  assert.equal(inherited?.length, 1);
  assert.equal(inherited?.[0]?.scope, "activation");
  assert.equal(inherited?.[0]?.limits.tools, 3);

  assert.equal(budgetsOf([s], undefined, "s")?.length, 1);
  assert.equal(usageBudgets([node("t")], new Map()).size, 0);

  const outer = budgetsOf([copyUsageLimits(s, node("x"), evalDef)]);
  assert.deepEqual(
    outer?.map((budget) => budget.scope),
    ["evaluation", "activation"],
  );

  assert.equal(
    budgetsOf([copyUsageLimits(s, node("d"), actDef)], undefined, "d")?.length,
    1,
  );

  const equalCopy = budgetsOf(
    [copyUsageLimits(s, node("e"), { ...actDef })],
    undefined,
    "e",
  );
  assert.equal(equalCopy?.length, 2);
  assert.deepEqual(
    equalCopy?.map((budget) => budget.scope),
    ["activation", "activation"],
  );
});

test("the result for a node with definitions is frozen", () => {
  const entry = copyUsageLimits(node("f"), node("f"), actDef);
  assert.ok(Object.isFrozen(budgetsOf([entry], undefined, "f")));
});

test("ledgers are shared per scope: batch per call, evaluation per map, activation never", () => {
  const p = copyUsageLimits(node("p"), node("p"), batchDef);
  const q = copyUsageLimits(node("q"), node("q"), batchDef);
  const first = usageBudgets([p, q], new Map());
  assert.equal(
    first.get(NodeId.create("p"))?.[0],
    first.get(NodeId.create("q"))?.[0],
  );
  const second = usageBudgets([p], new Map());
  assert.notEqual(
    first.get(NodeId.create("p"))?.[0],
    second.get(NodeId.create("p"))?.[0],
  );

  const e = copyUsageLimits(node("e"), node("e"), evalDef);
  const shared = new Map();
  assert.equal(
    usageBudgets([e], shared).get(NodeId.create("e"))?.[0],
    usageBudgets([e], shared).get(NodeId.create("e"))?.[0],
  );
  assert.notEqual(
    usageBudgets([e], new Map()).get(NodeId.create("e"))?.[0],
    usageBudgets([e], new Map()).get(NodeId.create("e"))?.[0],
  );

  const m = copyUsageLimits(node("m"), node("m"), actDef);
  const n = copyUsageLimits(node("n"), node("n"), actDef);
  const activation = usageBudgets([m, n], new Map());
  assert.notEqual(
    activation.get(NodeId.create("m"))?.[0],
    activation.get(NodeId.create("n"))?.[0],
  );
});
