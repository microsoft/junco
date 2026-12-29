import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  admitToolCall,
  assertTokenRequestAllowed,
  assertUsageAllowed,
  captureUsageContext,
  chargeTokenUsage,
  DataflowDefinitionError,
  holdsUsageFailure,
  isUsageLimitError,
  runWithUsageBudgets,
  runWithUsageContext,
  UsageBudget,
  type UsageContext,
  type UsageLimitDetails,
  UsageLimitError,
} from "../src/index.ts";

/** The usage failure `work` throws. */
function denial(work: () => void): UsageLimitError {
  try {
    work();
  } catch (error) {
    assert.ok(isUsageLimitError(error));
    return error;
  }
  assert.fail("expected a usage limit failure");
}

test("tool admission is check-then-commit: a denial counts nowhere and reports the attempt", async () => {
  const budget = new UsageBudget("evaluation", { tools: 2 });
  let executed = 0;
  const outcomes = await runWithUsageBudgets([budget], "agent", () =>
    Promise.allSettled(
      [0, 1, 2].map(async () => {
        await Promise.resolve();
        admitToolCall();
        executed++;
      }),
    ),
  );
  assert.equal(executed, 2);
  assert.equal(budget.usedTools, 2);
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
  assert.equal(rejected.length, 1);
  const error = (rejected[0] as PromiseRejectedResult).reason;
  assert.ok(error instanceof UsageLimitError);
  assert.equal(error.code, "JUNCO_USAGE_LIMIT_EXCEEDED");
  const details: UsageLimitDetails = {
    resource: "tools",
    scope: "evaluation",
    limit: 2,
    used: 2,
    requested: 1,
    attempted: 3,
    exceededBy: 1,
    nodePath: ["agent"],
  };
  assert.deepEqual(error.details, details);
  assert.equal(
    error.message,
    'Usage limit hit: resource=tools scope=evaluation node=["agent"] limit=2 used=2 requested=1 attempted=3 exceededBy=1',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(error)), {
    code: "JUNCO_USAGE_LIMIT_EXCEEDED",
    message: error.message,
    ...details,
  });
  // Latched: the next admission fails with the first error, still counting nothing.
  assert.equal(
    denial(() => runWithUsageBudgets([budget], "agent", admitToolCall)),
    error,
  );
  assert.equal(budget.usedTools, 2);
});

test("a nested denial leaves its ancestors uncounted and unpoisoned", () => {
  const outer = new UsageBudget("evaluation", { tools: 5 });
  const inner = new UsageBudget("activation", { tools: 0 });
  runWithUsageBudgets([outer], "graph", () => {
    const error = denial(() =>
      runWithUsageBudgets([inner], "child", admitToolCall),
    );
    assert.deepEqual(error.details.nodePath, ["graph", "child"]);
    assert.equal(error.details.scope, "activation");
    assert.equal(outer.usedTools, 0);
    assert.equal(outer.failure, undefined);
    assert.equal(inner.failure, error);
    admitToolCall();
  });
  assert.equal(outer.usedTools, 1);
  assert.equal(inner.usedTools, 0);
});

test("committed tokens count in every ledger; each newly overrun ledger latches its first hit", () => {
  const outer = new UsageBudget("evaluation", { tokens: 10 });
  const inner = new UsageBudget("activation", { tokens: 8 });
  runWithUsageBudgets([outer], "a", () =>
    runWithUsageBudgets([inner], "b", () => {
      chargeTokenUsage(6);
      const error = denial(() => chargeTokenUsage(5));
      // Outermost failure first.
      assert.equal(error, outer.failure);
      assert.deepEqual(
        { ...error.details },
        {
          resource: "tokens",
          scope: "evaluation",
          limit: 10,
          used: 6,
          requested: 5,
          attempted: 11,
          exceededBy: 1,
          nodePath: ["a", "b"],
        },
      );
      assert.ok(isUsageLimitError(inner.failure));
      assert.equal(inner.failure.details.exceededBy, 3);
      const first = inner.failure;
      // Already-admitted work keeps counting; the diagnostics stay the first hit.
      assert.equal(
        denial(() => chargeTokenUsage(4)),
        error,
      );
      assert.equal(outer.usedTokens, 15);
      assert.equal(inner.usedTokens, 15);
      assert.equal(inner.failure, first);
    }),
  );
});

test("an exactly exhausted token cap admits the response but not the next request; zero denies the first", () => {
  const budget = new UsageBudget("batch", { tokens: 10, tools: 1 });
  runWithUsageBudgets([budget], "n", () => {
    assertTokenRequestAllowed();
    chargeTokenUsage(10);
    admitToolCall();
    // An exhausted tool cap never blocks a final model response.
    assert.equal(budget.failure, undefined);
    const error = denial(() => assertTokenRequestAllowed());
    assert.equal(error.details.requested, 0);
    assert.equal(error.details.attempted, 10);
    assert.equal(error.details.exceededBy, 0);
  });
  const zero = new UsageBudget("evaluation", { tokens: 0 });
  runWithUsageBudgets([zero], "n", () =>
    denial(() => assertTokenRequestAllowed()),
  );
  assert.equal(zero.usedTokens, 0);
});

