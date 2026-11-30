import type { FrontendEvent, GraphNode, Link } from "../server/events.ts";

export type NodeStatus = "ready" | "running" | "waiting" | "done" | "error";
/** A node with its live status: `waiting` between a yield and its next activation. */
export type NodeInfo = GraphNode & { live: NodeStatus };
export type GraphInfo = {
  nodes: Record<string, NodeInfo>;
  links: Link[];
  run?: { run: number; phase: "start" | "end" | "fail" };
};
export type ToolCall = {
  key: string;
  graph: number;
  node: string;
  toolName: string;
  startedAt: string;
  args: unknown;
  endedAt?: string;
  result?: unknown;
  isError?: boolean;
};
export type ProcessInfo = {
  key: string;
  graph: number;
  node: string;
  process: string;
  startedAt: string;
  label: string;
  command: string;
  args: readonly string[];
  cwd: string;
  seed: string;
  stagedDir?: string;
  /** The last PROCESS_TAIL characters from both streams in arrival order. */
  output: string;
  /** Characters received so far, including those cut from `output`. */
  received: number;
  endedAt?: string;
  outcome?: "exit" | "cancelled" | "timeout" | "error";
  exitCode?: number | null;
  error?: string;
};
export const PROCESS_TAIL = 65_536;

/** Return the unseen suffix, or clear and replay the tail if the viewer fell behind. */
export function unseen(
  tail: string,
  received: number,
  written: number,
): { clear: boolean; text: string } {
  const count = received - written;
  if (count <= 0) return { clear: false, text: "" };
  if (count > tail.length) return { clear: true, text: tail };
  return { clear: false, text: tail.slice(tail.length - count) };
}

/** A task-shaped message payload: junco-agent's `Task`, whose provenance fields are all required. */
export type TaskPayload = {
  kind: string;
  text: string;
  taskId: string;
  spec: string;
  deps: string[];
  history: { node: string; desc: string; handoff: string }[];
};
/** How busy a task's holder is; a task leaves a holder that returns. */
export type CardStatus = "queued" | "running" | "waiting" | "error";
/** One task at one node: a kanban card. */
export type Card = {
  id: string;
  graph: number;
  taskId: string;
  node: string;
  status: CardStatus;
  task: TaskPayload;
  summary: string;
};
export type State = {
  graphs: Record<number, GraphInfo>;
  tools: ToolCall[];
  processes: Record<string, ProcessInfo>;
  cards: Record<string, Card>;
  log: FrontendEvent[];
};

export const EMPTY: State = {
  graphs: {},
  tools: [],
  processes: {},
  cards: {},
  log: [],
};

/** Follow the most recently started top-level run, even when it reuses a graph. */
export function latestRoot(graphs: State["graphs"]): number | undefined {
  const children = new Set<number>();
  for (const info of Object.values(graphs))
    for (const node of Object.values(info.nodes))
      if (node.child !== undefined) children.add(node.child);
  let root: number | undefined;
  let latest = 0;
  for (const [key, info] of Object.entries(graphs)) {
    const g = Number(key);
    if (children.has(g)) continue;
    const run = info.run?.run ?? 0;
    if (root === undefined || run > latest || (run === latest && g > root)) {
      root = g;
      latest = run;
    }
  }
  return root;
}

export const isTask = (p: unknown): p is TaskPayload =>
  typeof p === "object" &&
  p !== null &&
  "text" in p &&
  typeof p.text === "string" &&
  "kind" in p &&
  typeof p.kind === "string" &&
  "taskId" in p &&
  typeof p.taskId === "string" &&
  "spec" in p &&
  typeof p.spec === "string" &&
  "deps" in p &&
  Array.isArray(p.deps) &&
  "history" in p &&
  Array.isArray(p.history);

/** The key of the card of task `taskId` at node `node`. */
export const cardId = (taskId: string, node: string): string =>
  `${taskId}@${node}`;

function withLive(
  graphs: State["graphs"],
  graph: number,
  node: string,
  live: NodeStatus,
): State["graphs"] {
  const info = graphs[graph];
  const current = info?.nodes[node];
  if (info === undefined || current === undefined) return graphs;
  return {
    ...graphs,
    [graph]: {
      ...info,
      nodes: { ...info.nodes, [node]: { ...current, live } },
    },
  };
}

/** Move matching cards at this holder to `to`, or remove them if it has finished. */
function moveCards(
  cards: State["cards"],
  graph: number,
  node: string,
  from: readonly CardStatus[],
  to?: CardStatus,
): State["cards"] {
  let next = cards;
  for (const card of Object.values(cards))
    if (
      card.graph === graph &&
      card.node === node &&
      from.includes(card.status)
    ) {
      if (next === cards) next = { ...cards };
      if (to === undefined) delete next[card.id];
      else next[card.id] = { ...card, status: to };
    }
  return next;
}

