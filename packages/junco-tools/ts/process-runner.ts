import { randomUUID } from "node:crypto";
import {
  captureUsageContext,
  type DataflowProcessEvent,
  recordResourceMeasurement,
} from "dataflow-engine";
import type {
  NativeMux,
  NativeRunResult,
  NativeRunStarted,
} from "../native/index.js";

export type ProcessRequest = {
  readonly command: string;
  readonly args?: readonly string[];
  /** A directory inside the mux's seed. */
  readonly cwd: string;
  /** The process's complete environment (replaces, never merges). */
  readonly env: Record<string, string>;
  /** Orders this run behind earlier work under the same name; not a policy identity. */
  readonly principal: string;
  readonly label?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
};

export type ProcessResult = {
  readonly exitCode: number | null;
  readonly outcome: "exit" | "timeout";
  readonly stagedDir: string | undefined;
};

/** Runs literal argv through one marsh shell. Observer failures do not change the result.
 * Cancellation rejects with the signal's reason; marsh refusals reject after the end event. */
export async function runProcess(
  mux: NativeMux,
  request: ProcessRequest,
  observe: (event: DataflowProcessEvent) => void,
): Promise<ProcessResult> {
  const {
    command,
    args = [],
    cwd,
    env,
    principal,
    timeoutMs,
    signal,
  } = request;
  signal?.throwIfAborted();
  const words = [command, ...args];
  const line = words
    .map((word) => {
      if (word.includes("\0"))
        throw new TypeError(
          "runProcess: a command or argument must not contain NUL",
        );
      return `'${word.replaceAll("'", "'\\''")}'`;
    })
    .join(" ");
  const process = randomUUID();
  const at = () => new Date().toISOString();
  const startedAt = at();
  const emit = (event: DataflowProcessEvent) => {
    try {
      observe(event);
    } catch (error) {
      console.warn("runProcess observer failed:", error);
    }
  };
  let pending: DataflowProcessEvent[] | undefined = [];
  let stagedDir: string | undefined;
  const start = (info?: NativeRunStarted) => {
    if (!pending) return;
    stagedDir = info?.stagedDir;
    emit({
      phase: "start",
      process,
      at: startedAt,
      command,
      args,
      label: request.label ?? words.join(" "),
      cwd,
      seed: info?.seed ?? mux.seed,
      stagedDir,
    });
    for (const event of pending) emit(event);
    pending = undefined;
  };
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const output = (stream: keyof typeof decoders, bytes?: Buffer) => {
    const text = decoders[stream].decode(bytes, {
      stream: bytes !== undefined,
    });
    if (!text) return;
    const event: DataflowProcessEvent = {
      phase: "output",
      process,
      at: at(),
      stream,
      text,
    };
    if (pending) pending.push(event);
    else emit(event);
  };
  const onData =
    (stream: keyof typeof decoders) => (error: Error | null, bytes: Buffer) => {
      if (error) throw error;
      output(stream, bytes);
    };
  const usage = captureUsageContext();
  const run = mux.start(
    { command: line, cwd, env, principal, timeoutMs },
    onData("stdout"),
    usage?.report === undefined
      ? undefined
      : (error, bytes) => {
          if (error) throw error;
          recordResourceMeasurement("memory", bytes, usage);
        },
    onData("stderr"),
    (error, info) => {
      if (!error) start(info);
    },
  );
  const abort = () => run.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const flush = () => {
    start();
    output("stdout");
    output("stderr");
  };
  let result: NativeRunResult;
  try {
    result = await run.wait();
  } catch (error) {
    flush();
    emit({
      phase: "end",
      process,
      at: at(),
      outcome: "error",
      exitCode: null,
      error: String(error),
    });
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
  flush();
  if (result.cancelled || signal?.aborted) {
    emit({
      phase: "end",
      process,
      at: at(),
      outcome: "cancelled",
      exitCode: null,
    });
    throw signal?.aborted ? signal.reason : new Error("aborted");
  }
  const outcome = result.timedOut ? "timeout" : "exit";
  const exitCode = result.timedOut ? null : (result.exitCode ?? null);
  emit({ phase: "end", process, at: at(), outcome, exitCode });
  return { outcome, exitCode, stagedDir };
}
