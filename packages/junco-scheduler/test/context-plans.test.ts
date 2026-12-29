import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  DataflowGraph,
  Edge,
  EmitOnce,
  from,
  Message,
  StepNode,
  TriggerRule,
  triggerInputs,
  UNBOUNDED,
} from "dataflow-engine";
import { Type } from "typebox";
import { context, drain, parallel, reads, select } from "../src/index.ts";

const StringSchema = Type.String();

test("snapshot plans choose message edges but selected reads consume the whole queue", async () => {
  const graph = new DataflowGraph<void, typeof StringSchema, string, never>(
    UNBOUNDED,
    UNBOUNDED,
  );
  const edge = Edge.message<typeof StringSchema, string>("in", StringSchema);
  const source = graph.addNode(
    new EmitOnce<void, typeof StringSchema, string>(
      () => ["a", "b", "c"].map((s) => Message.create(edge, s)),
      "done",
      { state: undefined, trigger: TriggerRule.always() },
    ),
  );
  const consumed: string[][] = [];
  const sink = graph.addNode(
    new StepNode<void, typeof StringSchema, string>(
      (_state, view) => {
        consumed.push([...from(view, edge)]);
        return [];
      },
      { state: undefined, trigger: TriggerRule.when(edge) },
    ),
  );
  graph.addEdge(source, sink, edge);
  const predicted: number[] = [];
  await context({
    graph,
    readInputs: (id, candidate) =>
      id === sink && candidate.status === "running"
        ? new Map([[edge.id, 2]])
        : triggerInputs(candidate),
    scheduler: (snapshot) => {
      if (
        snapshot.available.has(sink) &&
        snapshot.nodes.get(sink)!.status === "running"
      ) {
        const queue = snapshot.inputs.get(sink)!.messages.get(edge.id)!;
        const plan = snapshot.plans.get(sink)!.get(edge.id);
        assert.equal(plan, 2);
        predicted.push(Math.min(plan as number, queue.length));
      }
      return { selected: select(snapshot, snapshot.available) };
    },
  }).run();
  assert.deepEqual(predicted, [2]);
  assert.deepEqual(consumed, [["a", "b", "c"]]);
});

test("reads can run a node without popping any of its queued messages", async () => {
  const graph = new DataflowGraph<void, typeof StringSchema, string, never>(
    UNBOUNDED,
    UNBOUNDED,
  );
  const edge = Edge.message<typeof StringSchema, string>("in", StringSchema);
  const source = graph.addNode(
    new EmitOnce<void, typeof StringSchema, string>(
      () => ["a", "b", "c"].map((text) => Message.create(edge, text)),
      "done",
      { state: undefined, trigger: TriggerRule.always() },
    ),
  );
  const consumed: string[][] = [];
  const sink = graph.addNode(
    new StepNode<void, typeof StringSchema, string>(
      (_state, view) => {
        consumed.push([...from(view, edge)]);
        return [];
      },
      { state: undefined, trigger: TriggerRule.when(edge) },
    ),
  );
  graph.addEdge(source, sink, edge);
  const execution = context({ graph, scheduler: reads(() => [], parallel()) });
  await execution.step();
  await execution.step();
  await execution.step();
  assert.deepEqual(consumed, [[]]);
  assert.deepEqual(graph.observe().inputs.get(sink)!.messages.get(edge.id), [
    "a",
    "b",
    "c",
  ]);
});

function emitToSink(items: readonly string[]) {
  const graph = new DataflowGraph<void, typeof StringSchema, string, never>(
    UNBOUNDED,
    UNBOUNDED,
  );
  const edge = Edge.message<typeof StringSchema, string>("in", StringSchema);
  const source = graph.addNode(
    new EmitOnce<void, typeof StringSchema, string>(
      () => items.map((text) => Message.create(edge, text)),
      "done",
      { state: undefined, trigger: TriggerRule.always() },
    ),
  );
  const consumed: string[] = [];
  const sink = graph.addNode(
    new StepNode<void, typeof StringSchema, string>(
      (_state, view) => {
        consumed.push(...from(view, edge));
        return [];
      },
      { state: undefined, trigger: TriggerRule.when(edge) },
    ),
  );
  graph.addEdge(source, sink, edge);
  return { graph, consumed };
}

test("drain steps a graph until no node is available", async () => {
  const { graph, consumed } = emitToSink(["a", "b"]);
  await drain(context({ graph, scheduler: parallel() }));
  assert.deepEqual(consumed, ["a", "b"]);
  assert.equal(graph.available().size, 0);
});

test("drain does not step an idle graph", async () => {
  let steps = 0;
  await drain({
    graph: new DataflowGraph(UNBOUNDED, UNBOUNDED),
    step: async () => {
      steps++;
    },
  });
  assert.equal(steps, 0);
});

test("drain rejects without stepping when the signal is already aborted", async () => {
  const { graph } = emitToSink(["a"]);
  let steps = 0;
  const controller = new AbortController();
  const reason = new Error("stop");
  controller.abort(reason);
  await assert.rejects(
    drain(
      {
        graph,
        step: async () => {
          steps++;
          assert.fail("drain stepped an aborted graph");
        },
      },
      { signal: controller.signal },
    ),
    (error) => error === reason,
  );
  assert.equal(steps, 0);
});

test("drain checks the signal between steps", async () => {
  const { graph, consumed } = emitToSink(["a"]);
  const execution = context({ graph, scheduler: parallel() });
  const controller = new AbortController();
  const reason = new Error("stop");
  let steps = 0;
  await assert.rejects(
    drain(
      {
        graph,
        step: async (options) => {
          steps++;
          const result = await execution.step(options);
          controller.abort(reason);
          return result;
        },
      },
      { signal: controller.signal },
    ),
    (error) => error === reason,
  );
  assert.equal(steps, 1);
  assert.deepEqual(consumed, []);
  assert.ok(graph.available().size > 0);
});
