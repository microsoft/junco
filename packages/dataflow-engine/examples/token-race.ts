import { runTokenRace } from "./resource-scenarios.ts";
import { ExampleTracer } from "./tracing.ts";

const tracers = ExampleTracer.create("examples/token-race");
const { winner, waves } = await runTokenRace(tracers);
console.log(JSON.stringify({ winner, waves }));
