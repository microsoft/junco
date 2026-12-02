import type { TSchema } from "typebox";
import type { DataflowGraph } from "./dataflow-graph.js";
import type { EdgeId, NodeId } from "./identity.js";
import type { FinalMessages, Message, ParentView } from "./node.js";

/** One external process a node ran; `at` is the runner's ISO capture time. */
export type DataflowProcessEvent = {
  readonly process: string;
  readonly at: string;
} & (
  | {
      readonly phase: "start";
      readonly label: string;
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
      readonly seed: string;
      readonly stagedDir?: string;
    }
  | {
      readonly phase: "output";
      readonly stream: "stdout" | "stderr";
      readonly text: string;
    }
  | {
      readonly phase: "end";
      readonly outcome: "exit" | "cancelled" | "timeout" | "error";
      readonly exitCode: number | null;
      readonly error?: string;
    }
);

/**
 * Pluggable execution observer. {@link DataflowGraph.evaluate} calls `startRun` once around the
 * complete planning/execution scope and reports every actual generator activation through the
 * returned handle.
 * A graph holds a list of tracers; a throw or rejection from one does not prevent the graph
 * from delivering callbacks to the others.
 *
 * CONTRACT: every callback is invoked synchronously and MUST NOT mutate the graph, the views, the
 * messages or the results it receives; anything retained past the callback must be snapshotted
 * before it returns. `startRun` and `startNode` return their handles synchronously. A completion
 * (`end`/`fail`) MAY return a promise for asynchronous delivery: the graph never awaits it inline,
 * but `evaluate` joins every returned promise before it settles, so a settled `run()` means delivery
 * finished. A throwing callback or a rejecting promise is reported with `console.warn` and otherwise
 * ignored, so an observer can never alter the computation or mask its failure.
 */
export interface DataflowTracer {
  /** Begin observing one evaluation, after its re-entry check and before planning. */
  startRun<S, N extends TSchema, T, EH>(
    graph: DataflowGraph<S, N, T, EH>,
  ): DataflowRunTrace<N, T>;
  /** Observe synchronously; snapshot anything retained without altering the computation. */
  process?<S, N extends TSchema, T, EH>(
    graph: DataflowGraph<S, N, T, EH>,
    node: NodeId,
    event: DataflowProcessEvent,
  ): void;
  /**
   * `payload` was queued on `from`'s outbound message edge `edge`: by a yielded or final batch, an
   * `emit`, a handled failure's batch, or a successful return on a return-message edge. Value cells
   * and a sink's outbox are not reported. Observe synchronously; snapshot anything retained.
   */
  publish?<S, N extends TSchema, T, EH>(
    graph: DataflowGraph<S, N, T, EH>,
    from: NodeId,
    edge: EdgeId,
    payload: unknown,
  ): void;
}

/** Observer for one evaluation scope. */
export type DataflowRunTrace<N extends TSchema, T> = {
  /**
   * One generator activation is about to advance. `"prime"` activations receive no view;
   * `"resume"` activations receive exactly the view delivered to `next(view)`.
   */
  startNode(
    id: NodeId,
    phase: "prime" | "resume",
    inputs: ParentView<N, T> | undefined,
  ): DataflowStepTrace<N, T>;
  /**
   * The evaluation and its admitted concrete work finished.
   * `results` is the graph's cumulative completed-node map.
   */
  end(results: ReadonlyMap<NodeId, T>): void | Promise<void>;
  /** The invocation rejects with exactly `error`. */
  fail(error: unknown): void | Promise<void>;
};

/** Observer for one generator activation. */
export type DataflowStepTrace<N extends TSchema, T> = {
  /** Called after routing: yields expose the published batch, terminal publications retain their marker. */
  end(
    step: IteratorResult<readonly Message<N>[], T | FinalMessages<N>>,
  ): void | Promise<void>;
  /** The generator threw, or its yield could not be routed; `error` is the raw cause. */
  fail(error: unknown): void | Promise<void>;
};
