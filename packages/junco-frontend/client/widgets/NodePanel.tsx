import { useState } from "react";
import type { FrontendEvent } from "../../server/events.ts";
import type { State } from "../state.ts";
import { ProcessList } from "./ProcessList.tsx";

const MAX_ROWS = 200;
const PART_SIZE = 1200;
type MessageEvent = Extract<FrontendEvent, { kind: "message" }>;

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

const preview = (text: string) =>
  text.length > 120 ? `${text.slice(0, 120)}…` : text;

function MessageBody({ text }: { text: string }) {
  if (text.length <= PART_SIZE) return <p className="message-text">{text}</p>;
  const parts = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + PART_SIZE, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const paragraph = window.lastIndexOf("\n\n");
      const cut =
        paragraph >= 0
          ? paragraph + 2
          : window.lastIndexOf("\n") + 1 || window.lastIndexOf(" ") + 1;
      if (cut) end = start + cut;
      else if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end--;
    }
    const part = text.slice(start, end);
    parts.push(
      <details className="message-part" key={start}>
        <summary>
          Part {parts.length + 1}: <span>{preview(part.trimStart())}</span>
        </summary>
        <p className="message-text">{part}</p>
      </details>,
    );
    start = end;
  }
  return parts;
}

function MessageDetails({ event }: { event: MessageEvent }) {
  const [open, setOpen] = useState(false);
  const { text, ...metadata } = event;
  return (
    <details
      className="node-message"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <strong>{event.role}</strong>{" "}
        <time dateTime={event.at}>{event.at.slice(11, 19)}</time>{" "}
        <span>{preview(text)}</span>
      </summary>
      {open && <MessageBody text={text} />}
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
  const messages: MessageEvent[] = [];
  const activity: FrontendEvent[] = [];
  for (
    let i = state.log.length - 1;
    i >= 0 && messages.length + activity.length < MAX_ROWS;
    i--
  ) {
    const event = state.log[i];
    if (
      !event ||
      event.graph !== graph ||
      !("node" in event) ||
      event.node !== node
    )
      continue;
    if (event.kind === "message") messages.push(event);
    else if (
      event.kind === "activation" ||
      event.kind === "step" ||
      event.kind === "tool"
    )
      activity.push(event);
  }
  return (
    <>
      <h3>
        g{graph}/{node} — {info?.live ?? "unknown"}
      </h3>
      {info?.description && <p>{info.description}</p>}
      <ProcessList state={state} graph={graph} node={node} />
      {messages.length > 0 && (
        <>
          <h4>Conversation ({messages.length})</h4>
          <ol className="node-conversation" aria-label="Conversation">
            {messages.reverse().map((event) => (
              <li key={event.seq}>
                <MessageDetails event={event} />
              </li>
            ))}
          </ol>
        </>
      )}
      {activity.length > 0 && <h4>Activity</h4>}
      {activity.map((event) => (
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
