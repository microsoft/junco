import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  FinalMessages,
  NodeGenerator,
  NodeYield,
  ParentView,
} from "dataflow-engine";
import { JuncoAgentError, type TaskSchema } from "junco-agent";
import type { ToolCollection } from "junco-tools";
import type { TSchema } from "typebox";
import { checkPolicy } from "./node-policy.js";

type Advance<N extends TSchema, T> = IteratorResult<
  NodeYield<N>,
  T | FinalMessages<N>
>;

type Body<N extends TSchema, T> = (
  signal: AbortSignal,
  collection?: ToolCollection,
) => NodeGenerator<N, T>;

/**
 * A deterministic graph node body: an async generator per run, speaking the engine's own
 * yield/view/result protocol, with a cooperative abort signal and close.
 *
 * `body(signal, collection)` is invoked on each {@link step} claim, or on the first direct advance.
 * The node borrows `collection`, holding its own lease from construction until {@link close}
 * finishes. The body may use its tools and mux but must never close it; take `collection.lease()`
 * to keep it beyond the coroutine. A pure coroutine needs no collection.
 *
 * Only one consumer may claim a run. Once it finishes, {@link step} can start a fresh run
 * (for example, on a value self-edge); direct advances do not restart a finished generator.
 * A dependent body normally begins with `let view = yield []`; a source may emit immediately.
 *
 * {@link abort} signals `signal` and joins the advance in flight. {@link close} additionally drains
 * the generator through `return()`, discarding any cleanup batches, then releases its collection
 * lease, and rejects every later advance. Neither can preempt a body that ignores its signal.
 */
export class Deterministic<
  N extends TSchema = typeof TaskSchema,
  T = AssistantMessage,
> implements NodeGenerator<N, T>
{
  readonly #controller = new AbortController();
  readonly #body: Body<N, T>;
  #generator: NodeGenerator<N, T> | undefined;
  #state: "unclaimed" | "active" | "finished" = "unclaimed";
  /** The latest advance still in flight. */
  #pending: Promise<Advance<N, T>> | undefined;
  #close: Promise<void> | undefined;
  readonly #lease: { close(): Promise<void> } | undefined;

  /** Aborted by {@link abort} or {@link close}; never replaced. */
  readonly signal: AbortSignal = this.#controller.signal;
  /** Authorization policy of this node; equals `collection.policy` when one is supplied. */
  readonly policy: ToolCollection["policy"];
  /** The borrowed collection handed to the body; never closed by the coroutine. */
  readonly collection: ToolCollection | undefined;

  /**
   * @throws {TypeError} for a missing policy, or a collection with another policy (policies
   *   compare by identity).
   */
  constructor(
    body: Body<N, T>,
    policy: ToolCollection["policy"],
    collection?: ToolCollection,
  ) {
    checkPolicy(policy, collection);
    this.policy = policy;
    this.collection = collection;
    this.#body = body;
    this.#lease = collection?.lease();
  }

  /**
   * Claim a fresh generator for this run.
   *
   * @throws {JuncoAgentError} `invalid_state` while another run is active, or `closed` after close.
   */
  readonly step = (): NodeGenerator<N, T> => {
    if (this.#close !== undefined)
      throw new JuncoAgentError("closed", "Deterministic is closed");
    if (this.#state === "active" || this.#pending !== undefined) {
      throw new JuncoAgentError(
        "invalid_state",
        "Deterministic coroutine already has a consumer",
      );
    }
    this.#start();
    return this;
  };

  next(...args: [] | [ParentView<N, T>]): Promise<Advance<N, T>> {
    return this.#advance(true, (generator) => generator.next(...args));
  }

  return(
    value: T | FinalMessages<N> | PromiseLike<T | FinalMessages<N>>,
  ): Promise<Advance<N, T>> {
    return this.#advance(false, (generator) => generator.return(value));
  }

  throw(error: unknown): Promise<Advance<N, T>> {
    return this.#advance(true, (generator) => generator.throw(error));
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  /**
   * Abort {@link signal} with `reason` and join the advance in flight. Its rejection with exactly
   * `signal.reason` is cancellation, not failure; any other error is preserved. After close has
   * started, joins that close instead.
   */
  abort(
    reason: unknown = new DOMException("Deterministic aborted", "AbortError"),
  ): Promise<void> {
    if (this.#close !== undefined) return this.#close;
    this.#controller.abort(reason);
    return this.#joinPending();
  }

  /**
   * Close once: signal pending work, join it, then return the generator — running its `finally`
   * blocks and discarding any batches they yield. Repeated calls join the same close. A sole failure
   * rejects as itself, several as an `AggregateError`.
   */
  close(): Promise<void> {
    if (this.#close !== undefined) return this.#close;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.#close = promise;
    // Installed before cleanup starts, so re-entrant calls join this close.
    this.#finishClose().then(resolve, reject);
    return this.#close;
  }

  #start(): NodeGenerator<N, T> {
    this.#state = "active";
    try {
      const body = this.#body;
      this.#generator = body(this.signal, this.collection);
      return this.#generator;
    } catch (error) {
      this.#state = "finished";
      throw error;
    }
  }

  #advance(
    guardFinished: boolean,
    request: (generator: NodeGenerator<N, T>) => Promise<Advance<N, T>>,
  ): Promise<Advance<N, T>> {
    if (this.#close !== undefined) {
      return Promise.reject(
        new JuncoAgentError("closed", "Deterministic is closed"),
      );
    }
    if (guardFinished && this.#state === "finished") {
      return Promise.reject(
        new JuncoAgentError(
          "invalid_state",
          "Deterministic coroutine has finished",
        ),
      );
    }
    let underlying: Promise<Advance<N, T>>;
    try {
      underlying = request(this.#generator ?? this.#start());
    } catch (error) {
      underlying = Promise.reject(error);
    }
    const tracked = underlying.then(
      (result) => {
        if (result.done === true) this.#state = "finished";
        return result;
      },
      (error: unknown) => {
        this.#state = "finished";
        throw error;
      },
    );
    this.#pending = tracked;
    const settle = (): void => {
      if (this.#pending === tracked) this.#pending = undefined;
    };
    tracked.then(settle, settle);
    // Close started while this advance ran: its batch or value would be cleanup output.
    return tracked.then((result) => {
      if (this.#close !== undefined) throw this.signal.reason;
      return result;
    });
  }

  async #joinPending(): Promise<void> {
    const pending = this.#pending;
    if (pending === undefined) return;
    try {
      await pending;
    } catch (error) {
      if (!(this.signal.aborted && error === this.signal.reason)) throw error;
    }
  }

  async #finishClose(): Promise<void> {
    const errors: unknown[] = [];
    if (!this.signal.aborted)
      this.#controller.abort(
        new DOMException("Deterministic closed", "AbortError"),
      );
    const pending = this.#pending;
    if (pending !== undefined) {
      try {
        await pending;
      } catch (error) {
        if (error !== this.signal.reason) errors.push(error);
      }
    }
    try {
      // The cleanup value is never published as a node result.
      if (this.#generator !== undefined) {
        let result = await this.#generator.return(undefined as T);
        while (result.done !== true) result = await this.#generator.next();
      }
    } catch (error) {
      errors.push(error);
    }
    this.#state = "finished";
    try {
      await this.#lease?.close();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Deterministic close failed");
  }
}
