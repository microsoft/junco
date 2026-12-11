import { test } from "bun:test";
import assert from "node:assert/strict";
import { DataflowDefinitionError, NodeId } from "dataflow-engine";
import { Measurements } from "../src/measurements.ts";

test("unknown resource kinds are rejected at construction", () => {
  assert.throws(() => {
    // @ts-expect-error deliberately invalid runtime resource kind
    new Measurements(new Map([["bogus", 2]]));
  }, new DataflowDefinitionError(
    "measurementWindows: expected a known resource and a non-negative safe integer, got bogus=2",
  ));
});

test("negative, fractional and NaN windows are rejected at construction", () => {
  for (const n of [-1, 1.5, NaN]) {
    assert.throws(
      () => new Measurements(new Map([["tokens", n]])),
      new DataflowDefinitionError(
        `measurementWindows: expected a known resource and a non-negative safe integer, got tokens=${n}`,
      ),
    );
  }
});

test("zero windows disable reporting and retain no measurements", () => {
  const measurements = new Measurements(new Map([["tokens", 0]]));
  assert.equal(measurements.report, undefined);
  assert.equal(measurements.measureRuntime, false);
  assert.equal(measurements.snapshot().size, 0);
});

test("runtime measurement is enabled only for a positive runtime window", () => {
  assert.equal(
    new Measurements(new Map([["runtime", 2]])).measureRuntime,
    true,
  );
  assert.equal(
    new Measurements(new Map([["runtime", 0]])).measureRuntime,
    false,
  );
  assert.equal(
    new Measurements(new Map([["tokens", 2]])).measureRuntime,
    false,
  );
});

test("rolling windows retain the latest samples oldest first in a frozen array", () => {
  const measurements = new Measurements(new Map([["tokens", 3]]));
  const node = NodeId.create("A");
  const report = measurements.report;
  assert.ok(report);
  for (const value of [1, 2, 3, 4]) report(node, "tokens", value);
  const values = measurements.snapshot().get(node)?.get("tokens");
  assert.deepEqual(values, [2, 3, 4]);
  assert.equal(Object.isFrozen(values), true);
});

test("snapshots reuse sample arrays until another measurement is recorded", () => {
  const measurements = new Measurements(new Map([["tokens", 2]]));
  const node = NodeId.create("A");
  const report = measurements.report;
  assert.ok(report);
  report(node, "tokens", 1);
  const first = measurements.snapshot().get(node)?.get("tokens");
  assert.deepEqual(first, [1]);
  assert.equal(measurements.snapshot().get(node)?.get("tokens"), first);
  report(node, "tokens", 2);
  const next = measurements.snapshot().get(node)?.get("tokens");
  assert.notEqual(next, first);
  assert.deepEqual(next, [1, 2]);
  assert.deepEqual(first, [1]);
});

test("unlisted resource kinds do not allocate measurement history", () => {
  const measurements = new Measurements(new Map([["tokens", 2]]));
  const node = NodeId.create("A");
  const report = measurements.report;
  assert.ok(report);
  report(node, "memory", 1);
  assert.equal(measurements.snapshot().get(node), undefined);
});
