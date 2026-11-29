import { existsSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import express, { type Express, type Response } from "express";
import type { FrontendEventBody } from "./events.js";
import { FrontendRecorder } from "./recorder.js";

/** A non-negative integer `after` cursor, or `undefined` when `raw` is not one. */
const cursorOf = (raw: unknown): number | undefined => {
  const after = Number(raw ?? 0);
  return Number.isSafeInteger(after) && after >= 0 ? after : undefined;
};

/** The built client: `dist/client` beside `server/` when run from source, `../client` when run from `dist/server`. */
const clientDir = ["../dist/client/", "../client/"]
  .map((dir) => fileURLToPath(new URL(dir, import.meta.url)))
  .find((dir) => existsSync(`${dir}index.html`));

/**
 * A tracer that logs graph runs, activations, agent tool calls and messages in memory and serves
 * that log (`GET /api/events?after=N`, SSE `GET /api/events/stream`) with the monitoring client.
 */
export class JuncoFrontend extends FrontendRecorder {
  // shortcut: the log is unbounded in memory, add a ring buffer when a run outgrows RAM
  /** Serialized events; entry `i` has `seq` `i + 1`. */
  readonly #events: string[] = [];
  readonly #clients = new Set<Response>();
  #url = "";
  /** Set by `listen`, the only way to construct a frontend. */
  #server!: Server;
  #closing: Promise<void> | undefined;

  private constructor() {
    super();
  }

  /** Start serving on `host:port` (default `127.0.0.1`, an ephemeral port). */
  static async listen(
    options: { port?: number; host?: string } = {},
  ): Promise<JuncoFrontend> {
    const { port = 0, host = "127.0.0.1" } = options;
    const frontend = new JuncoFrontend();
    const app = frontend.#app();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const server = app.listen(port, host, (error) =>
      // Bun's node:http passes `null`, Node `undefined`.
      error ? reject(error) : resolve(),
    );
    await promise;
    frontend.#server = server;
    frontend.#url = `http://${host}:${(server.address() as AddressInfo).port}`;
    return frontend;
  }

  /** The server's base URL, e.g. `http://127.0.0.1:4310`. */
  get url(): string {
    return this.#url;
  }

  #app(): Express {
    const app = express();
    app.get("/api/events", (req, res) => {
      const after = cursorOf(req.query.after);
      if (after === undefined) {
        res.status(400).json({ error: "after must be a non-negative integer" });
        return;
      }
      res.type("json").send(`[${this.#events.slice(after).join(",")}]`);
    });
    app.get("/api/events/stream", (req, res) => {
      const after = cursorOf(req.get("Last-Event-ID") ?? req.query.after);
      if (after === undefined) {
        res.status(400).json({ error: "after must be a non-negative integer" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.flushHeaders();
      for (const [i, data] of this.#events.slice(after).entries())
        res.write(`id: ${after + i + 1}\ndata: ${data}\n\n`);
      this.#clients.add(res);
      req.on("close", () => this.#clients.delete(res));
    });
    if (clientDir !== undefined) app.use(express.static(clientDir));
    return app;
  }

  protected override store(body: FrontendEventBody, at: string): void {
    if (this.#closing !== undefined) return;
    const seq = this.#events.length + 1;
    const data = JSON.stringify({ seq, at, ...body });
    this.#events.push(data);
    for (const client of this.#clients)
      client.write(`id: ${seq}\ndata: ${data}\n\n`);
  }

  /** Stop logging, end every event stream and stop the server; idempotent. */
  close(): Promise<void> {
    if (this.#closing !== undefined) return this.#closing;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.#closing = promise;
    for (const client of this.#clients) client.end();
    this.#clients.clear();
    this.#server.close((error) => (error ? reject(error) : resolve()));
    this.#server.closeAllConnections();
    return promise;
  }
}
