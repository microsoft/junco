import { test } from "bun:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { checkPayload } from "../src/edges.ts";
import type { EdgeIdType, ParentView } from "../src/index.ts";
import {
  DataflowDefinitionError,
  Edge,
  EdgeId,
  from,
  messagesOf,
  Queue,
} from "../src/index.ts";

const NumberSchema = Type.Number();

/** The `$id` of `schema`, which TypeBox does not declare on every schema type. */
function schemaId(schema: object): string {
  assert.ok("$id" in schema && typeof schema.$id === "string");
  return schema.$id;
}

test("Queue wraps its backing array: pushes and consumption mutate that store", () => {
  const backing = [1, 2];
  const queue = Queue.from(backing);
  queue.push(3);
  const consumed = queue.splice(0, 2);
  assert.deepEqual(consumed, [1, 2]);
  assert.deepEqual(backing, [3]);
});

test("Queue.empty results are independent stores", () => {
  const left = Queue.empty<string>();
  const right = Queue.empty<string>();
  left.push("l1", "l2");
  right.push("r1");
  assert.deepEqual(left.splice(0, 1), ["l1"]);
  assert.deepEqual([...left], ["l2"]);
  assert.deepEqual([...right], ["r1"]);
});

test("from returns a present edge's batch and an empty batch for an absent edge", () => {
  const present = Edge.message<typeof NumberSchema, string>(
    "present",
    NumberSchema,
  );
  const absent = Edge.message<typeof NumberSchema, string>(
    "absent",
    NumberSchema,
  );
  const view: ParentView<typeof NumberSchema, string> = {
    messages: new Map<EdgeIdType, readonly number[]>([[present.id, [7, 9]]]),
    values: new Map<EdgeIdType, string>(),
  };
  assert.deepEqual(from(view, present), [7, 9]);
  assert.deepEqual(from(view, absent), []);
});

test("messagesOf preserves edge insertion order and delivery order within each edge", () => {
  const b = EdgeId.create("b");
  const a = EdgeId.create("a");
  const view: ParentView<typeof NumberSchema, string> = {
    messages: new Map<EdgeIdType, readonly number[]>([
      [b, [1, 2]],
      [a, [3]],
    ]),
    values: new Map<EdgeIdType, string>(),
  };
  assert.deepEqual(messagesOf(view), [
    { id: b, payload: 1 },
    { id: b, payload: 2 },
    { id: a, payload: 3 },
  ]);
});

test("messagesOf preserves object payload identity", () => {
  const schema = Type.Object({ value: Type.Number() });
  const id = EdgeId.create("object");
  const payload = { value: 7 };
  const view: ParentView<typeof schema, string> = {
    messages: new Map<EdgeIdType, readonly { value: number }[]>([
      [id, [payload]],
    ]),
    values: new Map<EdgeIdType, string>(),
  };
  const messages = messagesOf(view);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.id, id);
  assert.equal(messages[0]?.payload, payload);
});

test("messagesOf skips an empty queue beside a nonempty one", () => {
  const empty = EdgeId.create("empty");
  const present = EdgeId.create("present");
  const view: ParentView<typeof NumberSchema, string> = {
    messages: new Map<EdgeIdType, readonly number[]>([
      [empty, []],
      [present, [7]],
    ]),
    values: new Map<EdgeIdType, string>(),
  };
  assert.deepEqual(messagesOf(view), [{ id: present, payload: 7 }]);
});

test("messagesOf returns an empty batch when every queue is empty", () => {
  const view: ParentView<typeof NumberSchema, string> = {
    messages: new Map<EdgeIdType, readonly number[]>([
      [EdgeId.create("left"), []],
      [EdgeId.create("right"), []],
    ]),
    values: new Map<EdgeIdType, string>(),
  };
  assert.deepEqual(messagesOf(view), []);
});

test("messagesOf returns an empty batch for a map without edges", () => {
  const view: ParentView<typeof NumberSchema, string> = {
    messages: new Map<EdgeIdType, readonly number[]>(),
    values: new Map<EdgeIdType, string>(),
  };
  assert.deepEqual(messagesOf(view), []);
});

test("checkPayload reports the context, property path and message of the first of several violations", () => {
  const schema = Type.Object({
    n: Type.Number({ minimum: 1 }),
    label: Type.String(),
  });
  const payload = { n: 0, label: 42 };
  const violations = Value.Errors(schema, payload);
  assert.equal(new Set(violations.map((v) => v.instancePath)).size, 2);
  const [first] = violations;
  assert.throws(() => checkPayload(schema, payload, "ctx"), {
    constructor: DataflowDefinitionError,
    message: `ctx: ${first.instancePath} ${first.message}`,
  });
});

test("checkPayload accepts a valid root and reports an invalid one with a slash path", () => {
  assert.doesNotThrow(() => checkPayload(NumberSchema, 1, "c"));
  const [violation] = Value.Errors(NumberSchema, "bad");
  assert.throws(() => checkPayload(NumberSchema, "bad", "c"), {
    constructor: DataflowDefinitionError,
    message: `c: / ${violation.message}`,
  });
});

test("checkPayload wraps a validator exception with context and its cause", () => {
  assert.throws(
    () => checkPayload(Type.String({ pattern: "(" }), "x", "ctx"),
    (error: unknown) => {
      assert.ok(error instanceof DataflowDefinitionError);
      assert.ok(error.cause instanceof SyntaxError);
      assert.equal(error.message, `ctx: ${error.cause.message}`);
      return true;
    },
  );
});

test("Edge factories reject non-schema arguments with the edge kind and id", () => {
  assert.throws(() => Edge.value("v", 1 as never), {
    constructor: DataflowDefinitionError,
    message: 'Value edge "v" requires a TypeBox schema',
  });
  assert.throws(() => Edge.message("m", undefined as never), {
    constructor: DataflowDefinitionError,
    message: 'Message edge "m" requires a TypeBox schema',
  });
});

test("Edge factories assign fresh URN ids to schemas without an id", () => {
  const edges = [
    Edge.message("m", NumberSchema),
    Edge.returned("r", NumberSchema),
    Edge.value("v", NumberSchema),
  ];
  const ids = edges.map(({ schema }) => schemaId(schema));
  for (const id of ids) assert.match(id, /^urn:uuid:/);
  assert.equal(new Set(ids).size, edges.length);
});

test("Edge.value preserves an existing absolute schema id", () => {
  const id = "https://example.com/number";
  const edge = Edge.value("v", Type.Number({ $id: id }));
  assert.equal(schemaId(edge.schema), id);
});

test("Edge.value replaces a relative schema id with a fresh URN on its copy", () => {
  const schema = Type.Number({ $id: "number" });
  const edge = Edge.value("v", schema);
  assert.match(schemaId(edge.schema), /^urn:uuid:/);
  assert.equal(schemaId(schema), "number");
});

test("Edge.message scopes a copy without mutating the caller schema", () => {
  const schema = Type.Number();
  const original = structuredClone(schema);
  const edge = Edge.message("m", schema);
  assert.notEqual(edge.schema, schema);
  assert.deepEqual(schema, original);
});
