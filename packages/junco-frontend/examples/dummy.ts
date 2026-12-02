/**
 * A model-free workflow for the Monitor: Planner sends `build`/`test` jobs for eight rounds, Builder
 * and Tester run one fake command per job and publish each result when it ends, Reviewer turns
 * results into verdicts for Auditor. Serves the Monitor on http://127.0.0.1:3000 and stays up after
 * the run; stop it with Ctrl-C. Run with `bun run frontend:dummy` from the repository root.
 */
import {
  DataflowGraph,
  Edge,
  from,
  Message,
  type NodeGenerator,
  NodeId,
  type NodeIdType,
  TriggerEntry,
  TriggerRule,
  UNBOUNDED,
  Width,
} from "dataflow-engine";
import { context, parallel } from "junco-scheduler";
import { Type } from "typebox";
import { JuncoFrontend } from "../server/index.ts";

const Any = Type.Unknown();
type N = typeof Any;
type Job = { job: number; round: number; target: string };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const frontend = await JuncoFrontend.listen({ port: 3000 });
console.log(`Monitor on ${frontend.url}`);
const graph = new DataflowGraph<void, N, number, never>(
  Width.create(1),
  UNBOUNDED,
  [frontend],
);
const build = Edge.message<N, number>("build", Any);
const test = Edge.message<N, number>("test", Any);
const built = Edge.message<N, number>("built", Any);
const tested = Edge.message<N, number>("tested", Any);
const verdict = Edge.message<N, number>("verdict", Any);
const note = Edge.message<N, number>("note", Any);
const planner = NodeId.create("Planner");
const builder = NodeId.create("Builder");
const tester = NodeId.create("Tester");
const reviewer = NodeId.create("Reviewer");
const auditor = NodeId.create("Auditor");

let processes = 0;
/** Report a fake OS command: start, a few output lines, then its exit. */
async function command(
  node: NodeIdType,
  label: string,
  ms: number,
  exitCode: number,
): Promise<void> {
  const process = `p${++processes}`;
  const at = () => new Date().toISOString();
  frontend.process(graph, node, {
    process,
    at: at(),
    phase: "start",
    label,
    command: "/usr/bin/env",
    args: label.split(" ").slice(1),
    cwd: "/work",
    seed: "/work",
  });
  const lines = 4;
  for (let line = 1; line <= lines; line++) {
    await sleep(ms / lines);
    frontend.process(graph, node, {
      process,
      at: at(),
      phase: "output",
      stream: line === lines && exitCode !== 0 ? "stderr" : "stdout",
      text: `[${label.split(" ").at(-1)}] step ${line}/${lines}${line === lines && exitCode !== 0 ? " FAILED" : " ok"}\n`,
    });
  }
  frontend.process(graph, node, {
    process,
    at: at(),
    phase: "end",
    outcome: "exit",
    exitCode,
  });
}

const ROUNDS = 8;
const TARGETS = ["parser", "checker", "codegen", "runtime"];
let jobs = 0;
graph.addNode({
  id: planner,
  state: undefined,
  trigger: TriggerRule.always(),
  step: async function* (): NodeGenerator<N, number> {
    for (let round = 1; round <= ROUNDS; round++) {
      await sleep(1500);
      const next = (target: string): Job => ({ job: ++jobs, round, target });
      yield [
        Message.create(build, next(TARGETS[round % 4] ?? "parser")),
        Message.create(build, next(TARGETS[(round + 1) % 4] ?? "parser")),
        Message.create(test, next(TARGETS[(round + 2) % 4] ?? "parser")),
        Message.create(note, { round, planned: 3 }),
      ];
    }
    return ROUNDS;
  },
});

/** A worker that runs one command per job read, publishing each result as soon as it ends. */
const worker = (
  id: NodeIdType,
  input: typeof build,
  output: typeof built,
  tool: string,
) => ({
  id,
  state: undefined,
  trigger: TriggerRule.when(input),
  step: async function* (): NodeGenerator<N, number> {
    let view = yield [];
    while (true) {
      for (const job of from(view, input) as Job[]) {
        const exitCode = job.job % 7 === 0 ? 1 : 0;
        await command(
          id,
          `/usr/bin/env -i PATH=/usr/bin:/bin LC_ALL=C /usr/bin/${tool} --jobs 4 /work/${job.target}`,
          3000 + (job.job % 3) * 2000,
          exitCode,
        );
        graph.emit(id, Message.create(output, { ...job, exitCode }));
      }
      view = yield [];
    }
  },
});
graph.addNode(worker(builder, build, built, "make"));
graph.addNode(worker(tester, test, tested, "pytest"));

graph.addNode({
  id: reviewer,
  state: undefined,
  trigger: TriggerRule.anyOf(TriggerEntry.on(built), TriggerEntry.on(tested)),
  step: async function* (): NodeGenerator<N, number> {
    let view = yield [];
    while (true) {
      await sleep(1200);
      const results = [...from(view, built), ...from(view, tested)] as (Job & {
        exitCode: number;
      })[];
      view = yield results.map((result) =>
        Message.create(verdict, {
          job: result.job,
          target: result.target,
          ok: result.exitCode === 0,
        }),
      );
    }
  },
});
graph.addNode({
  id: auditor,
  state: undefined,
  trigger: TriggerRule.anyOf(TriggerEntry.on(note), TriggerEntry.on(verdict)),
  step: async function* (): NodeGenerator<N, number> {
    while (true) {
      await sleep(300);
      yield [];
    }
  },
});
graph
  .addEdge(planner, builder, build)
  .addEdge(planner, tester, test)
  .addEdge(planner, auditor, note)
  .addEdge(builder, reviewer, built)
  .addEdge(tester, reviewer, tested)
  .addEdge(reviewer, auditor, verdict);
await context({ graph, scheduler: parallel() }).run();
console.log("workflow quiescent; monitor stays up");
await new Promise(() => {});
