# Agent guidance for junco-agent

Read [README.md](README.md) for setup and user-facing usage. This file describes the contracts to preserve when changing this repository.

## Scope and compatibility

- This is a private ESM TypeScript library. `JuncoAgent` implements `Agentic`: it composes a harness from Pi's `AgentHarness.create` and that harness's `main` lane, and adds a cooperative lifetime iterator over scheduling boundaries. It has no graph scheduler, persistence layer, capability checking, standalone agent CLI, native code, or Cargo manifest; `bun run cli <seed>` only launches Pi's CLI with the `junco-tools` extension. Graphs of agents live in the workspace root package [`junco`](../..). Never import from or depend on `../junco-runtime`.
- Pins: Bun `1.4.2` for package management and tests, TypeScript `7.0.2`, and every `@earendil-works/*` package at exactly `0.99.2` (`pi-agent-core` also forced through the workspace root's `overrides`). That is the Pi version `junco-tools` declares as its peer and the version the patch targets. Supported runtime: Linux x86-64 with glibc and Node.js `>=22.19.0`.
- Runtime dependencies are exactly the workspace packages `dataflow-engine` (usage budgets, node ids and graph views), `junco-tools` and `junco-mcp` (`workspace:*`, at `../<name>`), `pi-agent-core`, `pi-ai`, `pi-coding-agent` (Pi's login-backed `ModelRuntime`, also a `junco-tools` peer) and `typebox` (the task and message schemas). Never substitute a registry package or the old monorepo's tools package.
- Keep changes scoped to the request and preserve unrelated local work. Unless explicitly authorized, do not push, publish, edit `../junco-tools` from here, or create or mount Btrfs volumes.

## Source map

| Path | Responsibility |
| --- | --- |
| `src/agentic.ts` | The `Agentic` contract types, the runtime `TaskSchema` and `AssistantMessageSchema`, `Task.create`, and the active-tool and staged-prompt checks. |
| `src/junco-agent.ts` | `JuncoAgent`: model and tool adapters, run admission and settlement, pause recording and gating, the demand queue, status, abort, terminal close, the protected subclass hooks, subagents, and the `create`/`fromResolved` factories with their owned resources. |
| `src/tasks.ts` | `TaskScope`: the native `task` children of one run, their reports, retries and decisions. |
| `src/loop-guard.ts` | `LoopGuard`: the per-run fold that redirects, then holds, a stuck run. |
| `src/index.ts` | The public exports: agent types, task and message schemas, and the loop guard. `YieldTool`, `TaskTool`, `AssignedTaskTool` and their helpers and types are owned and exported by `junco-tools`. |
| `patches/@earendil-works%2Fpi-agent-core@0.99.2.patch` (from the workspace root, not this package) | The one canonical Pi patch, registered only by the workspace root's `package.json`. |
| `scripts/run-cli.sh` | Bun script launcher: enter the caller's dedicated Btrfs seed, exec pinned Pi `cli.js` with the installed `junco-tools` extension, and forward Pi arguments. |
| `test/harness.ts` | Offline scaffolding: `nativeOptions` (faux model, in-memory session, caller-supplied tools), `newAgent`, `countingTool` and step assertions. `scripted` comes from the workspace root's `test/support.ts`. |
| `test/junco-agent.test.ts` | Iterator ordering, pauses, queue delivery, abort, terminal close, compaction and navigation, usage limits, profiling, and saved Pi login/error behavior. |

`dist/`, `node_modules/`, `*.tsbuildinfo`, and `graphify-out/` are generated and ignored. Dependencies are locked by the workspace root's `bun.lock`.

## Build and verification commands

Install once at the junco workspace root, then run from `packages/junco-agent`:

```sh
bun install --frozen-lockfile    # at the workspace root
bun run build
bun run typecheck
bun run test
```

- Build `junco-tools` first. If its `dist/` or `native/junco_tools.linux-x64-gnu.node` is missing, run `bun run build` in `../junco-tools`, following its README. Do not change its Cargo configuration or backend from here.
- The workspace links `junco-tools` to `../junco-tools`, so its compiled output and native addon are read from there.
- `build` and `typecheck` invoke TypeScript directly. `tsconfig.json` includes only `src/**/*.ts`, so the tests are not type-checked. `verbatimModuleSyntax` is on.

## The Pi patch

- Only the workspace root's `package.json` registers the patch, under `patchedDependencies`. Change Pi only through `bun patch @earendil-works/pi-agent-core@0.99.2` and `bun patch --commit` there.
- The patch makes two behavior changes:
  1. **Prompt first.** On admission, `Lane` (`dist/harness/runtime/lane.js`) writes the prompt's entries before the pending input it captured. This applies to every run, with or without a hook.
  2. **Batch gate.** After delivering `turn_end`, `materializeReady` (`dist/harness/runtime/drive/tool-placement.js`) awaits the `after_tool_batch` hook with `lane`, `runId` and `toolResults`, before the next boundary consumes queued input. The hook fails closed: a throwing handler is reported and rethrown, not isolated.

## Lifetime invariants

1. `JuncoAgent` holds its harness and `main` lane privately; `events` and `hooks` are the harness's own objects. Models pass through a wrapper that adds the system instruction and snapshots each request; each tool passes through one adapter (`#adaptTool`) that binds the owner's counterpart, charges usage and records pause reasons. Tools run with `toolExecution: "sequential"`.
2. `prompt`, `skill` and `promptFromTemplate` reject `busy` while a prompt is staged, a run is admitted, or an abort or compaction is pending, and publish nothing. `#admit` creates one run, which calls the lane's `accept`, then `drive`, then joins its tasks; `#settle` publishes exactly one `settled` or `failed` boundary for it, including when `accept` fails.
3. Pause reasons belong to their run and tool batch, keyed by tool call id. Three sources record them: a successful call of a genuine `new YieldTool()` (checked with `isYieldTool`, never by name), an error satisfying `isMarshPolicyDenied` (a code check, never message text), and a hold by the configured `loopGuard`; `task` never pauses. `#onTurnEnd` orders them by the batch's tool results and publishes one held yield, not yet readable. The same operation's `after_tool_batch` hook makes it readable through `#readyYield`, then awaits its gate. A stopping run publishes no pause.
4. Demands are served strictly in order. A demand takes the oldest unread boundary; only with none does it resume the oldest consumed pause or start the staged prompt. Without a demand every gate stays shut until abort or close releases it.
5. `abort()` marks the current run stopping, drops its unread pause and releases its gate, then starts the lane's abort, the run's task-scope stop and `abortDependents()` before awaiting any. It joins all three and the run's drive, and returns the cleared inputs as `clearedSteer` and `clearedFollowUp`, including input queued while idle. It never closes resources.
6. Terminal close is one shared operation: it rejects run-starting and mutating calls from its first instant, starts the lane's abort, the current run's task-scope stop and `closeDependents()` without awaiting any, releases every gate, joins those three, drains every tracked operation, closes the harness (and with it the session), then releases owned resources exactly once. Failures aggregate in that order. Both `abort()` and close stop the task scope themselves, so a subclass hook skipping `super` cannot leak task children.
7. Explicit `tools` are additions: they replace only same-name defaults, and `tool_block` is what removes a default. Without a supplied collection, the native addon loads only through `ToolCollection.create`, when some native default is neither blocked nor replaced or an MCP definition is nonempty; the `junco-tools` and `junco-mcp` root imports load no addon. Both factories expand `JuncoMcpTools` sources in order before construction and record each connection as factory-owned; release closes them in reverse, then the agent's collection binding, then a collection it created, then the session repository. A supplied `collection` is borrowed: `initialize` binds it once with `collection.bind()`, whose binding holds its own lease, and a collection's mux closes only on its final release. Factories own only what they create, plus a supplied session, whose ownership transfers. Provider/model ID strings resolve through Pi's `ModelRuntime`, optionally shared via `models`; require the selected provider's saved Pi credential and resolve/refresh it before allocating default sessions/tools. Never start an interactive login or fall back to Copilot CLI credentials: missing/unusable credentials must tell the user to run `/login` in Pi. `fromResolved` remains caller-authenticated.
8. `createSubagents` validates every option before creating a child, gives each child its own `MemorySessionRepo`, and never shares a live MCP client: it reconnects the per-call snapshot of every recorded `McpSourceRegistration` and rebinds the selected tools by `getJuncoMcpToolIdentity`, never by published name. Children share the parent's actual `ToolCollection`, and so its policy, each through its own binding and policy owner; only the last release closes the collection's mux. Children never receive the caller's hooks, subscriptions, transcript, node context, task scope, task policy, failure policy, subagent observer or assigned batch: an `AssignedTaskTool.is` tool is replaced by a fresh `new TaskTool()`. Children `createSubagents` returns are caller-owned; only those a native `task` admission acquires belong to the admitting run's `TaskScope` (`src/tasks.ts`), which starts them at admission, closes each before handling its outcome and joins all of them before the run settles, aborts or closes.
9. A `setTaskPolicy` policy runs inside every `task` launch (never a retry/ignore decision), after input validation and before the host: its throw is a tool error, never a pause or a run failure.
10. Task reports are authenticated by native queued-entry id (`message_end`), never by parsing message text; a fatal task failure is latched on the run and rethrown once its native drive ends (Pi isolates hook errors), and the `before_run_end` hook never throws or returns a follow-up.
11. Assigned-batch admission state lives on the agent, never the shared tool: one `#taskAdmitted` flag, set only after the host fulfils and before handle-count checks, result serialization or hooks can fail, so no malformed receipt reopens the batch; a host rejection leaves it unset. Sequential `task` execution is what rules out overlapping launches. `setTaskBatch` rejects once it is set.
12. `SubagentObserver.acquiring` runs before any `createSubagents` allocation and `acquired` per child after allocation, before the batch returns; a throw from either rejects the batch with every created child closed.
13. Cleanup aggregates (failed construction, initialization cleanup, `createSubagents` rollback) throw an `AggregateError`, primary failure first, cleanup failures after it.

## Tests and operational boundaries

- The suite is offline. Pi's `fauxProvider` supplies model turns; use response factories to inspect a request's context and keep assertions outside them, because faux turns a thrown assertion into a model error.
- Synchronize with `Promise.withResolvers` gates, never sleeps. `setImmediate` flushes appear only to show that nothing progressed. Lifecycle tests use a `5_000` ms timeout to detect a stuck gate or close.
- Assert observable behavior — steps, statuses, request contexts, execution and request counts, signals, file contents and session state — never wording, spies or wiring.
- Verify the patch's two changes with the `queue modes switched` (prompt first) and `turn_end subscribers` (gate before queued input) tests: `bun test ./test/junco-agent.test.ts -t 'queue modes switched|turn_end subscribers'`.
- Verify the native default path only against a disposable dedicated Btrfs seed. Never use an ordinary directory or the home subvolume, never use sudo or mount an image, and without a suitable seed report the default path as unverified.
- Tests and verification never use live LLM credentials.
