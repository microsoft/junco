import type { FrontendEvent } from "../../server/events.ts";
import type { State } from "../state.ts";
import { ProcessList } from "./ProcessList.tsx";

const MAX_ROWS = 200;

const labelOf = (event: FrontendEvent): string => {
  switch (event.kind) {
    case "activation":
      return `activation ${event.phase}`;
    case "step":
      return `step ${event.outcome}`;
    case "tool":
      return `tool ${event.toolName} ${event.phase}`;
    default:
      return event.kind;
  }
};

function MessageDetails({ event }: { event: Extract<FrontendEvent, { kind: "message" }> }) {
  const { text, ...metadata } = event;
  return (
    <details className="node-message">
      <summary>
        {event.at.slice(11, 19)} {event.role}: <span>{text.length > 120 ? `${text.slice(0, 120)}…` : text}</span>
      </summary>
      <pre>{text}</pre>
      <details>
        <summary>Event metadata</summary>
        <pre>{JSON.stringify(metadata, null, 2)}</pre>
      </details>
    </details>
  );
}

/** What one node did and is doing: status and its newest activations, steps, messages and tool calls. */
export function NodePanel({
  state,
  graph,
  node,
}: {
  state: State;
  graph: number;
  node: string;
}) {
  const info = state.graphs[graph]?.nodes[node];
  const rows: FrontendEvent[] = [];
  for (let i = state.log.length - 1; i >= 0; i--) {
    const event = state.log[i];
    if (event === undefined) continue;
    if (
      (event.kind === "activation" ||
        event.kind === "step" ||
        event.kind === "tool" ||
        event.kind === "message") &&
      event.graph === graph &&
      event.node === node &&
      rows.length < MAX_ROWS
    )
      rows.push(event);
  }
  return (
    <>
      <h3>
        g{graph}/{node} — {info?.live ?? "unknown"}
      </h3>
      {info?.description && <p>{info.description}</p>}
      <ProcessList state={state} graph={graph} node={node} />
      {rows.map((event) => event.kind === "message" ? (
        <MessageDetails key={event.seq} event={event} />
      ) : (
        <details key={event.seq}>
          <summary>
            {event.at.slice(11, 19)} {labelOf(event)}
          </summary>
          <pre>{JSON.stringify(event, null, 2)}</pre>
        </details>
      ))}
    </>
  );
}