test("an explicit empty context masks an enclosing exhausted one", () => {
  const spent = new UsageBudget("evaluation", { tools: 0, tokens: 0 });
  runWithUsageBudgets([spent], "n", () => {
    denial(admitToolCall);
    runWithUsageContext(undefined, () => {
      assert.equal(captureUsageContext(), undefined);
      admitToolCall();
      assertTokenRequestAllowed();
      assertUsageAllowed();
      chargeTokenUsage(100);
    });
  });
  assert.equal(spent.usedTools, 0);
  assert.equal(spent.usedTokens, 0);
});

test("invalid limits and usage never raise available quota", () => {
  for (const limits of [
    {},
    { tools: -1 },
    { tools: 1.5 },
    { tokens: Number.NaN },
    { tokens: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.throws(
      () => new UsageBudget("evaluation", limits),
      DataflowDefinitionError,
    );
  assert.throws(
    () => new UsageBudget("global" as "evaluation", { tools: 1 }),
    DataflowDefinitionError,
  );
  const limits: { tools?: number } = { tools: 1 };
  const budget = new UsageBudget("evaluation", limits);
  limits.tools = 5;
  assert.deepEqual(budget.limits, { tools: 1 });

  const tokens = new UsageBudget("evaluation", { tokens: 10 });
  runWithUsageBudgets([tokens], "n", () => {
    chargeTokenUsage(4);
    assert.throws(() => chargeTokenUsage(-3), DataflowDefinitionError);
    assert.equal(tokens.usedTokens, 4);
    assert.ok(tokens.failure instanceof DataflowDefinitionError);
    assert.throws(() => assertTokenRequestAllowed(), DataflowDefinitionError);
  });
  // Without a token budget, provider usage is not inspected.
  runWithUsageBudgets([budget], "n", () => chargeTokenUsage(Number.NaN));
});

const none: UsageContext = { budgets: [], nodePath: [] };

const toolDenial = (): UsageLimitError =>
  denial(() =>
    runWithUsageBudgets(
      [new UsageBudget("evaluation", { tools: 0 })],
      "n",
      admitToolCall,
    ),
  );

/** A context whose budget latched `failure`, which is not a usage limit. */
function latchedContext(): {
  context: UsageContext;
  failure: DataflowDefinitionError;
} {
  const budget = new UsageBudget("evaluation", { tokens: 10 });
  const context = { budgets: [budget], nodePath: ["n"] };
  assert.throws(() => chargeTokenUsage(-1, context), DataflowDefinitionError);
  const { failure } = budget;
  assert.ok(failure instanceof DataflowDefinitionError);
  return { context, failure };
}

test("holdsUsageFailure matches a usage failure by code, never by message text", () => {
  const usage = toolDenial();
  assert.equal(holdsUsageFailure(usage, none), true);
  assert.equal(
    holdsUsageFailure(
      Object.assign(new Error("other text"), { code: usage.code }),
      none,
    ),
    true,
  );
  assert.equal(holdsUsageFailure(new Error(usage.message), none), false);
});

test("holdsUsageFailure rejects a primitive", () => {
  assert.equal(holdsUsageFailure("plain", none), false);
});

test("holdsUsageFailure finds a usage failure behind a cause or an AggregateError", () => {
  const usage = toolDenial();
  assert.equal(
    holdsUsageFailure(new Error("outer", { cause: usage }), none),
    true,
  );
  assert.equal(
    holdsUsageFailure(new AggregateError([new Error("a"), usage]), none),
    true,
  );
});

test("holdsUsageFailure terminates on a cause cycle and still finds a usage failure beyond it", () => {
  const first = new Error("first");
  const second = new Error("second", { cause: first });
  first.cause = second;
  assert.equal(holdsUsageFailure(first, none), false);
  // The last member is visited first, so the cycle precedes the usage failure.
  assert.equal(
    holdsUsageFailure(new AggregateError([toolDenial(), first]), none),
    true,
  );
});

test("holdsUsageFailure does not match an undefined member against an unlatched budget", () => {
  const unlatched: UsageContext = {
    budgets: [new UsageBudget("evaluation", { tokens: 1 })],
    nodePath: [],
  };
  assert.equal(
    holdsUsageFailure(new AggregateError([undefined]), unlatched),
    false,
  );
  assert.equal(
    holdsUsageFailure(new AggregateError([toolDenial(), undefined]), unlatched),
    true,
  );
});

test("holdsUsageFailure matches a latched failure by identity, only with its own budget", () => {
  const { context, failure } = latchedContext();
  assert.equal(holdsUsageFailure(failure, context), true);
  assert.equal(holdsUsageFailure(failure, none), false);
  assert.equal(
    holdsUsageFailure(new Error("wrapped", { cause: failure }), context),
    true,
  );
  assert.equal(
    holdsUsageFailure(new DataflowDefinitionError(failure.message), context),
    false,
  );
});

test("holdsUsageFailure defaults to the ambient context's budgets", () => {
  const { context, failure } = latchedContext();
  const unlatched: UsageContext = {
    budgets: [new UsageBudget("batch", { tokens: 1 })],
    nodePath: [],
  };
  assert.equal(
    runWithUsageContext(context, () => holdsUsageFailure(failure)),
    true,
  );
  assert.equal(
    runWithUsageContext(unlatched, () => holdsUsageFailure(failure)),
    false,
  );
});
