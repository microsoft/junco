import { test } from "bun:test";
import assert from "node:assert/strict";
import { checkRequest } from "../src/std/schedules/optimizer.ts";

function baseRequest(overrides: Record<string, unknown> = {}) {
  return {
    target: {
      yaml: "workflow.yml",
      ts: "workflow.ts",
      cwd: ".",
      argv: ["bun", "run", "workflow.ts"],
    },
    sessionDir: "session",
    workloadId: "workload",
    objective: {
      metric: {
        kind: "probe",
        node: "",
        edgeId: "score",
        reduce: "single",
      },
      direction: "minimize",
    },
    constraints: [
      {
        metric: {
          kind: "probe",
          node: "",
          edgeId: "quality",
          reduce: "single",
        },
        op: ">=",
        threshold: 0.9,
      },
    ],
    repeats: 3,
    stop: { improvement: { kind: "relative", value: 0.2 } },
    axes: ["scheduler", "ladder", "limits"],
    allowedModels: [{ model: "provider/model", thinking: "low" }],
    limitBounds: { tokens: 20000 },
    ...overrides,
  };
}

test("checkRequest accepts a valid request", () => {
  assert.doesNotThrow(() => checkRequest(baseRequest()));
});

test("checkRequest rejects axes out of canonical order", () => {
  assert.throws(
    () => checkRequest(baseRequest({ axes: ["ladder", "scheduler"] })),
    {
      name: "TypeError",
      message: "axes must be unique, in scheduler, ladder, limits order",
    },
  );
});

test("checkRequest rejects duplicate axes through its schema", () => {
  assert.throws(
    () => checkRequest(baseRequest({ axes: ["scheduler", "scheduler"] })),
    { name: "TypeError", message: /^invalid optimization request at \/axes/ },
  );
});

test.each(["/a", "a/", "a//b"])(
  "checkRequest rejects the empty segment of probe node path %s",
  (node) => {
    const objective = baseRequest();
    objective.objective.metric.node = node;
    const constraint = baseRequest();
    constraint.constraints[0].metric.node = node;
    for (const request of [objective, constraint])
      assert.throws(() => checkRequest(request), {
        name: "TypeError",
        message: `probe node path "${node}" has an empty segment`,
      });
  },
);

test("checkRequest requires allowedModels only for the ladder axis", () => {
  assert.throws(() => checkRequest(baseRequest({ allowedModels: [] })), {
    name: "TypeError",
    message: "the ladder axis requires allowedModels",
  });
  assert.doesNotThrow(() =>
    checkRequest(baseRequest({ allowedModels: [], axes: ["limits"] })),
  );
});
