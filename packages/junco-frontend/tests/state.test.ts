import { expect, test } from "bun:test";
import {
  commandName,
  EMPTY,
  elapsed,
  isTask,
  latestRoot,
  processLabel,
  processStatus,
  reduce,
  type State,
  truncate,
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

const publish = {
  kind: "publish",
  graph: 1,
  node: "a",
  edge: "e",
  payload: 7,
} satisfies FrontendEventBody;
const reads = (node: string, payloads: unknown[]) =>
  ({
    ...activation,
    node,
    messages: [{ edge: "e", payloads }],
  }) satisfies FrontendEventBody;
const yields = (node: string) =>
  ({
    kind: "step",
    ...where,
    node,
    outcome: "yield",
    messages: [],
  }) satisfies FrontendEventBody;
const t1 = "2026-01-01T00:00:01.000Z";
const t2 = "2026-01-01T00:00:02.000Z";

test("any published message is a card: waiting, running while its recipient's activation is open, done when it ends", () => {
  let state = step(step(EMPTY, pipeline), publish);
  expect(state.cards).toEqual([
    {
      id: 0,
      graph: 1,
      edge: "e",
      from: "a",
      to: "b",
      status: "waiting",
      failed: false,
      payload: 7,
      summary: "7",
      queuedAt: at,
    },
  ]);
  state = step(state, reads("b", [7]), t1);
  expect(state.cards[0]).toMatchObject({ status: "running", startedAt: t1 });
  expect(state.graphs[1]?.nodes.b?.live).toBe("running");
  state = step(state, yields("b"), t2);
  expect(state.cards[0]).toMatchObject({
    status: "done",
    failed: false,
    queuedAt: at,
    startedAt: t1,
    endedAt: t2,
  });
  expect(state.graphs[1]?.nodes.b?.live).toBe("waiting");
});

test("deliveries take waiting cards first in, first out; an unpublished delivery still gets a card", () => {
  let state = step(step(EMPTY, pipeline), publish);
  state = step(state, { ...publish, payload: 8 });
  state = step(state, reads("b", [7]));
  expect(state.cards.map((card) => card.status)).toEqual([
    "running",
    "waiting",
  ]);
  state = step(step(state, yields("b")), reads("b", [8, task]));
  expect(state.cards.map((card) => card.status)).toEqual([
    "done",
    "running",
    "running",
  ]);
  expect(state.cards[2]).toMatchObject({
    id: 2,
    from: "a",
    to: "b",
    edge: "e",
    summary: "prompt: do",
    payload: task,
  });
  expect(state.cards[2]?.queuedAt).toBeUndefined();
});

test("a failed activation completes its cards as failed; an unknown link has no card", () => {
  let state = step(step(step(EMPTY, pipeline), publish), reads("b", [7]));
  state = step(state, {
    kind: "step",
    ...where,
    node: "b",
    outcome: "error",
    error: "boom",
  });
  expect(state.cards[0]).toMatchObject({ status: "done", failed: true });
  expect(state.graphs[1]?.nodes.b?.live).toBe("error");
  expect(step(state, { ...publish, edge: "missing" }).cards).toBe(state.cards);
  expect(step(EMPTY, publish).cards).toEqual([]);
});

test("trace rows hold the lowest free lane until they end; a command branches from its node's open activation and may outlive it", () => {
  let state = step(EMPTY, pipeline);
  state = step(state, { ...activation, node: "a", messages: [] });
  state = step(step(state, publish), publish);
  state = step(state, {
    ...build,
    node: "a",
    phase: "start",
    label: "x",
    command: "sh",
    args: [],
    cwd: "/",
    seed: "/",
  });
  state = step(state, yields("a"), t1);
  state = step(state, reads("b", [7, 7]));
  state = step(
    state,
    { ...build, node: "a", phase: "end", outcome: "exit", exitCode: 3 },
    t2,
  );
  state = step(state, { ...activation, node: "a", messages: [] });
  expect(state.trace).toMatchObject([
    {
      kind: "activation",
      node: "a",
      lane: 0,
      rails: [],
      sends: [{ edge: "e", count: 2 }],
      outcome: "yield",
      endedAt: t1,
    },
    {
      kind: "process",
      node: "a",
      label: "x",
      lane: 1,
      rails: [0],
      parent: 0,
      outcome: "exit",
      exitCode: 3,
      endedAt: t2,
    },
    {
      kind: "activation",
      node: "b",
      lane: 0,
      rails: [1],
      reads: [{ edge: "e", count: 2 }],
    },
    { kind: "activation", node: "a", lane: 1, rails: [0] },
  ]);
  expect(state.trace[2]?.endedAt).toBeUndefined();
  expect(Object.keys(state.open).sort()).toEqual(["a|1|a", "a|1|b"]);
});

test("spans, command names and command status read compactly", () => {
  expect(elapsed(at, "2026-01-01T00:00:00.412Z")).toBe("412ms");
  expect(elapsed(at, "2026-01-01T00:00:06.340Z")).toBe("6.3s");
  expect(elapsed(at, "2026-01-01T00:12:52.000Z")).toBe("12m 52s");
  expect(elapsed(at, "2026-01-01T01:04:10.000Z")).toBe("1h 04m");
  expect(
    commandName(
      "/usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent LC_ALL=C /home/u/venv/bin/python -I -B -S /home/u/z3/cohorts.py prepare --assets /home/u/pulse-assets",
    ),
  ).toBe("python cohorts.py prepare pulse-assets");
  expect(commandName("/usr/bin/env -C /work -u TERM make -j8 all")).toBe(
    "make all",
  );
  expect(commandName("--")).toBe("--");
  expect(processStatus({})).toEqual({ tone: "running", text: "running" });
  expect(processStatus({ endedAt: at, outcome: "exit", exitCode: 0 })).toEqual({
    tone: "ok",
    text: "exit 0",
  });
  expect(processStatus({ endedAt: at, outcome: "exit", exitCode: 3 })).toEqual({
    tone: "error",
    text: "exit 3",
  });
  expect(
    processStatus({ endedAt: at, outcome: "timeout", exitCode: null }),
  ).toEqual({ tone: "error", text: "timeout" });
});

test("a process label is cut only when it exceeds 160 characters, ellipsis included", () => {
  for (const length of [0, 159, 160])
    expect(processLabel("x".repeat(length))).toBe("x".repeat(length));
  expect(processLabel("x".repeat(161))).toBe(`${"x".repeat(159)}…`);
});

test("a process label cut never splits an emoji", () => {
  const cut = (prefix: number) => processLabel(`${"x".repeat(prefix)}😀😀😀`);
  expect(cut(157)).toBe(`${"x".repeat(157)}😀…`);
  expect(cut(158)).toBe(`${"x".repeat(158)}…`);
});

test("a cut drops a flag, skin tone or joined emoji whole", () => {
  for (const emoji of ["🇺🇸", "👍🏽", "👨\u200d👩\u200d👧"]) {
    const fits = "x".repeat(120 - emoji.length);
    expect(truncate(`${fits}${emoji}yy`)).toBe(`${fits}${emoji}…`);
    for (let kept = 1; kept < emoji.length; kept++) {
      const prefix = "x".repeat(120 - kept);
      expect(truncate(`${prefix}${emoji}yy`)).toBe(`${prefix}…`);
    }
  }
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
