import { useCallback, useEffect, useState } from "react";
import { useJuncoState } from "./api.ts";
import { DetailCallout } from "./widgets/DetailCallout.tsx";
import { GraphView, type NodeRef } from "./widgets/GraphView.tsx";
import { NodePanel } from "./widgets/NodePanel.tsx";
import { SchedulerTrace } from "./widgets/SchedulerTrace.tsx";
import { clampSplit, Splitter } from "./widgets/Splitter.tsx";
import { TaskBoard } from "./widgets/TaskBoard.tsx";
import { TaskPanel } from "./widgets/TaskPanel.tsx";

type Selection =
  | ({ kind: "node"; token: string } & NodeRef)
  | { kind: "task"; id: number }
  | undefined;

/** Shares of the Graph panel in the top row and of the top row in the grid. */
type Layout = { column: number; row: number };
const INITIAL_LAYOUT: Layout = { column: 0.75, row: 0.5 };
const LAYOUT_KEY = "junco-monitor-layout";

/** The layout this browser last left, or the initial one when none or a malformed one is stored. */
function storedLayout(): Layout {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "");
    if (
      typeof saved === "object" &&
      saved !== null &&
      "column" in saved &&
      typeof saved.column === "number" &&
      "row" in saved &&
      typeof saved.row === "number"
    )
      return { column: clampSplit(saved.column), row: clampSplit(saved.row) };
  } catch {
    // Nothing stored yet, or not JSON.
  }
  return INITIAL_LAYOUT;
}

export function App() {
  const state = useJuncoState();
  const [selected, setSelected] = useState<Selection>();
  const [layout, setLayout] = useState(storedLayout);
  useEffect(() => {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  }, [layout]);
  const selectNode = (ref: NodeRef, token: string) =>
    setSelected((current) =>
      current?.kind === "node" && current.token === token
        ? undefined
        : { kind: "node", token, ...ref },
    );
  const dismiss = useCallback(() => setSelected(undefined), []);
  const selectTask = useCallback(
    (id: number) =>
      setSelected((current) =>
        current?.kind === "task" && current.id === id
          ? undefined
          : { kind: "task", id },
      ),
    [],
  );
  const card = selected?.kind === "task" ? state.cards[selected.id] : undefined;
  const details =
    selected?.kind === "node"
      ? state.graphs[selected.graph]?.nodes[selected.node] && (
          <NodePanel
            state={state}
            graph={selected.graph}
            node={selected.node}
          />
        )
      : card && <TaskPanel card={card} state={state} />;
  if (selected && !details) setSelected(undefined);
  const selector =
    selected?.kind === "node"
      ? `g[data-node-anchor="${CSS.escape(selected.token)}"]`
      : selected && `button[data-card-id="${selected.id}"]`;
  return (
    <div className="app">
      <header>
        <h1>Junco Monitor</h1>
        <span className="muted">{state.log.length} graph events</span>
      </header>
      <main
        className="grid"
        style={{
          gridTemplateColumns: `minmax(0, ${layout.column}fr) 8px minmax(0, ${1 - layout.column}fr)`,
          gridTemplateRows: `minmax(0, ${layout.row}fr) 8px minmax(0, ${1 - layout.row}fr)`,
        }}
      >
        <section id="graph-panel" className="panel graph-panel">
          <h2>Graph</h2>
          <GraphView state={state} onSelect={selectNode} />
        </section>
        <Splitter
          orientation="vertical"
          label="Resize the graph and the scheduler trace"
          controls="graph-panel"
          value={layout.column}
          initial={INITIAL_LAYOUT.column}
          onChange={(column) =>
            setLayout((current) => ({ ...current, column }))
          }
        />
        <section id="trace-panel" className="panel trace-panel">
          <h2>Scheduler trace</h2>
          <SchedulerTrace
            trace={state.trace}
            many={Object.keys(state.graphs).length > 1}
          />
        </section>
        <Splitter
          orientation="horizontal"
          label="Resize the top row and the tasks"
          controls="graph-panel trace-panel"
          value={layout.row}
          initial={INITIAL_LAYOUT.row}
          onChange={(row) => setLayout((current) => ({ ...current, row }))}
        />
        <section className="panel tasks-panel">
          <h2>Tasks</h2>
          <TaskBoard cards={state.cards} onSelect={selectTask} />
        </section>
      </main>
      {selector && details && (
        <DetailCallout
          key={selector}
          selector={selector}
          label={selected?.kind === "node" ? "Node details" : "Task details"}
          onDismiss={dismiss}
        >
          {details}
        </DetailCallout>
      )}
    </div>
  );
}
