import { test } from "bun:test";
import assert from "node:assert/strict";
import { NodeId, type NodeIdType, type UsageBudget } from "dataflow-engine";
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

/** The budgets of `entry` selected alone, outermost first. */
function budgetsOf(entry: NodeModel): readonly UsageBudget[] {
  const budgets = usageBudgets([entry], new Map()).get(entry.nodeId);
  assert.ok(budgets, `no budgets for ${entry.nodeId}`);
  return budgets;
}

/** The outermost budget `map` holds for `entry`. */
function ledger(
  map: ReadonlyMap<NodeIdType, readonly UsageBudget[]>,
  entry: NodeModel,
): UsageBudget {
  const budget = map.get(entry.nodeId)?.[0];
  assert.ok(budget, `no ledger for ${entry.nodeId}`);
  return budget;
}

const scopesOf = (entry: NodeModel) =>
  budgetsOf(entry).map((budget) => budget.scope);

test("entries without definitions, bare or copied, get no budgets", () => {
  const copied = copyUsageLimits(node("a"), node("a1"));
  assert.equal(usageBudgets([node("t"), copied], new Map()).size, 0);
});

test("a copy inherits its source's limits without an outer definition", () => {
  const source = copyUsageLimits(node("s"), node("s"), actDef);
  const inherited = budgetsOf(copyUsageLimits(source, node("c")));
  assert.equal(inherited.length, 1);
  assert.equal(inherited[0]?.scope, "activation");
  assert.equal(inherited[0]?.limits.tools, 3);
});

test("an outer limit comes first on the copy and leaves the source unchanged", () => {
  const source = copyUsageLimits(node("s"), node("s"), actDef);
  const copy = copyUsageLimits(source, node("x"), evalDef);
  assert.deepEqual(scopesOf(copy), ["evaluation", "activation"]);
  assert.deepEqual(scopesOf(source), ["activation"]);
});

test("limits are deduplicated by definition identity, not equality", () => {
  const source = copyUsageLimits(node("s"), node("s"), actDef);
  const same = copyUsageLimits(source, node("d"), actDef);
  assert.deepEqual(scopesOf(same), ["activation"]);
  const equal = copyUsageLimits(source, node("e"), { ...actDef });
  assert.deepEqual(scopesOf(equal), ["activation", "activation"]);
});

test("the budgets of a node with definitions are frozen", () => {
  const budgets = budgetsOf(copyUsageLimits(node("f"), node("f"), actDef));
  assert.equal(budgets.length, 1);
  assert.ok(Object.isFrozen(budgets));
});

test("a batch ledger is shared between nodes of one call only", () => {
  const p = copyUsageLimits(node("p"), node("p"), batchDef);
  const q = copyUsageLimits(node("q"), node("q"), batchDef);
  const evaluation = new Map<UsageLimitDefinition, UsageBudget>();
  const first = usageBudgets([p, q], evaluation);
  assert.equal(ledger(first, p), ledger(first, q));
  const second = usageBudgets([p], evaluation);
  assert.notEqual(ledger(first, p), ledger(second, p));
});

test("an evaluation ledger is shared between calls using the same map only", () => {
  const e = copyUsageLimits(node("e"), node("e"), evalDef);
  const shared = new Map<UsageLimitDefinition, UsageBudget>();
  const first = ledger(usageBudgets([e], shared), e);
  assert.equal(ledger(usageBudgets([e], shared), e), first);
  assert.notEqual(ledger(usageBudgets([e], new Map()), e), first);
});

test("activation ledgers are distinct between nodes of one call", () => {
  const m = copyUsageLimits(node("m"), node("m"), actDef);
  const n = copyUsageLimits(node("n"), node("n"), actDef);
  const activation = usageBudgets([m, n], new Map());
  assert.notEqual(ledger(activation, m), ledger(activation, n));
});
