import { Database } from "bun:sqlite";
import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DataflowGraph,
  type DataflowTracer,
  type NodeGenerator,
  NodeId,
  TriggerRule,
  UNBOUNDED,
  Width,
} from "dataflow-engine";
import { type FrontendEvent, JuncoFrontend } from "junco-frontend";
import type { TSchema } from "typebox";
import { SqliteTracer } from "../src/index.ts";

const start = {
  process: "p1",
  at: "2026-01-01T00:00:00.000Z",
  phase: "start",
  label: "demo",
  command: "sh",
  args: [],
  cwd: "/",
  seed: "/",
} as const;
const only = NodeId.create("only");
function graphWith(tracers: readonly DataflowTracer[] = []) {
  const graph = new DataflowGraph<void, TSchema, number, never>(
    Width.create(1),
    UNBOUNDED,
    tracers,
  );
  graph.addNode({
    id: only,
    state: undefined,
    trigger: TriggerRule.always(),
    // biome-ignore lint/correctness/useYield: one terminal activation.
    step: async function* (): NodeGenerator<TSchema, number> {
      return 42;
    },
  });
  return graph;
}

test("the database holds the frontend's events in order under one session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "junco-sqlite-"));
  const path = join(dir, "state", "events.sqlite");
  const frontend = await JuncoFrontend.listen();
  try {
    const store = SqliteTracer.open(path);
    try {
      const graph = graphWith([frontend, store]);
      for (const t of graph.tracers) t.process?.(graph, only, start);
      await graph.evaluate((execute) =>
        execute([[{ id: only, inputs: new Map() }]]),
      );
      const served = (await (
        await fetch(`${frontend.url}/api/events`)
      ).json()) as FrontendEvent[];
      expect(served.map((e) => e.kind)).toEqual([
        "process",
        "graph",
        "run",
        "activation",
        "step",
        "run",
      ]);
      using reader = new Database(path, { readonly: true });
      const rows = reader
        .query<{ session: string; seq: number; body: string }, []>(
          "SELECT session, seq, body FROM events ORDER BY id",
        )
        .all();
      const stored: FrontendEvent[] = rows.map((r) => JSON.parse(r.body));
      const strip = ({ at, ...rest }: FrontendEvent) => rest;
      expect(stored.map(strip)).toEqual(served.map(strip));
      expect(stored[0].at).toBe(start.at);
      for (const [i, row] of rows.entries()) {
        expect(row.session).toBe(store.session);
        expect(row.seq).toBe(stored[i].seq);
      }
    } finally {
      store.close();
    }
  } finally {
    await frontend.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reopening appends a new session from seq 1, and closing stops recording", () => {
  const dir = mkdtempSync(join(tmpdir(), "junco-sqlite-"));
  const path = join(dir, "events.sqlite");
  const graph = graphWith();
  try {
    setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const a = SqliteTracer.open(path);
    try {
      a.process(graph, only, start);
      a.process(graph, only, start);
    } finally {
      a.close();
    }
    setSystemTime(new Date("2026-01-01T00:00:01Z"));
    const b = SqliteTracer.open(path);
    try {
      b.process(graph, only, start);
    } finally {
      b.close();
    }
    b.close();
    b.process(graph, only, start);
    using reader = new Database(path, { readonly: true });
    expect(
      reader.query("SELECT session, seq FROM events ORDER BY id").all(),
    ).toEqual([
      { session: a.session, seq: 1 },
      { session: a.session, seq: 2 },
      { session: b.session, seq: 1 },
    ]);
    expect(b.session > a.session).toBe(true);
  } finally {
    setSystemTime();
    rmSync(dir, { recursive: true, force: true });
  }
});
