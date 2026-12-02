import { type Card, isTask, type State } from "../state.ts";
import { ProcessList } from "./ProcessList.tsx";

/** One message card: its route and times, then a task's spec, text, dependencies and provenance, or the raw payload. */
export function TaskPanel({ card, state }: { card: Card; state: State }) {
  const { payload } = card;
  return (
    <>
      <h3>
        {card.edge} — {card.failed ? "failed" : card.status}
      </h3>
      <p className="muted">
        g{card.graph} · {card.from ?? "?"} → {card.to}
        {isTask(payload) && ` · task ${payload.taskId}`}
      </p>
      <pre>{`queued: ${card.queuedAt ?? "—"}
started: ${card.startedAt ?? "—"}
ended: ${card.endedAt ?? "—"}`}</pre>
      {isTask(payload) ? (
        <>
          <h4>Spec</h4>
          <pre>{payload.spec}</pre>
          <h4>Text</h4>
          <pre>{payload.text}</pre>
          <h4>Deps</h4>
          <ul>
            {payload.deps.map((dep) => (
              <li key={dep}>{dep}</li>
            ))}
          </ul>
          <h4>History</h4>
          <table>
            <thead>
              <tr>
                <th>Node</th>
                <th>Received</th>
                <th>Handoff</th>
              </tr>
            </thead>
            <tbody>
              {payload.history.map((entry, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: history is append-only; position is its identity.
                <tr key={i}>
                  <td>{entry.node}</td>
                  <td>{entry.desc}</td>
                  <td>{entry.handoff}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <>
          <h4>Payload</h4>
          <pre>{JSON.stringify(payload, null, 2)}</pre>
        </>
      )}
      <ProcessList state={state} graph={card.graph} node={card.to} />
    </>
  );
}
