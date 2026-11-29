import { runMemoryLimit } from "./resource-scenarios.ts";
import { ExampleTracer } from "./tracing.ts";

const tracers = ExampleTracer.create("examples/memory-limit");
const { waves } = await runMemoryLimit(tracers);
console.log(JSON.stringify(waves));
