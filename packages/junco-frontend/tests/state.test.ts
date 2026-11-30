import { expect, test } from "bun:test";
import {
  EMPTY,
  isTask,
  latestRoot,
  reduce,
  type State,
  unseen,
} from "../client/state.ts";
import type { FrontendEvent, FrontendEventBody } from "../server/index.ts";

let seq = 0;
const at = "2026-01-01T00:00:00.000Z";
const step = (state: State, body: FrontendEventBody, time = at): State =>
  reduce(state, { seq: ++seq, at: time, ...body } as FrontendEvent);

const task = {
  kind: "prompt",
  text: "do",
  taskId: "T1",
  spec: "",
  deps: [],
  history: [],
};
const where = { graph: 1, run: 1 };

test("the diagram follows the latest root run, not a child or a late completion", () => {
  const graphs: State["graphs"] = {};
  expect(latestRoot(graphs)).toBeUndefined();
  const node = { id: "work", status: "ready", live: "ready" } as const;
  const first = { nodes: { work: node }, links: [] };
  graphs[2] = first;
  expect(latestRoot(graphs)).toBe(2);
  graphs[2] = { ...first, run: { run: 1, phase: "end" } };
  graphs[11] = {
    nodes: { work: { ...node, child: 12 } },
    links: [],
    run: { run: 2, phase: "start" },
  };
  graphs[12] = { ...first, run: { run: 3, phase: "start" } };
  expect(latestRoot(graphs)).toBe(11);
  graphs[2] = { ...first, run: { run: 1, phase: "end" } };
  expect(latestRoot(graphs)).toBe(11);
  graphs[2].run = { run: 2, phase: "end" };
  expect(latestRoot(graphs)).toBe(11);
  graphs[2].run = { run: 4, phase: "start" };
  expect(latestRoot(graphs)).toBe(2);
});

const pipeline = {
  kind: "graph",
  graph: 1,
  nodes: [
    { id: "a", status: "ready" },
    { id: "b", status: "ready" },
  ],
  links: [{ from: "a", to: "b", id: "e", kind: "message" }],
} satisfies FrontendEventBody;

const activation = {
  kind: "activation",
  ...where,
  node: "a",
  phase: "resume",
  messages: [{ edge: "in", payloads: [task] }],
  values: [],
} satisfies FrontendEventBody;

test("a task leaves its sender, waits between activations, and leaves its returning holder", () => {
  const sender = step(step(EMPTY, pipeline), activation);
  expect(sender.graphs[1]?.nodes.a?.live).toBe("running");
  let state = step(sender, {
    kind: "step",
    ...where,
    node: "a",
    outcome: "yield",
    messages: [{ edge: "e", payload: task }],
  });
  expect(state.graphs[1]?.nodes.a?.live).toBe("waiting");
  expect(sender.cards["T1@a"]?.status).toBe("running");
  expect(state.cards["T1@a"]).toBeUndefined();
  expect(state.cards["T1@b"]?.status).toBe("queued");
  state = step(state, {
    ...activation,
    node: "b",
    messages: [{ edge: "e", payloads: [task] }],
  });
  expect(state.cards["T1@b"]).toMatchObject({
    status: "running",
    taskId: "T1",
    node: "b",
    summary: "prompt: do",
  });
  state = step(state, {
    kind: "step",
    ...where,
    node: "b",
    outcome: "yield",
    messages: [],
  });
  expect(state.cards["T1@b"]?.status).toBe("waiting");
  state = step(state, { ...activation, node: "b", messages: [] });
  state = step(state, {
    kind: "step",
    ...where,
    node: "b",
    outcome: "return",
    value: 2,
  });
  expect(state.cards["T1@b"]).toBeUndefined();
  expect(state.graphs[1]?.nodes.b?.live).toBe("done");
  expect(state.graphs[1]?.nodes.a?.live).toBe("waiting");
  expect(state.log).toHaveLength(7);
});

test("a final publication completes the producer and queues its task downstream", () => {
  const state = step(step(EMPTY, pipeline), {
    ...activation,
    messages: [{ edge: "in", payloads: [task, { ...task, taskId: "T2" }] }],
  });
  const end = step(state, {
    kind: "step",
    ...where,
    node: "a",
    outcome: "final",
    messages: [{ edge: "e", payload: task }],
  });
  expect(end.graphs[1]?.nodes.a?.live).toBe("done");
  expect(end.cards["T1@a"]).toBeUndefined();
  expect(end.cards["T2@a"]).toBeUndefined();
  expect(end.cards["T1@b"]?.status).toBe("queued");
});

