import { createEngine } from "./engine.ts";
import { realHost } from "./host.ts";

export const engine = createEngine(realHost);
export { realHost };