function upsertCard(
  cards: State["cards"],
  graph: number,
  node: string,
  task: TaskPayload,
  status: CardStatus,
): State["cards"] {
  const { taskId } = task;
  const id = cardId(taskId, node);
  const summary = `${task.kind}: ${task.text.slice(0, 120)}`;
  return { ...cards, [id]: { id, graph, taskId, node, status, task, summary } };
}

/** Fold one server event into the client state; never mutates `state`. */
export function reduce(state: State, event: FrontendEvent): State {
  // shortcut: copying the log is quadratic over a session, move to an append-only store when runs reach ~100k events
  const base =
    event.kind === "process" ? state : { ...state, log: [...state.log, event] };
  switch (event.kind) {
    case "graph": {
      const nodes: Record<string, NodeInfo> = {};
      for (const node of event.nodes)
        nodes[node.id] = { ...node, live: node.status };
      const run = state.graphs[event.graph]?.run;
      return {
        ...base,
        graphs: {
          ...state.graphs,
          [event.graph]: { nodes, links: event.links, ...(run && { run }) },
        },
      };
    }
    case "run": {
      const info = state.graphs[event.graph];
      if (info === undefined) return base;
      const run = { run: event.run, phase: event.phase };
      return {
        ...base,
        graphs: { ...state.graphs, [event.graph]: { ...info, run } },
      };
    }
    case "activation": {
      const { graph, node } = event;
      let cards = moveCards(
        state.cards,
        graph,
        node,
        ["waiting", "queued"],
        "running",
      );
      for (const { payloads } of event.messages)
        for (const payload of payloads)
          if (isTask(payload))
            cards = upsertCard(cards, graph, node, payload, "running");
      return {
        ...base,
        graphs: withLive(state.graphs, graph, node, "running"),
        cards,
      };
    }
    case "step": {
      const { graph, node } = event;
      if (event.outcome === "error")
        return {
          ...base,
          graphs: withLive(state.graphs, graph, node, "error"),
          cards: moveCards(state.cards, graph, node, ["running"], "error"),
        };
      const waiting = event.outcome === "yield";
      let cards = moveCards(
        state.cards,
        graph,
        node,
        ["running"],
        waiting ? "waiting" : undefined,
      );
      const links = state.graphs[graph]?.links ?? [];
      const messages = event.outcome === "return" ? [] : event.messages;
      for (const { edge, payload } of messages) {
        if (!isTask(payload)) continue;
        for (const link of links) {
          if (link.id !== edge || link.from !== node) continue;
          const sender = cards[cardId(payload.taskId, node)];
          if (sender?.graph === graph && sender.status === "waiting") {
            if (cards === state.cards) cards = { ...cards };
            delete cards[sender.id];
          }
          const holder = cards[cardId(payload.taskId, link.to)];
          if (
            !holder ||
            (holder.graph === graph &&
              holder.status !== "running" &&
              holder.status !== "error")
          )
            cards = upsertCard(cards, graph, link.to, payload, "queued");
        }
      }
      return {
        ...base,
        graphs: withLive(
          state.graphs,
          graph,
          node,
          waiting ? "waiting" : "done",
        ),
        cards,
      };
    }
    case "tool": {
      const key = `${event.graph}|${event.node}|${event.toolCallId}`;
      if (event.phase === "start") {
        const { graph, node, toolName, args } = event;
        return {
          ...base,
          tools: [
            ...state.tools,
            { key, graph, node, toolName, startedAt: event.at, args },
          ],
        };
      }
      const ended = {
        endedAt: event.at,
        result: event.result,
        isError: event.isError,
      };
      const index = state.tools.findIndex(
        (call) => call.key === key && call.endedAt === undefined,
      );
      if (index === -1) {
        const { graph, node, toolName } = event;
        return {
          ...base,
          tools: [
            ...state.tools,
            {
              key,
              graph,
              node,
              toolName,
              startedAt: event.at,
              args: undefined,
              ...ended,
            },
          ],
        };
      }
      return {
        ...base,
        tools: state.tools.map((call, i) =>
          i === index ? { ...call, ...ended } : call,
        ),
      };
    }
    case "process": {
      const { graph, node, process, at } = event;
      const key = `${graph}|${node}|${process}`;
      let info = state.processes[key];
      if (event.phase === "start" || info === undefined) {
        const { label, command, args, cwd, seed, stagedDir } =
          event.phase === "start"
            ? event
            : {
                label: "(unknown command)",
                command: "",
                args: [],
                cwd: "",
                seed: "",
                stagedDir: undefined,
              };
        info = {
          key,
          graph,
          node,
          process,
          startedAt: at,
          label,
          command,
          args,
          cwd,
          seed,
          stagedDir,
          output: "",
          received: 0,
        };
      }
      if (event.phase === "output") {
        const { text } = event;
        info = {
          ...info,
          output: (info.output + text).slice(-PROCESS_TAIL),
          received: info.received + text.length,
        };
      } else if (event.phase === "end") {
        const { outcome, exitCode, error } = event;
        info = { ...info, endedAt: at, outcome, exitCode, error };
      }
      return { ...base, processes: { ...state.processes, [key]: info } };
    }
    default:
      return base;
  }
}
