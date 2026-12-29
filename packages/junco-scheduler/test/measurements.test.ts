import { test } from "bun:test";
import assert from "node:assert/strict";
import { DataflowDefinitionError, NodeId } from "dataflow-engine";
import { Measurements } from "../src/measurements.ts";

test("unknown measurement resources fail at construction", () => {
  assert.throws(
    () =>
      // @ts-expect-error Exercise runtime validation of an unknown resource.
      new Measurements(new Map([["bogus", 2]])),
    (error: unknown) => {
      assert.ok(error instanceof DataflowDefinitionError);
      assert.equal(
        error.message,
        "measurementWindows: expected a known resource and a non-negative safe integer, got bogus=2",
      );
      return true;
    },
  );
});

test("invalid measurement windows fail at construction", () => {
  for (const n of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => new Measurements(new Map([["tokens", n]])),
      (error: unknown) => {
        assert.ok(error instanceof DataflowDefinitionError);
        assert.ok(error.message.endsWith(`got tokens=${n}`), error.message);
        return true;
      },
    );
  }
});

test("a zero measurement window disables reporting", () => {
  const measurements = new Measurements(new Map([["tokens", 0]]));
  assert.equal(measurements.report, undefined);
  assert.equal(measurements.measureRuntime, false);
  assert.equal(measurements.snapshot().size, 0);
});

test("runtime is measured only when its window is positive", () => {
  for (const [kind, n, expected] of [
    ["runtime", 2, true],
    ["runtime", 0, false],
    ["tokens", 2, false],
  ] as const) {
    const measurements = new Measurements(new Map([[kind, n]]));
    assert.equal(measurements.measureRuntime, expected);
  }
});

test("measurement windows retain the latest samples oldest first", () => {
  const measurements = new Measurements(new Map([["tokens", 3]]));
  const node = NodeId.create("A");
  const report = measurements.report;
  assert.ok(report);
  for (const sample of [1, 2, 3, 4]) report(node, "tokens", sample);
  const samples = measurements.snapshot().get(node)?.get("tokens");
  assert.deepEqual(samples, [2, 3, 4]);
  assert.ok(Object.isFrozen(samples));
});

test("sample snapshots are reused until another sample is recorded", () => {
  const measurements = new Measurements(new Map([["tokens", 2]]));
  const node = NodeId.create("A");
  const report = measurements.report;
  assert.ok(report);
  report(node, "tokens", 1);
  const samples = measurements.snapshot().get(node)?.get("tokens");
  assert.deepEqual(samples, [1]);
  assert.equal(measurements.snapshot().get(node)?.get("tokens"), samples);
  report(node, "tokens", 2);
  const updated = measurements.snapshot().get(node)?.get("tokens");
  assert.notEqual(updated, samples);
  assert.deepEqual(updated, [1, 2]);
  assert.deepEqual(samples, [1]);
});

test("unlisted resources are absent from snapshots", () => {
  const measurements = new Measurements(new Map([["tokens", 2]]));
  const node = NodeId.create("A");
  const report = measurements.report;
  assert.ok(report);
  report(node, "memory", 100);
  assert.equal(measurements.snapshot().get(node), undefined);
});
