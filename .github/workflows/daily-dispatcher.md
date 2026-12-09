---
name: Daily Dispatcher
description: Admits the daily repository tasks to the daily work-queue pool
on:
  schedule: daily
  workflow_dispatch:
permissions:
  contents: read
  copilot-requests: write
engine: copilot
tools:
  work-queue: true
  cli-proxy: true
  bash:
    - cat /tmp/gh-aw/agent/daily-plan.json
safe-outputs:
  dispatch-workflow:
    workflows: [daily-worker]
    target-ref: ${{ github.event.repository.default_branch }}
    max: 1
steps:
  - name: Stage the daily tasks
    uses: actions/github-script@v9.0.0
    with:
      script: |
        const fs = require("node:fs");
        const path = require("node:path");
        const { stagePlanIntents } = require(path.join(process.env.RUNNER_TEMP, "gh-aw/actions/work_queue_intents.cjs"));
        const date = new Date().toISOString().slice(0, 10);
        const tasks = [
          "failed-ci", "open-issues", "repo-health", "code-quality", "linting", "test-generation",
          "documentation", "code-simplification", "breaking-changes",
        ];
        // Date-keyed Work IDs: a second run on the same UTC day is a no-op.
        const plan = {
          version: 1,
          date,
          nodes: tasks.map(task => ({
            graph_id: `daily:${date}`,
            node_key: task,
            pool: "daily",
            worker_profile: "daily-worker",
            payload: { title: `Daily ${task} ${date}`, task, date },
          })),
        };
        fs.mkdirSync("/tmp/gh-aw/agent", { recursive: true });
        fs.writeFileSync("/tmp/gh-aw/agent/daily-plan.json", JSON.stringify(plan));
        stagePlanIntents(path.join(process.env.RUNNER_TEMP, "gh-aw/safeoutputs/work-queue/work-queue.intents.jsonl"), plan);
        core.info(`Daily cohort ${date}: ${tasks.join(", ")}`);
timeout-minutes: 15
strict: true
---

# Daily Dispatcher

The trusted preparation step already staged exactly one `submit` of the daily tasks. Do not submit, dispatch, edit intent files, reconstruct the plan, or call any safe output, including `noop` and `report_incomplete`. You only read and explain.

1. Read the plan: `cat /tmp/gh-aw/agent/daily-plan.json`.
2. Read the queue snapshot: `work-queue work_queue_read '{"pool":"daily","limit":32}'` (use the `work_queue_read` MCP tool when no `work-queue` CLI wrapper is advertised). A null `snapshot_sha` means the queue branch does not exist yet: an empty backlog. A tool error is a failure; report it, never describe it as an empty backlog.
3. Finish with a short status: the plan date, its `node_key`s, and that admission is a staged intent. The scheduled `work_queue_dispatch_daily` job in `agentics-maintenance.yml` launches one `daily-worker` run per task; no worker has run yet.
