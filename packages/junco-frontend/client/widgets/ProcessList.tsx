import { useState } from "react";
import type { ProcessInfo, State } from "../state.ts";
import { ProcessTerminal } from "./ProcessTerminal.tsx";

export function ProcessList({
  state,
  graph,
  node,
}: {
  state: State;
  graph: number;
  node: string;
}) {
  const processes = Object.values(state.processes)
    .filter((info) => info.graph === graph && info.node === node)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  if (processes.length === 0) return null;
  return (
    <>
      <h4>Processes</h4>
      {processes.map((info) => (
        <ProcessEntry key={info.key} info={info} />
      ))}
    </>
  );
}

function ProcessEntry({ info }: { info: ProcessInfo }) {
  const [open, setOpen] = useState(info.endedAt === undefined);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="muted">{info.startedAt.slice(11, 19)}</span>{" "}
        <b title={info.label}>
          {info.label.length > 160
            ? `${info.label.slice(0, 159)}…`
            : info.label}
        </b>{" "}
        {info.endedAt === undefined ? (
          <span className="running">running</span>
        ) : info.outcome === "exit" && info.exitCode === 0 ? (
          <span className="ok">exit 0</span>
        ) : (
          <span className="error">
            {info.outcome === "exit" ? `exit ${info.exitCode}` : info.outcome}
          </span>
        )}
      </summary>
      <pre>{`cwd: ${info.cwd}
seed: ${info.seed}
staged: ${info.stagedDir ?? "— (direct route)"}
started: ${info.startedAt}
ended: ${info.endedAt ?? "—"}
error: ${info.error ?? "—"}`}</pre>
      {open && (
        <ProcessTerminal output={info.output} received={info.received} />
      )}
    </details>
  );
}
