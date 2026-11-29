import { test } from "bun:test";
import assert from "node:assert/strict";
import { runCombinePerKey } from "../examples/combine-per-key.ts";
import { ExampleTracer } from "../examples/tracing.ts";

test("cookbook: combine-per-key sum and multiply from same source", async () => {
  const tracers = ExampleTracer.create("cookbook/combine-per-key");
  const { sums, products, completed, sourceId } =
    await runCombinePerKey(tracers);
  assert.deepEqual(
    sums.map((r) => [r.key, r.value]),
    [
      ["a", 6],
      ["b", 30],
      ["c", 100],
    ],
  );
  assert.deepEqual(
    products.map((r) => [r.key, r.value]),
    [
      ["a", 6],
      ["b", 200],
      ["c", 100],
    ],
  );
  assert.equal(completed.get(sourceId), "source done");
});
