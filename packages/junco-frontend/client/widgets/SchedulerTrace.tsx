import { memo, useLayoutEffect, useRef } from "react";
import {
  commandName,
  type EdgeCount,
  elapsed,
  processStatus,
  type TraceRow,
} from "../state.ts";

/** Rows rendered; older ones stay in state. */
const MAX_ROWS = 500;
/** Lane width, and the marker's centre below the row's top edge, in px. */
const LANE = 14;
const MARK = 10;
const x = (lane: number): number => lane * LANE + LANE / 2;

const tally = (counts: readonly EdgeCount[]): string =>
  counts
    .map(({ edge, count }) => (count > 1 ? `${edge} ×${count}` : edge))
    .join(", ");

/** The graph's node colours: running, waiting after a yield, done, failed. */
const toneOf = (
  row: TraceRow,
): { tone: "running" | "waiting" | "ok" | "error"; text: string } => {
  if (row.kind === "process") return processStatus(row);
  if (row.outcome === undefined) return { tone: "running", text: "running" };
  if (row.outcome === "error") return { tone: "error", text: "error" };
  return {
    tone: row.outcome === "yield" ? "waiting" : "ok",
    text: row.outcome,
  };
};

/** What the scheduler ran, top to bottom: activations and the commands they started, one lane per thing running at once. */
export const SchedulerTrace = memo(function SchedulerTrace({
  trace,
  many,
}: {
  trace: readonly TraceRow[];
  /** Several graphs are known: prefix node names with their graph. */
  many: boolean;
}) {
  const list = useRef<HTMLOListElement>(null);
  /** The view follows new rows while the reader is at the bottom. */
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const element = list.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  });
  if (trace.length === 0) return <p className="muted">Waiting for a run…</p>;
  const hidden = Math.max(0, trace.length - MAX_ROWS);
  const rows = trace.slice(hidden);
  const lanes = rows.reduce(
    (count, row) =>
      Math.max(count, row.lane + 1, ...row.rails.map((lane) => lane + 1)),
    1,
  );
  return (
    <ol
      className="trace"
      ref={list}
      aria-label="Scheduler trace"
      onScroll={(event) => {
        const element = event.currentTarget;
        pinned.current =
          element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
    >
      {hidden > 0 && <li className="muted">{hidden} earlier rows not shown</li>}
      {rows.map((row, i) => {
        const next = rows[i + 1];
        // The next row's rails hold this lane only if this row is still open then.
        const below = next
          ? next.rails.includes(row.lane)
          : row.endedAt === undefined;
        const { tone, text } = toneOf(row);
        return (
          <li key={row.seq} className="trace-row" data-tone={tone}>
            <div className="trace-lanes" style={{ width: lanes * LANE }}>
              <svg aria-hidden="true">
                {row.rails.map((lane) => (
                  <line key={lane} x1={x(lane)} x2={x(lane)} y1="0" y2="100%" />
                ))}
                {below && (
                  <line x1={x(row.lane)} x2={x(row.lane)} y1={MARK} y2="100%" />
                )}
                {row.kind === "process" && row.parent !== undefined && (
                  <line
                    x1={x(row.parent)}
                    x2={x(row.lane)}
                    y1={MARK}
                    y2={MARK}
                  />
                )}
                {row.kind === "activation" ? (
                  <circle
                    className="trace-mark"
                    cx={x(row.lane)}
                    cy={MARK}
                    r="4"
                  />
                ) : (
                  <rect
                    className="trace-mark"
                    x={x(row.lane) - 3}
                    y={MARK - 3}
                    width="6"
                    height="6"
                    transform={`rotate(45 ${x(row.lane)} ${MARK})`}
                  />
                )}
              </svg>
            </div>
            <div className="trace-body">
              <div className="trace-head">
                {row.kind === "activation" ? (
                  <b className="trace-name" title={`g${row.graph}/${row.node}`}>
                    {many && <span className="muted">g{row.graph}/</span>}
                    {row.node}
                  </b>
                ) : (
                  <code className="trace-name" title={row.label}>
                    {commandName(row.label)}
                  </code>
                )}
                <span className="trace-status">{text}</span>
              </div>
              <div className="trace-meta muted">
                <time dateTime={row.at}>{row.at.slice(11, 19)}</time>
                {row.endedAt !== undefined &&
                  ` · ${elapsed(row.at, row.endedAt)}`}
                {row.kind === "process" && ` · ${row.node}`}
                {row.kind === "activation" &&
                  row.reads.length > 0 &&
                  ` ← ${tally(row.reads)}`}
                {row.kind === "activation" &&
                  row.sends.length > 0 &&
                  ` → ${tally(row.sends)}`}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
});
