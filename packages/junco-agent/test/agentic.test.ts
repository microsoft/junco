import { expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ParentView } from "dataflow-engine";
import {
  JuncoAgentError,
  resolveStagedPrompt,
  validateActiveTools,
} from "../src/index.ts";

const tool = (name: string) => ({ name }) as AgentTool;

const failure = (run: () => unknown): JuncoAgentError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(JuncoAgentError);
    return error as JuncoAgentError;
  }
  throw new Error("expected a JuncoAgentError");
};

test("validateActiveTools rejects duplicate and unknown active names", () => {
  const duplicate = failure(() =>
    validateActiveTools([tool("a"), tool("b")], ["a", "a"]),
  );
  expect(duplicate.code).toBe("invalid_argument");
  expect(duplicate.message).toBe("Duplicate active tool: a");
  const unknown = failure(() => validateActiveTools([tool("a")], ["z"]));
  expect(unknown.code).toBe("invalid_argument");
  expect(unknown.message).toBe("Unknown active tool: z");
});

test("validateActiveTools rejects duplicate tool names and accepts a valid selection", () => {
  const duplicate = failure(() =>
    validateActiveTools([tool("a"), tool("a")], []),
  );
  expect(duplicate.code).toBe("invalid_argument");
  expect(duplicate.message).toBe("Duplicate tool name: a");
  expect(() =>
    validateActiveTools([tool("a"), tool("b")], ["a", "b"]),
  ).not.toThrow();
});

test("resolveStagedPrompt returns a string or reads the view a function receives", () => {
  expect(resolveStagedPrompt("hi", undefined)).toBe("hi");
  const view = {} as ParentView<never, never>;
  let received: unknown;
  const text = resolveStagedPrompt((inputs) => {
    received = inputs;
    return "x";
  }, view as never);
  expect(text).toBe("x");
  expect(received).toBe(view);
});

test("resolveStagedPrompt rejects non-string results and missing inputs", () => {
  const notString = failure(() =>
    resolveStagedPrompt((() => 42) as never, {} as never),
  );
  expect(notString.code).toBe("invalid_argument");
  expect(notString.message).toBe("A prompt function must return a string");
  const missing = failure(() => resolveStagedPrompt(() => "x", undefined));
  expect(missing.code).toBe("invalid_state");
  expect(missing.message).toBe("A prompt function requires ParentView inputs");
});
