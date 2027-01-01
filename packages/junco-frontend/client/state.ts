import type { FrontendEvent, GraphNode, Link } from "../server/events.ts";

export type NodeStatus = "ready" | "running" | "waiting" | "done" | "error";
/** A node with its live status: `waiting` between a yield and its next activation. */
type NodeInfo = GraphNode & { live: NodeStatus };
type GraphInfo = {
  nodes: Record<string, NodeInfo>;
  links: Link[];
  run?: { run: number; phase: "start" | "end" | "fail" };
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
const PROCESS_TAIL = 65_536;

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
type TaskPayload = {
  kind: string;
  text: string;
  taskId: string;
  spec: string;
  deps: string[];
  history: { node: string; desc: string; handoff: string }[];
};
/** Queued for its recipient, read by the recipient's open activation, or consumed by an ended one. */
export type CardStatus = "waiting" | "running" | "done";
/** One message on a message edge: a kanban card. */
export type Card = {
  /** Its index in `State.cards`. */
  id: number;
  graph: number;
  edge: string;
  /** The publishing node; absent only for a delivery on a link the client never saw. */
  from?: string;
  to: string;
  status: CardStatus;
  /** The activation that read it threw. */
  failed: boolean;
  payload: unknown;
  summary: string;
  /** ISO times of its publication, its delivery, and the end of the activation that read it. */
  queuedAt?: string;
  startedAt?: string;
  endedAt?: string;
};
export type EdgeCount = { edge: string; count: number };
/** One row of the scheduler trace; `State.trace` is in start order. */
export type TraceRow = {
  /** `seq` of the event that started it. */
  seq: number;
  graph: number;
  node: string;
  at: string;
  /** The lowest lane free when it started; held until `endedAt`. */
  lane: number;
  /** Lanes other rows held when it started, ascending. */
  rails: readonly number[];
  endedAt?: string;
} & (
  | {
      kind: "activation";
      phase: "prime" | "resume";
      /** Messages read per inbound edge, and published per outbound edge while it was open. */
      reads: readonly EdgeCount[];
      sends: readonly EdgeCount[];
      outcome?: "yield" | "final" | "return" | "error";
    }
  | {
      kind: "process";
      label: string;
      /** Lane of the node's activation open when the command started. */
      parent?: number;
      outcome?: ProcessInfo["outcome"];
      exitCode?: number | null;
    }
);
export type State = {
  graphs: Record<number, GraphInfo>;
  processes: Record<string, ProcessInfo>;
  cards: readonly Card[];
  trace: readonly TraceRow[];
  /** Trace index of each open row, by `a|graph|node` (activation) or `p|graph|node|process` (command). */
  open: Record<string, number>;
  log: FrontendEvent[];
};
type Lanes = Pick<State, "trace" | "open">;

export const EMPTY: State = {
  graphs: {},
  processes: {},
  cards: [],
  trace: [],
  open: {},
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

/** A command's state as shown: `running`, `exit 0`, or how it failed. */
export function processStatus(
  info: Pick<ProcessInfo, "endedAt" | "outcome" | "exitCode">,
): { tone: "running" | "ok" | "error"; text: string } {
  if (info.endedAt === undefined) return { tone: "running", text: "running" };
  if (info.outcome === "exit" && info.exitCode === 0)
    return { tone: "ok", text: "exit 0" };
  return {
    tone: "error",
    text:
      info.outcome === "exit" ? `exit ${info.exitCode}` : (info.outcome ?? ""),
  };
}

/** The span between two ISO times: `412ms`, `6.3s`, `12m 52s`, `1h 04m`. */
export function elapsed(from: string, to: string): string {
  const ms = Date.parse(to) - Date.parse(from);
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.floor(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** A command label without its `env` wrapper, option flags and directories: `python cohorts.py prepare`. */
export function commandName(label: string): string {
  const words = label.split(/\s+/).filter(Boolean);
  let start = 0;
  if (/(^|\/)env$/.test(words[0] ?? "")) {
    start = 1;
    for (let word = words[start]; word !== undefined; word = words[start]) {
      if (word === "-C" || word === "-u") start += 2;
      else if (word.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
        start += 1;
      else break;
    }
  }
  const name = words
    .slice(start)
    .filter((word) => !word.startsWith("-"))
    .map((word) => word.slice(word.lastIndexOf("/") + 1))
    .filter(Boolean)
    .join(" ");
  return name || label;
}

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

const graphemes = new Intl.Segmenter();

/** At most `max` UTF-16 units of `text` plus an ellipsis; a grapheme crossing the cut is dropped whole. */
export function truncate(text: string, max = 120): string {
  if (text.length <= max) return text;
  let end = 0;
  // Where the crossing grapheme starts depends on no text past the code point at `max`.
  // Iterates because JavaScriptCore's `containing(max)` misses a boundary before an emoji.
  for (const { segment } of graphemes.segment(text.slice(0, max + 2))) {
    if (end + segment.length > max) break;
    end += segment.length;
  }
  return `${text.slice(0, end)}…`;
}

const PROCESS_LABEL_LIMIT = 160;

/** `label` in at most `PROCESS_LABEL_LIMIT` UTF-16 units, ellipsis included. */
export function processLabel(label: string): string {
  return label.length > PROCESS_LABEL_LIMIT
    ? truncate(label, PROCESS_LABEL_LIMIT - 1)
    : label;
}

const summaryOf = (payload: unknown): string => {
  const text = isTask(payload)
    ? `${payload.kind}: ${payload.text}`
    : typeof payload === "string"
      ? payload
      : JSON.stringify(payload);
  return truncate(text);
};

const freeLane = (held: readonly number[]): number => {
  let lane = 0;
  while (held.includes(lane)) lane++;
  return lane;
};

const heldLanes = ({ trace, open }: Lanes): number[] =>
  Object.values(open)
    .flatMap((index) => trace[index]?.lane ?? [])
    .sort((a, b) => a - b);

/** `counts` with one more message on `edge`. */
const tally = (counts: readonly EdgeCount[], edge: string): EdgeCount[] =>
  counts.some((entry) => entry.edge === edge)
    ? counts.map((entry) =>
        entry.edge === edge ? { edge, count: entry.count + 1 } : entry,
      )
    : [...counts, { edge, count: 1 }];

/** End the open row `key`; always a fresh two-field object, safe to spread into a `State`. */
function endRow(
  { trace, open }: Lanes,
  key: string,
  end: (row: TraceRow) => TraceRow,
): Lanes {
  const index = open[key];
  if (index === undefined) return { trace, open };
  return {
    trace: trace.map((row, i) => (i === index ? end(row) : row)),
    open: Object.fromEntries(
      Object.entries(open).filter(([other]) => other !== key),
    ),
  };
}

/** Cards after an activation's reads: each edge's oldest waiting cards start, first in first out; a delivery with no waiting card gets one. */
function startCards(
  state: State,
  { graph, node, at, messages }: Extract<FrontendEvent, { kind: "activation" }>,
): readonly Card[] {
  if (messages.length === 0) return state.cards;
  // shortcut: every activation and step scans all cards, done ones included; index the live ones when runs reach ~100k messages
  const cards = [...state.cards];
  for (const { edge, payloads } of messages) {
    let next = 0;
    for (const payload of payloads) {
      while (next < cards.length) {
        const card = cards[next];
        if (
          card?.status === "waiting" &&
          card.graph === graph &&
          card.to === node &&
          card.edge === edge
        )
          break;
        next++;
      }
      const waiting = cards[next];
      if (waiting !== undefined)
        cards[next++] = { ...waiting, status: "running", startedAt: at };
      else
        cards.push({
          id: cards.length,
          graph,
          edge,
          from: state.graphs[graph]?.links.find(
            (link) => link.to === node && link.id === edge,
          )?.from,
          to: node,
          status: "running",
          failed: false,
          payload,
          summary: summaryOf(payload),
          startedAt: at,
        });
    }
  }
  return cards;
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
    case "publish": {
      const { graph, node, edge, payload } = event;
      const to = state.graphs[graph]?.links.find(
        (link) => link.from === node && link.id === edge,
      )?.to;
      const index = state.open[`a|${graph}|${node}`];
      return {
        ...base,
        cards:
          to === undefined
            ? state.cards
            : [
                ...state.cards,
                {
                  id: state.cards.length,
                  graph,
                  edge,
                  from: node,
                  to,
                  status: "waiting",
                  failed: false,
                  payload,
                  summary: summaryOf(payload),
                  queuedAt: event.at,
                },
              ],
        trace:
          index === undefined
            ? state.trace
            : state.trace.map(
                (row, i): TraceRow =>
                  i === index && row.kind === "activation"
                    ? { ...row, sends: tally(row.sends, edge) }
                    : row,
              ),
      };
    }
    case "activation": {
      const { graph, node } = event;
      const rails = heldLanes(state);
      return {
        ...base,
        graphs: withLive(state.graphs, graph, node, "running"),
        cards: startCards(state, event),
        trace: [
          ...state.trace,
          {
            kind: "activation",
            seq: event.seq,
            graph,
            node,
            at: event.at,
            lane: freeLane(rails),
            rails,
            phase: event.phase,
            reads: event.messages.map(({ edge, payloads }) => ({
              edge,
              count: payloads.length,
            })),
            sends: [],
          },
        ],
        open: { ...state.open, [`a|${graph}|${node}`]: state.trace.length },
      };
    }
    case "step": {
      const { graph, node, outcome, at } = event;
      const failed = outcome === "error";
      return {
        ...base,
        graphs: withLive(
          state.graphs,
          graph,
          node,
          failed ? "error" : outcome === "yield" ? "waiting" : "done",
        ),
        cards: state.cards.map(
          (card): Card =>
            card.status === "running" &&
            card.graph === graph &&
            card.to === node
              ? { ...card, status: "done", failed, endedAt: at }
              : card,
        ),
        ...endRow(
          state,
          `a|${graph}|${node}`,
          (row): TraceRow =>
            row.kind === "activation" ? { ...row, endedAt: at, outcome } : row,
        ),
      };
    }
    case "process": {
      const { graph, node, process, at } = event;
      const key = `${graph}|${node}|${process}`;
      const seen = state.processes[key] !== undefined;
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
      let lanes: Lanes = { trace: state.trace, open: state.open };
      if (!seen) {
        const rails = heldLanes(state);
        const owner = state.open[`a|${graph}|${node}`];
        lanes = {
          trace: [
            ...state.trace,
            {
              kind: "process",
              seq: event.seq,
              graph,
              node,
              at,
              lane: freeLane(rails),
              rails,
              label: info.label,
              parent:
                owner === undefined ? undefined : state.trace[owner]?.lane,
            },
          ],
          open: { ...state.open, [`p|${key}`]: state.trace.length },
        };
      }
      if (event.phase === "end") {
        const { outcome, exitCode } = event;
        lanes = endRow(
          lanes,
          `p|${key}`,
          (row): TraceRow =>
            row.kind === "process"
              ? { ...row, endedAt: at, outcome, exitCode }
              : row,
        );
      }
      return {
        ...base,
        processes: { ...state.processes, [key]: info },
        trace: lanes.trace,
        open: lanes.open,
      };
    }
    default:
      return base;
  }
}
