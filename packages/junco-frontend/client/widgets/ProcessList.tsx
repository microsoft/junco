import { useState } from "react";
import { type ProcessInfo, processStatus, type State } from "../state.ts";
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
  const status = processStatus(info);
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
        <span className={status.tone}>{status.text}</span>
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