test("a handoff preserves another graph's holder and a failed recipient", () => {
  let state = step(step(EMPTY, pipeline), { ...activation, node: "b" });
  state = step(state, {
    kind: "step",
    ...where,
    node: "b",
    outcome: "error",
    error: "failed",
  });
  state = step(state, { ...activation, graph: 2 });
  state = step(state, {
    kind: "step",
    ...where,
    graph: 2,
    node: "a",
    outcome: "yield",
    messages: [],
  });
  const handoff = step(state, {
    kind: "step",
    ...where,
    node: "a",
    outcome: "yield",
    messages: [{ edge: "e", payload: task }],
  });
  expect(handoff.cards["T1@a"]).toMatchObject({ graph: 2, status: "waiting" });
  expect(handoff.cards["T1@b"]?.status).toBe("error");
});

test("a tool start and end fold into one call", () => {
  const call = {
    kind: "tool",
    graph: 1,
    node: "a",
    lane: "main",
    toolCallId: "c1",
    toolName: "read",
  } as const;
  let state = step(EMPTY, { ...call, phase: "start", args: { path: "x" } });
  state = step(state, {
    ...call,
    phase: "end",
    result: { ok: true },
    isError: false,
  });
  expect(state.tools).toEqual([
    expect.objectContaining({
      toolName: "read",
      args: { path: "x" },
      result: { ok: true },
      isError: false,
      endedAt: at,
    }),
  ]);
});

const build = {
  kind: "process",
  graph: 1,
  node: "work",
  process: "p1",
} as const;

test("process events fold into one record with one combined output tail and stay out of the log", () => {
  const command = {
    label: "demo",
    command: "sh",
    args: ["-c", "exit 3"],
    cwd: "/seed/src",
    seed: "/seed",
    stagedDir: "/.marsh/seed/snap/123",
  };
  let state = step(EMPTY, { ...build, phase: "start", ...command });
  state = step(state, {
    ...build,
    phase: "output",
    stream: "stdout",
    text: "out",
  });
  state = step(state, {
    ...build,
    phase: "output",
    stream: "stderr",
    text: "err",
  });
  const endedAt = "2026-01-01T00:01:00.000Z";
  state = step(
    state,
    { ...build, phase: "end", outcome: "exit", exitCode: 3 },
    endedAt,
  );
  expect(state.processes).toEqual({
    "1|work|p1": {
      key: "1|work|p1",
      graph: 1,
      node: "work",
      process: "p1",
      startedAt: at,
      ...command,
      output: "outerr",
      received: 6,
      endedAt,
      outcome: "exit",
      exitCode: 3,
      error: undefined,
    },
  });
  expect(state.log).toBe(EMPTY.log);
});

test("replay without a process start retains the output tail and accepts a lone end", () => {
  const output = { ...build, phase: "output", stream: "stderr" } as const;
  const tail = "b".repeat(65_536);
  const first = step(EMPTY, { ...output, text: "a".repeat(4_464) + tail });
  expect(first.processes["1|work|p1"]).toMatchObject({
    startedAt: at,
    label: "(unknown command)",
    command: "",
    args: [],
    cwd: "",
    seed: "",
    output: tail,
    received: 70_000,
  });
  let state = step(first, { ...output, text: "!" });
  state = step(state, {
    ...build,
    graph: 2,
    phase: "end",
    outcome: "error",
    exitCode: null,
    error: "refused",
  });
  expect(state.processes["1|work|p1"]).toMatchObject({
    output: tail.slice(1) + "!",
    received: 70_001,
  });
  expect(state.processes["2|work|p1"]).toMatchObject({
    label: "(unknown command)",
    startedAt: at,
    endedAt: at,
    outcome: "error",
    exitCode: null,
    error: "refused",
    output: "",
    received: 0,
  });
});

test("unseen output is the suffix, nothing, or the whole tail after clearing", () => {
  expect(unseen("abcdef", 6, 4)).toEqual({ clear: false, text: "ef" });
  expect(unseen("abc", 3, 3)).toEqual({ clear: false, text: "" });
  expect(unseen("cdef", 6, 1)).toEqual({ clear: true, text: "cdef" });
});

test("only complete tasks are tasks", () => {
  expect(isTask({ role: "assistant" })).toBe(false);
  expect(isTask({ kind: "prompt", text: "x" })).toBe(false);
  expect(isTask({ kind: "prompt", text: "x", taskId: "T1" })).toBe(false);
  expect(
    isTask({
      kind: "prompt",
      text: "x",
      taskId: "T1",
      spec: "",
      deps: [],
      history: [],
    }),
  ).toBe(true);
});
