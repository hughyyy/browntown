/**
 * Fixtures for the surfaces tests: the real app built by `buildApp`, plus the
 * surfaces plugin registered explicitly (the orchestrator wires it in `app.ts`
 * at merge time). Nothing below the HTTP boundary is mocked.
 */
import assert from "node:assert/strict";
import sharp from "sharp";
import surfacesPlugin from "../../src/server/plugins/surfaces.js";
import {
  api,
  makeHarness,
  type ConversationShape,
  type Harness,
  type SeededUser,
} from "../chat/helpers.js";

type RouteAwareApp = Harness["app"] & {
  hasRoute?: (options: { method: string; url: string }) => boolean;
};

export async function makeSurfaceHarness(): Promise<Harness> {
  const harness = await makeHarness();
  const app = harness.app as RouteAwareApp;
  const already = app.hasRoute?.({ method: "GET", url: "/api/conversations/:id/surface" });
  if (already !== true) {
    await app.register(surfacesPlugin, { prefix: "/api" });
  }
  await app.ready();
  return harness;
}

export async function createChannel(
  harness: Harness,
  admin: SeededUser,
  name: string,
): Promise<number> {
  const response = await api(harness, admin, "POST", "/api/conversations", {
    kind: "channel",
    name,
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<{ conversation: ConversationShape }>().conversation.id;
}

export async function sendMessage(
  harness: Harness,
  user: SeededUser,
  conversationId: number,
  body: string,
): Promise<number> {
  const response = await api(harness, user, "POST", `/api/conversations/${conversationId}/messages`, {
    body,
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<{ message: { id: number } }>().message.id;
}

export async function png(colour = "#3366ff", width = 400, height = 300): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: colour } })
    .png()
    .toBuffer();
}

export function multipart(data: Buffer, filename = "background.png", contentType = "image/png") {
  const boundary = "----browntown-surface-boundary";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    body: Buffer.concat([head, data, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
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
