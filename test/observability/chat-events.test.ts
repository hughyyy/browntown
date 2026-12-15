/**
 * The chat path's events, through the real routes: a group is created, a
 * message is sent/edited/deleted, members leave (the last one empties it), and a
 * missing attachment is reported where it is refused.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { eventsNamed, makeHarness, seedUser } from "./helpers.js";

test("conversation, message, leave and media events carry reconstructable fields", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const ada = seedUser(harness, { handle: "ada" });
  const bob = seedUser(harness, { handle: "bob" });
  const json = { cookie: ada.cookie, "content-type": "application/json" };

  const created = await harness.app.inject({
    method: "POST",
    url: "/api/conversations",
    headers: json,
    payload: { kind: "group", name: "Room", memberIds: [bob.id] },
  });
  assert.equal(created.statusCode, 201);
  const conversationId = (JSON.parse(created.body) as { conversation: { id: number } }).conversation
    .id;
  const createdLine = eventsNamed("conversation.created").at(-1);
  assert.equal(createdLine?.conversationId, conversationId);
  assert.equal(createdLine?.kind, "group");
  assert.equal(createdLine?.members, 2);

  const sent = await harness.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/messages`,
    headers: json,
    payload: { body: "hello @bob" },
  });
  assert.equal(sent.statusCode, 201);
  const messageId = (JSON.parse(sent.body) as { message: { id: number } }).message.id;
  const sentLine = eventsNamed("message.sent").at(-1);
  assert.equal(sentLine?.messageId, messageId);
  assert.equal(sentLine?.conversationKind, "group");
  assert.equal(sentLine?.chars, 10);
  assert.equal(sentLine?.mentions, 1);
  assert.equal(sentLine?.attachmentKinds, "");

  const edited = await harness.app.inject({
    method: "PATCH",
    url: `/api/messages/${messageId}`,
    headers: json,
    payload: { body: "hello again" },
  });
  assert.equal(edited.statusCode, 200);
  assert.equal(eventsNamed("message.edited").at(-1)?.chars, 11);

  const deleted = await harness.app.inject({
    method: "DELETE",
    url: `/api/messages/${messageId}`,
    headers: { cookie: ada.cookie },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(eventsNamed("message.deleted").at(-1)?.messageId, messageId);

  const bobLeft = await harness.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/leave`,
    headers: { cookie: bob.cookie },
  });
  assert.equal(bobLeft.statusCode, 200);
  assert.equal(eventsNamed("conversation.left").at(-1)?.userId, bob.id);
  assert.equal(eventsNamed("conversation.left").at(-1)?.deleted, false);

  const adaLeft = await harness.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/leave`,
    headers: { cookie: ada.cookie },
  });
  assert.equal(adaLeft.statusCode, 200);
  assert.equal(eventsNamed("conversation.deleted_empty").at(-1)?.conversationId, conversationId);

  const missingMedia = await harness.app.inject({
    method: "GET",
    url: "/media/999999",
    headers: { cookie: ada.cookie },
  });
  assert.equal(missingMedia.statusCode, 404);
  const refused = eventsNamed("media.served_not_found").at(-1);
  assert.equal(refused?.reason, "not_found");
  assert.equal(refused?.userId, ada.id);
});
