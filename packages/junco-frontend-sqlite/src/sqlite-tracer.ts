import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { type FrontendEventBody, FrontendRecorder } from "junco-frontend";
import { DDL, events } from "./schema.js";

/** Appends Monitor events to SQLite; WAL mode lets readers follow a running workflow. */
export class SqliteTracer extends FrontendRecorder {
  readonly #sqlite: Database;
  readonly #db: BunSQLiteDatabase;
  /** ISO open time, shared by every event this tracer stores. */
  readonly session = new Date().toISOString();
  #seq = 0;
  #closed = false;

  private constructor(sqlite: Database) {
    super();
    this.#sqlite = sqlite;
    this.#db = drizzle({ client: sqlite });
  }

  static open(path: string): SqliteTracer {
    mkdirSync(dirname(path), { recursive: true });
    const sqlite = new Database(path, { create: true });
    try {
      sqlite.exec(
        "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;",
      );
      sqlite.exec(DDL);
      return new SqliteTracer(sqlite);
    } catch (error) {
      sqlite.close();
      throw error;
    }
  }

  protected override store(body: FrontendEventBody, at: string): void {
    if (this.#closed) return;
    const seq = ++this.#seq;
    this.#db
      .insert(events)
      .values({
        session: this.session,
        seq,
        at,
        kind: body.kind,
        graph: body.graph,
        run: "run" in body ? body.run : null,
        node: "node" in body ? body.node : null,
        body: { seq, at, ...body },
      })
      .run();
  }

  /** Stop recording; repeated closes have no effect. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#sqlite.close();
  }
}
