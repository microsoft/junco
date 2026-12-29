import { expect, test } from "bun:test";
import {
  chargeTokenUsage,
  DataflowDefinitionError,
  UsageBudget,
  type UsageContext,
  UsageLimitError,
} from "dataflow-engine";
import { usageFailureIn } from "../src/junco-agent.ts";

const limit = new UsageLimitError({
  resource: "tokens",
  scope: "evaluation",
  limit: 1,
  used: 1,
  requested: 1,
  attempted: 2,
  exceededBy: 1,
  nodePath: ["n"],
});

const context = (...budgets: UsageBudget[]): UsageContext => ({
  budgets,
  nodePath: ["n"],
});

test("finds a UsageLimitError on the error itself", () => {
  expect(usageFailureIn(limit, undefined)).toBe(limit);
});

test("finds a UsageLimitError on the cause chain", () => {
  expect(usageFailureIn(new Error("outer", { cause: limit }), undefined)).toBe(
    limit,
  );
});

test("finds a UsageLimitError inside an AggregateError", () => {
  expect(
    usageFailureIn(new AggregateError([new Error("a"), limit]), undefined),
  ).toBe(limit);
});

test("finds a UsageLimitError behind an undefined AggregateError member", () => {
  expect(
    usageFailureIn(
      new AggregateError([undefined, limit]),
      context(new UsageBudget("evaluation", { tokens: 1 })),
    ),
  ).toBe(limit);
});

test("finds a latched non-limit failure only through its own budget", () => {
  const budget = new UsageBudget("evaluation", { tokens: 1 });
  const owner = context(budget);
  let latched: unknown;
  try {
    chargeTokenUsage(-1, owner);
  } catch (error) {
    latched = error;
  }
  expect(latched).toBeInstanceOf(DataflowDefinitionError);
  expect(latched).toBe(budget.failure);
  const error = new Error("x", { cause: latched });

  expect(usageFailureIn(error, owner)).toBe(latched);
  expect(usageFailureIn(error, undefined)).toBeUndefined();
  expect(
    usageFailureIn(
      error,
      context(new UsageBudget("evaluation", { tokens: 1 })),
    ),
  ).toBeUndefined();
});

test("returns undefined for unrelated errors", () => {
  const ctx = context(new UsageBudget("evaluation", { tokens: 1 }));
  expect(usageFailureIn(new Error("plain"), ctx)).toBeUndefined();
  expect(usageFailureIn(undefined, ctx)).toBeUndefined();
});
