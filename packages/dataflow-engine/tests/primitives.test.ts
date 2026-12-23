import { test } from "bun:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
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

test("messagesOf skips empty queues and returns an empty batch for an empty map", () => {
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
  assert.deepEqual(
    messagesOf({ ...view, messages: new Map([[empty, []]]) }),
    [],
  );
  assert.deepEqual(messagesOf({ ...view, messages: new Map() }), []);
});

test("checkPayload reports the context, property path and first violation", () => {
  assert.throws(
    () =>
      checkPayload(
        Type.Object({ n: Type.Number({ minimum: 1 }) }),
        { n: 0 },
        "ctx",
      ),
    { constructor: DataflowDefinitionError, message: "ctx: /n must be >= 1" },
  );
});

test("checkPayload reports a root violation with a slash path", () => {
  assert.throws(() => checkPayload(Type.Number(), "bad", "c"), {
    constructor: DataflowDefinitionError,
    message: "c: / must be number",
  });
});

test("checkPayload accepts a valid payload", () => {
  assert.doesNotThrow(() => checkPayload(Type.Number(), 1, "c"));
});

test("checkPayload wraps a validator exception with context and its cause", () => {
  assert.throws(
    () => checkPayload(Type.String({ pattern: "(" }), "x", "ctx"),
    (error: unknown) => {
      assert.ok(error instanceof DataflowDefinitionError);
      assert.equal(error.message, "ctx: Invalid regular expression: missing )");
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
  const ids = edges.map(({ schema }) => {
    assert.ok("$id" in schema);
    assert.ok(typeof schema.$id === "string");
    assert.match(schema.$id, /^urn:uuid:/);
    return schema.$id;
  });
  assert.equal(new Set(ids).size, edges.length);
});

test("Edge.value preserves an existing absolute schema id", () => {
  const id = "https://example.com/number";
  const edge = Edge.value("v", Type.Number({ $id: id }));
  assert.ok("$id" in edge.schema);
  assert.equal(edge.schema.$id, id);
});

test("Edge.message scopes a copy without mutating the caller schema", () => {
  const schema = Type.Number();
  const original = structuredClone(schema);
  const edge = Edge.message("m", schema);
  assert.notEqual(edge.schema, schema);
  assert.ok(!("$id" in schema));
  assert.deepEqual(schema, original);
});
