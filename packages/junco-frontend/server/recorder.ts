import type { Events } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import {
  DataflowGraph,
  type DataflowProcessEvent,
  type DataflowRunTrace,
  type DataflowStepTrace,
  type DataflowTracer,
  type EdgeIdType,
  FinalMessages,
  type Message,
  type NodeIdType,
} from "dataflow-engine";
import * as E from "fp-ts/lib/Either.js";
import type { TSchema } from "typebox";
import type { FrontendEventBody, GraphNode, Link } from "./events.js";

const serials = new WeakMap<object, number>();
let lastSerial = 0;
/** A process-wide number for each graph. */
const serialOf = (object: object): number => {
  let serial = serials.get(object);
  if (serial === undefined) {
    serial = ++lastSerial;
    serials.set(object, serial);
  }
  return serial;
};

/** A JSON snapshot of `value` (an `Error` as its name, message and stack), so later mutation cannot change the log; unencodable values become a capture error. */
const capture = (value: unknown): unknown => {
  const plain =
    value instanceof Error
      ? { name: value.name, message: value.message, stack: value.stack }
      : value;
  try {
    return JSON.parse(JSON.stringify(plain) ?? "null");
  } catch (error) {
    return { captureError: String(error) };
  }
};

/** Builds Monitor events for a storage backend. Graph serials are shared by all recorders. */
export abstract class FrontendRecorder implements DataflowTracer {
  readonly #nodes = new WeakMap<object, { graph: number; id: string }>();
  #runs = 0;

  protected abstract store(body: FrontendEventBody, at: string): void;

  #push(body: FrontendEventBody, at = new Date().toISOString()): void {
    this.store(body, at);
  }

  process<S, N extends TSchema, T, EH>(
    graph: DataflowGraph<S, N, T, EH>,
    node: NodeIdType,
    event: DataflowProcessEvent,
  ): void {
    const { at, ...rest } = event;
    this.#push(
      { kind: "process", graph: serialOf(graph), node: String(node), ...rest },
      at,
    );
  }

  publish<S, N extends TSchema, T, EH>(
    graph: DataflowGraph<S, N, T, EH>,
    from: NodeIdType,
    edge: EdgeIdType,
    payload: unknown,
  ): void {
    this.#push({
      kind: "publish",
      graph: serialOf(graph),
      node: String(from),
      edge: String(edge),
      payload: capture(payload),
    });
  }

  startRun<S, N extends TSchema, T, EH>(
    graph: DataflowGraph<S, N, T, EH>,
  ): DataflowRunTrace<N, T> {
    const g = serialOf(graph);
    const run = ++this.#runs;
    const nodes: GraphNode[] = [];
    graph.forEachNode((id, node) => {
      this.#nodes.set(node, { graph: g, id });
      nodes.push({
        id,
        status: node.status,
        ...(node.description === undefined
          ? {}
          : { description: node.description }),
        ...(node.state instanceof DataflowGraph
          ? { child: serialOf(node.state) }
          : {}),
      });
    });
    const links: Link[] = [];
    graph.forEachLink((from, to, edge) => {
      links.push({
        from,
        to,
        id: edge.id,
        kind: E.isLeft(edge.transport) ? "message" : "value",
      });
    });
    this.#push({ kind: "graph", graph: g, nodes, links });
    this.#push({ kind: "run", graph: g, run, phase: "start" });
    return {
      startNode: (id, phase, inputs): DataflowStepTrace<N, T> => {
        const messages = [...(inputs?.messages.keys() ?? [])].map((edge) => ({
          edge,
          payloads: (inputs?.messages.get(edge) ?? []).map(capture),
        }));
        const values = [...(inputs?.values.keys() ?? [])];
        const at = { graph: g, run, node: id };
        this.#push({ kind: "activation", ...at, phase, messages, values });
        return {
          end: (step) => {
            let messages: readonly Message<N>[];
            if (step.done) {
              if (!(step.value instanceof FinalMessages)) {
                this.#push({
                  kind: "step",
                  ...at,
                  outcome: "return",
                  value: capture(step.value),
                });
                return;
              }
              messages = step.value.messages;
            } else {
              messages = step.value;
            }
            this.#push({
              kind: "step",
              ...at,
              outcome: step.done ? "final" : "yield",
              messages: messages.map((m) => ({
                edge: m.id,
                payload: capture(m.payload),
              })),
            });
          },
          fail: (error) => {
            this.#push({
              kind: "step",
              ...at,
              outcome: "error",
              error: capture(error),
            });
          },
        };
      },
      end: (results) => {
        this.#push({
          kind: "run",
          graph: g,
          run,
          phase: "end",
          results: [...results.keys()],
        });
      },
      fail: (error) => {
        this.#push({
          kind: "run",
          graph: g,
          run,
          phase: "fail",
          error: capture(error),
        });
      },
    };
  }

  /** Log the agent's tool calls and finished user/assistant messages under its node; returns the detach. */
  observeAgent(node: { readonly id: NodeIdType }, events: Events): () => void {
    const { graph, id } = this.#nodes.get(node) ?? {
      graph: 0,
      id: String(node.id),
    };
    const off = [
      events.on("tool_start", ({ lane, toolCallId, toolName, args }) =>
        this.#push({
          kind: "tool",
          graph,
          node: id,
          lane,
          toolCallId,
          toolName,
          phase: "start",
          args: capture(args),
        }),
      ),
      events.on("tool_end", ({ lane, toolCallId, toolName, result, isError }) =>
        this.#push({
          kind: "tool",
          graph,
          node: id,
          lane,
          toolCallId,
          toolName,
          phase: "end",
          result: capture(result),
          isError,
        }),
      ),
      events.on("message_end", ({ lane, message }) => {
        if (message.role === "assistant")
          this.#push({
            kind: "message",
            graph,
            node: id,
            lane,
            role: "assistant",
            text: contentText(message.content),
            stopReason: message.stopReason,
            ...(message.errorMessage === undefined
              ? {}
              : { errorMessage: message.errorMessage }),
          });
        else if (message.role === "user")
          this.#push({
            kind: "message",
            graph,
            node: id,
            lane,
            role: "user",
            text: contentText(message.content),
          });
      }),
    ];
    return () => {
      for (const unsubscribe of off.splice(0)) unsubscribe();
    };
  }
}
