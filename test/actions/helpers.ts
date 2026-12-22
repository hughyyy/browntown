/**
 * Actions test fixtures: the real app on a throwaway database with
 * `actionsPlugin` registered explicitly (the orchestrator wires it into
 * `app.ts` after this stream merges). Chat helpers supply seeded accounts,
 * signed requests and the recording socket.
 */
import { makeHarness, type Harness } from "../chat/helpers.js";
import actionsPlugin from "../../src/server/plugins/actions.js";

export {
  api,
  connect,
  createGroup,
  RecordingSocket,
  seedUser,
  type ConversationShape,
  type Harness,
  type SeededUser,
} from "../chat/helpers.js";

export interface ActionsHarness extends Harness {
  app: Harness["app"];
}

export async function makeActionsHarness(): Promise<ActionsHarness> {
  const harness = await makeHarness();
  await harness.app.register(actionsPlugin, { prefix: "/api" });
  await harness.app.ready();
  return harness;
}

export interface LogCapture {
  logger: {
    info(entry: Record<string, unknown>, message?: string): void;
    warn(entry: Record<string, unknown>, message?: string): void;
    error(entry: Record<string, unknown>, message?: string): void;
  };
  events: string[];
}

export function captureLogger(): LogCapture {
  const events: string[] = [];
  const write = (entry: Record<string, unknown>) => {
    if (typeof entry.event === "string") events.push(entry.event);
  };
  return {
    logger: { info: write, warn: write, error: write },
    events,
  };
}

export interface ErrorShape {
  error: { code: string; message: string };
}
