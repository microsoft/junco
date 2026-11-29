import { test } from "bun:test";
import assert from "node:assert/strict";
import { contentText, fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
  type DataflowGraph,
  DataflowNodeError,
  type DataflowRunTrace,
  type DataflowTracer,
  EdgeId,
  NodeId,
} from "dataflow-engine";
import * as O from "fp-ts/lib/Option.js";
import { AssistantMessageSchema, Deterministic, type Task } from "junco";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import {
  approvedPlan,
  OssSearchTool,
} from "../examples/oss-committee/oss-committee.ts";
import { renderTask } from "../src/agent-node.ts";
import {
  request,
  type ScriptedReview,
  scriptedCommittee,
} from "./oss-committee.fixture.ts";

/** The emit nodes mint assignment ids with `Task.create`; read the id back from the rendered input. */
const taskIdOf = (input: string | undefined): string => {
  const id = JSON.parse(input!.slice(input!.lastIndexOf("Task: ") + 6)).taskId;
  assert.match(id, /^[0-9a-f-]{36}$/);
  return id;
};

const repositoryUrl = "https://github.com/tui-cs/Terminal.Gui";
/** The trimmed text of a dynamic YAML result, after checking it is a native assistant message. */
const textOf = (message: unknown) => {
  assert.ok(Value.Check(AssistantMessageSchema, message));
  return contentText(message.content).trim();
};
const rateLimited = () => new Response("rate limited", { status: 403 });
const emptySearch = () =>
  Response.json({ incomplete_results: false, items: [] });
