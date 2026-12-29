# Junco

Junco is a multi-agent system for policy-validated software engineering at scale. It separates the data dependency graph ("what work must be done") from a learned scheduler ("when and at what cost to do it") and policy ("what not to do"). A multi-agent system that is profiled, analyzed and optimized this way can match or beat other multi-agent frameworks on software engineering benchmarks at a fraction of the cost: on CooperBench, Junco solves 38/50 paired features versus 31/50 for the best existing team harness, and resolves tasks at $0.55 each versus $1.70 to $7.98 for other frameworks.

![Junco architecture: junco over dataflow-engine, junco-scheduler and the Pi layer (junco-agent on pi-coding-agent, and junco-tools with its 18 tools); junco-tools calls the Rust crates marsh and rust-graph; marsh checks every event with the Verus-verified junco-policy and hosts rmux-server, whose brush-core shells run inside Btrfs snapshots](assets/svg/architecture.svg)

## How to use

![Junco Monitor during a workflow run: the graph top to bottom, the scheduler trace growing beside it, and message cards moving from Waiting to Running to Done](assets/gif/junco-usage.gif)

### Prerequisites

Junco runs only on Linux, on Btrfs. Install:

- [Bun](https://bun.com/docs/installation) 1.4.2
- [Pi](https://docs.pi.dev/latest/quickstart), the agent harness Junco drives
- Rust 1.98.1 through [rustup](https://rust-lang.org/tools/install/)
- Clang and libbtrfsutil. On Ubuntu:

```sh
sudo apt-get update
sudo apt-get install --no-install-recommends \
  build-essential pkg-config clang libclang-dev llvm-dev \
  libbtrfsutil-dev zlib1g-dev ca-certificates curl git
```

### Prerequisites for observability

Junco's [Compose stack](docker-compose.yml) runs Grafana, Prometheus and Apache Iggy. On Ubuntu, install Docker Engine and the Compose plugin from [Docker's apt repository](https://docs.docker.com/engine/install/ubuntu/). Remove Ubuntu's `docker.io`, `docker-compose` and `docker-compose-v2` packages first if they are installed.

```sh
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update
sudo apt-get install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"   # log out and back in to run docker without sudo
docker compose version
```

Create Iggy's bootstrap credentials once as the user who runs Compose:

```sh
install -d -m 700 ~/.config/junco
(umask 077; set -C; pw=$(openssl rand -hex 32) && printf 'IGGY_ROOT_USERNAME=iggy\nIGGY_ROOT_PASSWORD=%s\n' "$pw" > ~/.config/junco/iggy.env)
docker compose up -d --wait iggy
```

Iggy publishes TCP port `8090` on `JUNCO_BIND_ADDRESS` and persists messages in `iggy_data`. Set `JUNCO_IGGY_ADVERTISED_ADDRESS` in `.env` to the IP or DNS name clients can reach. TCP is not encrypted; restrict access to trusted networks or configure TLS. Changing the credentials file does not rotate an existing account's password. Workflows that export traces to Opik need a separate Opik endpoint (`OPIK_URL_OVERRIDE`); Iggy does not accept Opik traces.

Prometheus keeps metrics for 15 days ([Prometheus configuration](telemetry/prometheus.yml)). Lost Grafana Live samples are not recovered. For a CooperBench campaign, the [CooperBench backfill](scripts/backfill-cooperbench.ts) reconstructs receipt-time snapshots and rates instead:

```sh
bun run scripts/backfill-cooperbench.ts --campaign <campaign-directory> --out <new-directory-outside-campaign>
```

It reads the campaign's `config.json` and each attempt's `.junco/profile_events.jsonl` and `.junco/telemetry.json`, and writes OpenMetrics files and a receipt without importing them into Prometheus. The training data that `JsonlRecorder` writes is not a replay input.

### Install

```sh
bun install --frozen-lockfile  # also builds the native addon
bun run install                # interactive: global CLIs plus the skills for the harnesses you pick
```

`bun run install` installs the `junco-profile-optimizer` CLI and copies the three skills into the harnesses you pick: GitHub Copilot CLI, Claude Code, Pi, OpenAI Codex or OpenCode.

### Set up a Btrfs subvolume

Marsh stages concurrent file access to prevent races, so Junco needs a Btrfs copy-on-write file system: either an existing Btrfs subvolume or a new loopback image. Agents work in a dedicated subvolume, the seed. Junco finds the seed that encloses the working directory and never creates one.

#### Existing Btrfs subvolume

The mount needs the option `user_subvol_rm_allowed`; Marsh refuses to run without it. Add the option to the mount's `/etc/fstab` entry to keep it after a reboot.

```sh
findmnt -T "$HOME/work" -o TARGET,FSTYPE,OPTIONS             # expect btrfs
sudo mount -o remount,user_subvol_rm_allowed /mount/target   # TARGET from findmnt
btrfs subvolume create "$HOME/work/seed"                     # clone your repository inside it
```

#### New Btrfs loopback

```sh
truncate -s 32G junco.img && mkfs.btrfs -q junco.img
sudo mount -o loop,user_subvol_rm_allowed,compress=zstd:1 junco.img /mnt/junco
sudo btrfs subvolume create /mnt/junco/seed && sudo chown "$USER" /mnt/junco/seed
```

### My first Junco workflow

A workflow has two files. `name.yml` declares the nodes, edges and triggers. `name.ts` builds it with `JuncoGraph.fromYaml(source, { args: { cwd }, parameters: { scheduler, ladder } })`, awaits `execution.run()` and closes the graph; `cwd` selects the seed. In [`examples/first`](examples/first), two agents answer one question by browsing with the Playwright MCP server, and a reviewer merges their answers:

```yaml
graph:
  name: First
  nodes:
    Goals:
      kind: emit
      spec: Both versions and release dates are stated, each with a cited source page.
      text: What are the current stable versions of Bun and of Rust, and when were they released? Cite the page you read each answer from.
    Bun:
      prompt: Answer the assignment in the following user message for Bun only, browsing from https://bun.sh with the playwright tools.
    Rust:
      prompt: Answer the assignment in the following user message for Rust only, browsing from https://www.rust-lang.org with the playwright tools.
    Reviewer:
      prompt: |-
        Merge the two answers below into one table of tool, version, release date and source URL. Keep a claim only if it cites a page.

        Bun:
        {{Bun->Reviewer}}

        Rust:
        {{Rust->Reviewer}}
  edges:
    - {from: Goals, to: Bun, kind: message, schema: {}}
    - {from: Goals, to: Rust, kind: message, schema: {}}
    - {from: Bun, to: Reviewer, id: Bun->Reviewer, kind: message, on: return, schema: {}}
    - {from: Rust, to: Reviewer, id: Rust->Reviewer, kind: message, on: return, schema: {}}
    - {from: Reviewer, to: $sink, schema: {}}
```

`Goals` sends the question once to each browser agent. `first.ts` maps a separate Playwright collection to each browser agent; `Reviewer` inherits the native default and gets neither browser. When both browser agents return, the reviewer consumes their reports through `{{Bun->Reviewer}}` and `{{Rust->Reviewer}}`.

`fromYaml` constructs and owns each agent. A YAML `prompt` supplies its reusable instruction; a promptless agent can instead receive input or have an instruction staged by a controller. `always` and resolved value cells remain true: driving an agent with either can make unbounded model calls. For a finite run, send a one-shot assignment from `kind: emit`, or trigger on a consumable `kind: message, on: return` edge as above. Reaching `$sink` does not stop other runnable nodes. `step()` advances one scheduling decision.

Set `repeat` on a YAML node to cap its work over the graph's lifetime. For example, `A: {prompt: Generate a unit test, trigger: always, repeat: 3}` runs the prompt at most three times **in total**, across all `step()` and `run()` calls. `repeat: 0` disables the node; omitting it leaves the node uncapped. A cap does not make a one-shot node run again, and it does not interrupt a prompt to limit its model turns.

The scheduler decides which queued messages a node reads: each `NodeModel` it selects lists those edges in `readEdges`. `schedules.select(snapshot, ids, strength?)` reads the edges from `schedules.plannedReads(snapshot, id)` by default, and `schedules.reads(assign, inner)` overrides them. `schedules.reads(() => [], schedules.parallel())` runs nodes without consuming any message. If a decision is invalid, the scheduler is asked again with `snapshot.lastError`, up to three attempts in all, and then the run throws.

An ordinary selected message reaches the agent as a separate user message in delivery order. `Task` text and images arrive as message content with a `Task:` JSON line (`taskId`, `spec`, `deps`, `history`); other payloads arrive as `JSON.stringify({ id, payload })`. A `{{edge}}` placeholder can read a retained value or render the products consumed from an `on: return` FIFO, joined with a blank line. Products rendered in the prompt are not also steered. Ordinary message edges cannot be interpolated.

Every workflow containing agents needs a model ladder and a native-backed tool collection for each role. `tools` maps qualified agent IDs to collections, not tool names to functions. An omitted role uses `collection` or, if none was supplied, one native default shared by all unmapped agents. Use `tool_block` in YAML for exact-name exclusions; blocking all tools does not skip collection acquisition. A workflow with no agents needs neither a ladder nor a native seed.

```ts
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { graph, JuncoGraph, mcp, schedules, syntax, type tools, tracer } from "junco";
import source from "./first.yml" with { type: "text" };

const models = await ModelRuntime.create();
const ladder = new schedules.ModelLadder(models, schedules.uniformLadder({ model: "github-copilot/claude-sonnet-5.5", thinking: "medium" }));
// --isolated: both servers would otherwise open the same on-disk browser profile; the second fails with "Browser is already in use".
// --no-sandbox: Chrome's sandbox chroots at launch, an effect Marsh cannot publish, so closing the collection would fail.
const playwright = { name: "playwright", type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest", "--headless", "--isolated", "--no-sandbox"] } as const;
let answer: string;
{
  await using lifetime = new AsyncDisposableStack();
  const tracers = tracer.TuiTracer.shared();
  for (const tui of tracers) lifetime.defer(() => tui.finish());
  const browsers = new Map<graph.NodeIdType, tools.ToolCollection>();
  for (const node of ["Bun", "Rust"]) {
    const collection = await new mcp.McpBuilder().add(playwright).build(process.cwd());
    browsers.set(graph.NodeId.create(node), lifetime.adopt(collection, (c) => c.close()));
  }
  const execution = await JuncoGraph.fromYaml(source, {
    args: { cwd: process.cwd(), tools: browsers, tracers },
    parameters: { scheduler: () => schedules.parallel(), ladder },
  });
  lifetime.defer(() => execution.graph.close());
  const results = await execution.run();
  answer = syntax.finalText(results.get(graph.NodeId.create("Reviewer")), "Reviewer");
}
console.log(answer);
```

For a nested agent, use `graph.NodeId.create("Child/Worker")`; escape a literal `~` or `/` in each ID segment as `~0` or `~1`. The same keys select `agentOptions` (for example, a distinct session or an error handler per role). Supplied sessions transfer to the builder even on failure; supplied collections remain yours to close after the graph. For a custom tool, create a collection with `ToolCollection.create(cwd, { policy, extend })` and map it only to authorized agents. See the [authoring reference](skills/junco-graph-create/SKILL.md#runner) for allowed options.

```sh
pi                                                      # once: `/login`, pick GitHub Copilot, quit
cd "$HOME/work/seed" && bun run /path/to/junco/examples/first/first.ts
```

`bun run build:examples` bundles the root examples from workspace sources without building the native addon. To run the [offline recursive example](examples/recursive-agency/recursive-agency.ts) elsewhere, copy all of `examples/dist` (including its shared chunks), make the three `@earendil-works/pi-*` peers and the built `junco-tools/native` export available to the bundle, and run `bun /path/to/bundle/recursive-agency/recursive-agency.js` from a writable Btrfs seed. Its models need no credentials; its agent collection still uses the native lock policy.

### Junco Monitor

The [web monitor](packages/junco-frontend/) shows the Graph and the Scheduler trace above a full-width Tasks board. Drag the bars between panels to resize them, or focus a bar and use the arrow keys, Home and End; double-click a bar to restore its split. Sizes persist in the browser. To try it without a model, `bun run frontend:dummy` runs a small fake build-and-test workflow and serves the Monitor on http://127.0.0.1:3000.

The Scheduler trace lists each node activation and each command it starts, oldest at the top, one lane per thing running at once; it follows new rows while scrolled to the bottom. The Tasks board shows one card per message queued on a message edge, in Waiting until its recipient reads it, Running while that activation is open, and Done after it ends (red when it failed). Click a card or graph node, or focus it and press Enter or Space, to open its live details without moving the board. Escape closes the details and returns focus to the trigger.

In node details, **Conversation** lists recorded messages oldest first, separate from tool and graph **Activity**. Each message expands or collapses independently. Long messages open as a list of parts: expand only the passages you want to read. **Event metadata** keeps the lane, sequence number, and other fields beside their message.

The Graph panel fits the whole diagram below the run label, sources at the top and sinks at the bottom.

Graphs have no execution observers by default. To keep a queryable log beside the live Monitor, open a `SqliteTracer` from `junco-frontend-sqlite` and pass `tracers: [frontend, store]`. Close both after the graph. The SQLite file appends each session and can be read while the workflow runs:

```sql
SELECT seq, at, kind, node, body FROM events
WHERE session = (SELECT max(session) FROM events) ORDER BY seq;
```

The database contains raw messages and tool I/O. Use a private state directory.

### The three skills

Installed skills answer plain requests; no slash command.

| Skill | Ask your harness to | What happens |
| --- | --- | --- |
| `junco-graph-create` | build "a multi-agent workflow", "fan-out/fan-in", "a Ralph loop", "committee rounds", "an agent pipeline" | Writes a runnable `name.yml` + `name.ts` pair from the standard workflows and schedulers in the [standard library](https://github.com/microsoft/junco/wiki/Standard-Library). |
| `junco-graph-optimizer` | "restructure", "decompose", "add a tournament to" or "prune" an existing graph | Rewrites the YAML topology from measured runs; models, scheduler and limits stay. |
| `junco-profile-optimizer` | "profile", "tune", "cheapen", "speed up" or "shrink" a workflow, "compare schedulers or model ladders" | Hill climbing over the unbounded space of models, thinking levels, scheduler configurations and limits (memory, CPU, tool calls), measuring each step, until the objective (USD, tokens, memory or a probe) converges while quality thresholds hold. |

<p>
<img src="assets/svg/graph-rewriting.svg" width="32%" alt="Graph rewriting: A and B, which both progress, become one worker C; R, which keeps backtracking, becomes R1, R2 and R3 with a fan-out and join">
<img src="assets/svg/parameter-optimization.svg" width="32%" alt="Parameter optimization loop: try parameters, run the rewritten graph, profile cost and quality, repeat; the adopted configuration costs $0.986 per run">
<img src="assets/svg/optimizer-cost-per-node.svg" width="32%" alt="Catalog USD per run for each agent role across the eight optimizer iterations; iteration 6 failed and has no point">
</p>

On the CooperBench pair the profile optimizer searched schedulers, model ladders and tool caps. GPT-6.1 Sol leading GPT-6 Luna workers cut the mean cost per run from $1.101 to $0.986 while resolving 5 of 5 pairs instead of 2 to 3.

## Results

### CooperBench

<p>
<img src="assets/svg/cooperbench-flash.svg" width="31%" alt="CooperBench flash, 50 pairs: Junco 38, CooperBench team harness 31, solo agent 24">
<img src="assets/svg/cooperbench-cost.svg" width="31%" alt="USD per solved pair on CooperBench core with solved count and wall time: Junco $0.55 (6/10, 9.7 min), claude_code ~$1.70 (5/10, 21 min), mini_swe_agent_v2 $2.23 (6/10, 24 min), openhands_sdk $7.98 (4/10, 16 min)">
<img src="assets/svg/workload-events.svg" width="36%" alt="Recorded problem events in CooperBench runs on LlamaIndex and Jinja: lost updates, stale state, other">
</p>

Two agents implement one pair of features on a shared checkout and succeed when both hidden suites pass on one merged tree. Junco's shared-worktree graph solved 38/50 in each of two independent runs; on CooperBench core the two-agent graph on claude-sonnet-5 spent $3.31 in total.

The problem events CooperBench records are lost updates and stale state, the two classes the ownership policy rejects. Recovering from one costs about 240K model tokens, about $4.7K across all of CooperBench.

### The policy validator

![Runtime policy validation: C reads package.json, R1 edits it, C's later edit is rejected and C must re-read](assets/svg/policy-validation.svg)

Every tool call is an event (agent, action, resource) checked against the policy and the history before it runs. The policy evaluation and history core is verified with Verus, and the engine is being integrated into Regorus, Azure's policy tool.

#### Checking is fast and policies are analyzable

<p>
<img src="assets/svg/lock.svg" width="32%" alt="Lock-policy decision runtime over committed trace lengths from 2^4 to 2^16 events, by operation; green points are grants and red points denials">
<img src="assets/svg/other.svg" width="32%" alt="Junco speedup over Dogwood and VeriMon on cold lock-policy replay at 16, 64, 256 and 1024 events">
<img src="assets/svg/regex-lib-cdf.svg" width="32%" alt="RegExLib inclusion latency CDF: all 90 sat cases complete by 45.50 ms, all 10 unsat cases by 6.79 ms">
</p>

Warm decisions: about 0.3 µs per read, under 0.2 ms per edit or remove at 65,536 committed events. Cold replay: 56 to 190 times faster than Dogwood and 47 to 169 times faster than VeriMon.

Policies are trace languages, so the same engine decides whether one policy subsumes another ($P \subseteq P'$), whether a policy accepts no trace or every trace ($P \subseteq \bot$, $\top \subseteq P$), and whether known good traces are allowed ($\{t_i\} \subseteq P$). The CDF covers the 100 RegExLib inclusion problems of the SMT-LIB regex benchmark.

## Further reading

- [`packages/dataflow-engine`](packages/dataflow-engine/README.md), [`packages/junco-tools`](packages/junco-tools/README.md), [`crates/marsh`](crates/marsh/README.md), [`crates/junco-policy`](crates/junco-policy/README.md).
- [`examples/`](examples): recursive agency, mixed, OSS committee, CaMeL, MCP, Verus loop, Yak shaver, CooperBench and SWE-bench.
- [Standard library wiki page](https://github.com/microsoft/junco/wiki/Standard-Library).
