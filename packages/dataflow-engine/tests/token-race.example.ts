import { test } from "bun:test";
import assert from "node:assert/strict";
import { context } from "junco-scheduler";
import { Type } from "typebox";
import {
  runTokenRace,
  tokenRaceScheduler,
} from "../examples/resource-scenarios.ts";
import { ExampleTracer } from "../examples/tracing.ts";
import { DataflowGraph, NodeId, TriggerRule, UNBOUNDED } from "../src/index.ts";

const schema = Type.String();

test("cookbook: the cheapest token racer wins and losers never start", async () => {
  const tracers = ExampleTracer.create("cookbook/token-race");
  const { winner, waves, started, completedRacers } =
    await runTokenRace(tracers);
  assert.equal(winner, "R2");
  assert.deepEqual(waves, [["R2"], ["join"], ["join"], ["R2"]]);
  assert.deepEqual(started, ["R2"]);
  assert.deepEqual(completedRacers, ["R2"]);
});

test.each([
  { names: ["unknown"], offender: "unknown" },
  { names: ["constructor"], offender: "constructor" },
  { names: ["R2", "toString"], offender: "toString" },
])(
  "token race policy rejects $names before any body starts",
  async ({ names, offender }) => {
    const graph = new DataflowGraph<void, typeof schema, string, never>(
      UNBOUNDED,
      UNBOUNDED,
    );
    const started: string[] = [];
    for (const name of names)
      graph.addNode({
        id: NodeId.create(name),
        state: undefined,
        trigger: TriggerRule.always(),
        step: async function* () {
          started.push(name);
          yield [];
          return name;
        },
      });
    await assert.rejects(
      context({ graph, scheduler: tokenRaceScheduler }).step(),
      { message: `no token estimate for ${offender}` },
    );
    assert.deepEqual(started, []);
  },
);
