import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { FrontendEvent } from "junco-frontend";

/** Monitor events in append order. Within a session, `seq` is the HTTP event cursor. */
export const events = sqliteTable("events", {
  id: integer("id").primaryKey(),
  session: text("session").notNull(),
  seq: integer("seq").notNull(),
  at: text("at").notNull(),
  kind: text("kind").notNull(),
  graph: integer("graph").notNull(),
  run: integer("run"),
  node: text("node"),
  body: text("body", { mode: "json" }).$type<FrontendEvent>().notNull(),
});

/** Initial schema for new event logs; opening an existing log never truncates it. */
export const DDL = `CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  graph INTEGER NOT NULL,
  run INTEGER,
  node TEXT,
  body TEXT NOT NULL
)`;