const revise = (feedback: string): ScriptedReview => ({
  approved: false,
  feedback,
});
const approved: ScriptedReview = {
  approved: true,
  feedback: "Minimal, clean, and backed by well-trusted OSS.",
};
test("a round gates each member on the previous member's complete report", async () => {
  await using committee = await scriptedCommittee();
  const { execution, available, run } = await committee.open();
  const { graph } = execution;
  assert.deepEqual(available(), ["ResearchAssignment"]);
  assert.equal(committee.modelRequests.length, 0);
  await execution.step(); // the code node publishes the research assignment
  assert.deepEqual(available(), ["Librarian"]);
  await execution.step(); // prime the Librarian without starting its prompt
  assert.deepEqual(available(), ["Librarian"]);
  await execution.step(); // the Librarian searches and finishes; its outgoing value edges resolve
  const librarian = graph.result(NodeId.create("Librarian"));
  assert.ok(O.isSome(librarian));
  const librarianReport = textOf(librarian.value);
  assert.ok(librarianReport.includes(repositoryUrl));
  assert.ok(librarianReport.includes("GitHub-reported stars: 10000"));
  assert.deepEqual(available(), ["DesignAssignment"]);
  await execution.step(); // prime the validator without consuming the report
  assert.deepEqual(available(), ["DesignAssignment"]);
  await execution.step(); // validate the report and publish the design assignment
  assert.deepEqual(available(), ["Architect"]);
  assert.equal(committee.searchQueries.length, 1);
  assert.ok(!committee.searchQueries[0]!.includes(request));
  assert.match(committee.searchQueries[0]!, /terminal|tui|c#|csharp/i);
  assert.ok(!committee.modelRequests.includes("Architect"));

  await run();
  const architect = graph.result(NodeId.create("Architect"));
  assert.ok(O.isSome(architect));
  assert.ok(O.isNone(graph.result(graph.sink.id)), "unapproved output escaped");
  assert.deepEqual(available(), []);
  assert.equal(committee.memberInputs.Librarian.length, 1);
  assert.equal(committee.memberInputs.Architect.length, 1);
  assert.equal(
    committee.memberInputs.Librarian[0],
    renderTask({
      kind: "prompt",
      text: `Original request:\n${request}\n\nSearch public GitHub repositories using only generic technical terms, then report the available evidence and any research gaps.`,
      taskId: taskIdOf(committee.memberInputs.Librarian[0]),
      spec: "A research report citing public OSS evidence and stating its gaps.",
      deps: [],
      history: [],
    }),
  );
  assert.equal(
    committee.memberInputs.Architect[0],
    renderTask({
      kind: "prompt",
      text: `Original request:\n${request}\n\nLibrarian report:\n${librarianReport}`,
      taskId: taskIdOf(committee.memberInputs.Architect[0]),
      spec: "A design report grounded in the request and the Librarian report.",
      deps: [],
      history: [],
    }),
  );
  assert.equal(committee.memberInputs.Reducer.length, 1);
  assert.equal(
    committee.memberInputs.Reducer[0],
    renderTask({
      kind: "prompt",
      text: `Original request:\n${request}\n\nLibrarian report:\n${librarianReport}\n\nArchitect report:\n${textOf(architect.value)}`,
      taskId: taskIdOf(committee.memberInputs.Reducer[0]),
      spec: "One final recommendation reconciling the Librarian and Architect reports.",
      deps: [],
      history: [],
    }),
  );
  assert.ok(
    committee.modelRequests.indexOf("Reducer") >
      committee.modelRequests.indexOf("Architect"),
  );
  assert.deepEqual(committee.review.takeVerdict(), approved);
}, 5_000);

test("a failed lookup sends partial research to the Architect before the Librarian resumes", async () => {
  await using committee = await scriptedCommittee({
    lookups: [[rateLimited()]],
  });
  const { execution, available, run, librarian } = await committee.open();
  const { graph } = execution;
  let librarianRuns = 0;
  librarian.events.on("run_start", () => {
    librarianRuns++;
  });
  await execution.step(); // prepare the research assignment
  await execution.step(); // prime the Librarian
  await execution.step(); // failed lookup, then info, send and the real yield tool
  assert.equal(committee.search.searches(), 0);
  assert.equal(committee.search.failures(), 1);
  assert.equal(librarian.status, "suspended");
  assert.ok(O.isNone(graph.result(NodeId.create("Librarian"))));
  assert.deepEqual(available(), ["DesignAssignment"]);
  assert.ok(!committee.modelRequests.includes("Architect"));

  // The Librarian stays paused until the Architect returns from the partial research.
  for (
    let steps = 0;
    O.isNone(graph.result(NodeId.create("Architect")));
    steps++
  ) {
    assert.ok(steps < 10, "the Architect never finished");
    assert.equal(librarian.status, "suspended");
    assert.ok(!available().includes(NodeId.create("Librarian")));
    await execution.step();
  }
  assert.equal(librarian.status, "suspended");
  assert.deepEqual(available(), ["ResearchRelease"]);
  await execution.step(); // prime without consuming the Architect's completion
  await execution.step(); // only an accepted partial receives architect-finished
  assert.deepEqual(available(), ["Librarian"]);
  assert.ok(committee.memberInputs.Architect[0]?.includes("Partial research"));
  assert.ok(committee.memberInputs.Architect[0]?.includes("HTTP 403"));

  await run();
  assert.equal(librarianRuns, 1);
  assert.equal(committee.searchQueries.length, 1);
  assert.ok(
    committee.modelRequests.lastIndexOf("Librarian") >
      committee.modelRequests.indexOf("Architect"),
  );
  assert.ok(committee.memberInputs.Reducer[0]?.includes("HTTP 403"));
}, 5_000);

test("a policy pause before any partial send leaves the Librarian resumable", async () => {
  await using committee = await scriptedCommittee({
    lookups: [[rateLimited()]],
    policyPauseBeforeSend: true,
  });
  const { execution, available, run, librarian } = await committee.open();
  const { graph } = execution;
  await execution.step(); // prepare the research assignment
  await execution.step(); // prime the Librarian
  await execution.step(); // failed lookup, then a policy denial pauses the run
  assert.equal(committee.search.failures(), 1);
  assert.equal(librarian.status, "suspended");
  assert.deepEqual(available(), ["Librarian"]);
  assert.ok(O.isNone(graph.result(NodeId.create("Architect"))));
  await execution.step(); // policy continuation sends the partial and genuinely waits for input
  assert.equal(librarian.status, "suspended");
  assert.deepEqual(available(), ["DesignAssignment"]);

  await run();
  assert.ok(committee.memberInputs.Architect[0]?.includes("Partial research"));
  assert.ok(committee.memberInputs.Reducer[0]?.includes("HTTP 403"));
  assert.deepEqual(committee.review.takeVerdict(), approved);
}, 5_000);

test("a later failed lookup sends partial research even after an earlier search succeeded", async () => {
  await using committee = await scriptedCommittee({
    lookups: [[emptySearch(), rateLimited()]],
  });
  const plan = await committee.run();
  assert.equal(committee.search.searches(), 1);
  assert.equal(committee.search.failures(), 1);
  assert.ok(committee.memberInputs.Architect[0]?.includes("HTTP 403"));
  assert.ok(plan.includes("HTTP 403"));
}, 5_000);

test("a truncated closing report after a handoff never reaches the Reducer", async () => {
  await using committee = await scriptedCommittee({
    lookups: [[rateLimited()]],
    librarianStopReason: "length",
  });
  const {
    execution: { graph },
    run,
  } = await committee.open();
  const error = await run().catch((thrown: unknown) => thrown);
  assert.ok(
    error instanceof DataflowNodeError && error.nodeId === "ReviewAssignment",
  );
  assert.match(
    String(error.cause),
    /Librarian did not finish normally: length/,
  );
  const librarian = graph.result(NodeId.create("Librarian"));
  assert.ok(
    O.isSome(librarian) && Value.Check(AssistantMessageSchema, librarian.value),
  );
  assert.equal(librarian.value.stopReason, "length");
  assert.ok(O.isSome(graph.result(NodeId.create("Architect"))));
  assert.deepEqual(committee.memberInputs.Reducer, []);
  assert.ok(!committee.modelRequests.includes("Reducer"));
}, 5_000);

test("a truncated research report never reaches the Architect", async () => {
  await using committee = await scriptedCommittee({
    librarianStopReason: "length",
  });
  const {
    execution: { graph },
    run,
  } = await committee.open();
  const error = await run().catch((thrown: unknown) => thrown);
  assert.ok(
    error instanceof DataflowNodeError && error.nodeId === "DesignAssignment",
  );
  assert.match(
    String(error.cause),
    /Librarian did not finish normally: length/,
  );
  const librarian = graph.result(NodeId.create("Librarian"));
  assert.ok(
    O.isSome(librarian) && Value.Check(AssistantMessageSchema, librarian.value),
  );
  assert.equal(librarian.value.stopReason, "length");
  assert.ok(!committee.modelRequests.includes("Architect"));
  assert.ok(!committee.modelRequests.includes("Reducer"));
}, 5_000);

test("the design code node rejects missing searches and malformed partial handoffs before any model starts", async () => {
  const cases: { batch?: Task[]; failed?: boolean; error: RegExp }[] = [
    { error: /Librarian did not complete a valid GitHub OSS search/ },
    {
      batch: [],
      error: /Librarian must send exactly one partial research prompt/,
    },
    {
      batch: [
        {
          kind: "followUp",
          text: "partial",
          taskId: "partial",
          spec: "",
          deps: [],
          history: [],
        },
      ],
      error: /Librarian must send exactly one partial research prompt/,
    },
    {
      batch: [
        {
          kind: "prompt",
          text: "first",
          taskId: "first",
          spec: "",
          deps: [],
          history: [],
        },
        {
          kind: "prompt",
          text: "second",
          taskId: "second",
          spec: "",
          deps: [],
          history: [],
        },
      ],
      error: /Librarian must send exactly one partial research prompt/,
    },
    {
      failed: true,
      error:
        /Librarian must send its partial research after a failed GitHub lookup/,
    },
  ];
  for (const entry of cases) {
    await using committee = await scriptedCommittee({
      lookups: [[rateLimited()]],
    });
    const {
      execution: { graph },
    } = await committee.open();
    if (entry.failed)
      await assert.rejects(
        committee.search.tool.execute("failed-search", {
          query: "terminal UI",
        }),
      );
    const state = graph.getNode(NodeId.create("DesignAssignment"))!.state;
    assert.ok(state instanceof Deterministic);
    const body = state.step();
    await body.next(); // prime the actual registered code node, not a replacement test implementation
    await assert.rejects(
      body.next({
        messages:
          entry.batch === undefined
            ? new Map()
            : new Map([
                [EdgeId.create("Librarian~>DesignAssignment"), entry.batch],
              ]),
        values: new Map([
          [
            EdgeId.create("Librarian->DesignAssignment"),
            fauxAssistantMessage("Unsearched research"),
          ],
        ]),
      }),
      entry.error,
    );
    assert.equal(committee.modelRequests.length, 0);
  }
});

test("a valid empty search is reported without inventing a candidate", async () => {
  await using committee = await scriptedCommittee({
    lookups: [[emptySearch()]],
  });
  const plan = await committee.run();
  assert.ok(
    committee.memberInputs.Architect[0]?.includes(
      "No matching OSS libraries found",
    ),
  );
  assert.ok(plan.includes("No matching OSS libraries found"));
  assert.doesNotMatch(plan, /Terminal\.Gui|github\.com\/tui-cs/);
  assert.match(plan, /OSS[^\n]*unverified/i);
  assert.match(plan, /license[^\n]*unverified/i);
}, 5_000);

test("only a complete titled plan can be approved", () => {
  for (const message of [
    undefined,
    fauxAssistantMessage("# Truncated", { stopReason: "length" }),
    fauxAssistantMessage(" \n "),
    fauxAssistantMessage("No heading"),
  ]) {
    assert.throws(() => approvedPlan(message));
  }
  assert.equal(
    approvedPlan(fauxAssistantMessage("# Plan\nBody")),
    "# Plan\nBody",
  );
});

test("repository search sends only the scoped GitHub request and rejects invalid metadata", async () => {
  const controller = new AbortController();
  const searcher = new OssSearchTool(
    Object.assign(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        assert.equal(
          input,
          "https://api.github.com/search/repositories?q=terminal.gui%20library&per_page=5",
        );
        assert.equal(init?.method, "GET");
        assert.equal(
          new Headers(init?.headers).get("Accept"),
          "application/vnd.github+json",
        );
        assert.equal(init?.signal, controller.signal);
        return Response.json({ incomplete_results: false, items: [] });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  assert.equal(searcher.searches(), 0);
  const search = await searcher.tool.execute(
    "lookup",
    { query: "  terminal.gui library  " },
    controller.signal,
  );
  assert.deepEqual(
    JSON.parse(
      search.content[0]!.type === "text" ? search.content[0].text : "",
    ),
    { incomplete_results: false, repositories: [] },
  );
  assert.equal(searcher.searches(), 1);

  const invalid = new OssSearchTool(
    Object.assign(
      async () =>
        Response.json({
          incomplete_results: false,
          items: [
            {
              full_name: "spoof/repo",
              html_url: "https://github.com.evil.test/spoof/repo",
              description: null,
              language: "C#",
              archived: false,
              license: null,
              stargazers_count: 10_000,
              pushed_at: "2026-09-15T00:00:00Z",
            },
          ],
        }),
      { preconnect: fetch.preconnect },
    ),
  );
  await assert.rejects(
    invalid.tool.execute(
      "lookup",
      { query: "terminal tui" },
      controller.signal,
    ),
  );
  assert.equal(invalid.searches(), 0);
  assert.equal(invalid.failures(), 1);
});

test("repository search reports GitHub trust signals and rejects results without them", async () => {
  const item = {
    full_name: "tui-cs/Terminal.Gui",
    html_url: repositoryUrl,
    description: "Cross Platform Terminal UI toolkit for .NET",
    language: "C#",
    archived: false,
    license: { spdx_id: "MIT" },
    stargazers_count: 10_000,
    pushed_at: "2026-09-15T00:00:00Z",
  };
  const trusted = new OssSearchTool(
    Object.assign(
      async () => Response.json({ incomplete_results: false, items: [item] }),
      { preconnect: fetch.preconnect },
    ),
  );
  const result = await trusted.tool.execute("lookup", { query: "terminal ui" });
  assert.deepEqual(
    JSON.parse(
      result.content[0]!.type === "text" ? result.content[0].text : "",
    ),
    {
      incomplete_results: false,
      repositories: [
        {
          name: "tui-cs/Terminal.Gui",
          url: repositoryUrl,
          description: "Cross Platform Terminal UI toolkit for .NET",
          language: "C#",
          archived: false,
          stars: 10_000,
          pushedAt: "2026-09-15T00:00:00Z",
          reportedLicense: "MIT",
        },
      ],
    },
  );

  const { pushed_at: _pushedAt, ...withoutPush } = item;
  const untrusted = new OssSearchTool(
    Object.assign(
      async () =>
        Response.json({ incomplete_results: false, items: [withoutPush] }),
      { preconnect: fetch.preconnect },
    ),
  );
  await assert.rejects(
    untrusted.tool.execute("lookup", { query: "terminal ui" }),
  );
  assert.equal(untrusted.searches(), 0);
  assert.equal(untrusted.failures(), 1);
});

test("the Reducer sends the Librarian and Architect back until it approves", async () => {
  const markdownFeedback =
    "Research a maintained Markdown renderer instead of custom rendering.";
  const cacheFeedback =
    "  Drop the custom paging cache;\nuse the library's own scrolling.  ";
  await using committee = await scriptedCommittee({
    reviews: [revise(markdownFeedback), revise(cacheFeedback), approved],
  });
  const plan = await committee.run();
  assert.ok(plan.includes("Review round: 3"));
  assert.ok(!plan.includes("Review round: 1"));
  assert.equal(committee.searchQueries.length, 3);
  const { Librarian, Architect, Reducer } = committee.memberInputs;
  assert.ok(!Librarian[0]!.includes("Review feedback:"));
  for (const [index, feedback] of [markdownFeedback, cacheFeedback].entries()) {
    assert.equal(
      Librarian[index + 1],
      renderTask({
        kind: "prompt",
        text: `Original request:\n${request}\n\nReview feedback:\n${feedback}\n\nContinue investigating with new search_oss lookups using only generic technical terms, then report the updated evidence and any remaining research gaps.`,
        taskId: taskIdOf(Librarian[index + 1]),
        spec: "A research report citing public OSS evidence and stating its gaps.",
        deps: [],
        history: [],
      }),
    );
    assert.ok(
      Architect[index + 1]!.startsWith(
        `Original request:\n${request}\n\nReview feedback:\n${feedback}\n\nLibrarian report:\n`,
      ),
    );
  }
  assert.equal(Reducer.length, 3);
}, 5_000);

test("a round without a review verdict publishes nothing", async () => {
  await using committee = await scriptedCommittee({ reviews: ["skip"] });
  await assert.rejects(committee.run(), /did not record a review verdict/);
  assert.equal(committee.memberInputs.Reducer.length, 1);
}, 5_000);

test("a failed lookup in one round does not block a later normal round", async () => {
  await using committee = await scriptedCommittee({
    lookups: [[rateLimited()]],
    reviews: [revise("Retry the terminal UI research."), approved],
  });
  const sinks: unknown[] = [];
  const sessions = new Map<string, Set<unknown>>();
  const observer = new (class implements DataflowTracer {
    startRun<S, N extends TSchema, T, EH>(
      graph: DataflowGraph<S, N, T, EH>,
    ): DataflowRunTrace<N, T> {
      return {
        startNode: (id) => {
          if (["Librarian", "Architect", "Reducer"].includes(id)) {
            const seen = sessions.get(id) ?? new Set();
            seen.add(graph.getNode(id)!.state);
            sessions.set(id, seen);
          }
          return {
            end: (step) => {
              if (id === "$sink" && step.done) sinks.push(step.value);
            },
            fail() {},
          };
        },
        end() {},
        fail() {},
      };
    }
  })();
  const plan = await committee.run([observer]);
  assert.equal(sessions.size, 3);
  for (const seen of sessions.values()) assert.equal(seen.size, 1);
  assert.equal(sinks.length, 1);
  assert.equal(approvedPlan(sinks[0]), plan);
  assert.ok(plan.includes("Review round: 2"));
  assert.ok(plan.includes(repositoryUrl));
  assert.equal(committee.search.failures(), 1);
}, 5_000);

test("a second-round partial waits for this round's Architect even when the Librarian requested immediate resumption", async () => {
  const feedback = "Retry the public search and account for missing evidence.";
  await using committee = await scriptedCommittee({
    lookups: [[emptySearch()], [rateLimited()]],
    reviews: [revise(feedback), approved],
    waitForInput: false,
  });
  const plan = await committee.run();
  const requests = committee.modelRequests;
  assert.equal(committee.memberInputs.Architect.length, 2);
  assert.match(
    committee.memberInputs.Architect[1]!,
    /Partial research:.*\n.*HTTP 403/s,
  );
  assert.ok(committee.memberInputs.Architect[1]!.includes(feedback));
  assert.ok(
    requests.lastIndexOf("Architect") < requests.lastIndexOf("Librarian"),
  );
  assert.ok(
    requests.lastIndexOf("Librarian") < requests.lastIndexOf("Reducer"),
  );
  assert.ok(plan.includes("Review round: 2"));
  assert.ok(plan.includes("HTTP 403"));
  assert.ok(!plan.includes("Review round: 1"));
}, 5_000);

test("cancellation at Reducer settlement does not publish or start another round", async () => {
  await using committee = await scriptedCommittee();
  const controller = new AbortController();
  const reason = new Error("stop before publication");
  let published = false;
  const observer = new (class implements DataflowTracer {
    startRun<S, N extends TSchema, T, EH>(
      _graph: DataflowGraph<S, N, T, EH>,
    ): DataflowRunTrace<N, T> {
      return {
        startNode: (id) => ({
          end: (step) => {
            if (id === "Reducer" && step.done) controller.abort(reason);
            if (id === "$sink") published = true;
          },
          fail() {},
        }),
        end() {},
        fail() {},
      };
    }
  })();
  await assert.rejects(
    committee.run([observer], controller.signal),
    (error) => error === reason,
  );
  assert.equal(published, false);
  assert.equal(committee.memberInputs.Reducer.length, 1);
}, 5_000);
