/**
 * Agent identity (`FR-49`, `D-41`, `D-48`): admin CRUD, directory visibility,
 * presence that is always offline, and agent-authored messages.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { createConversationService } from "../../src/server/conversations/service.js";
import { createMessageService } from "../../src/server/messages/service.js";
import {
  api,
  connect,
  createGroup,
  makeHarness,
  seedUser,
  type ConversationShape,
  type ErrorShape,
  type MessageShape,
  type SeededUser,
} from "./helpers.js";

interface AgentShape {
  id: number;
  kind: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  isActive: boolean;
  config: {
    provider: string;
    model: string;
    systemPrompt: string;
    contextLimit: number;
    tools: string[];
    maxToolCalls: number;
    timeoutMs: number;
    maxOutputTokens: number;
    isPublic: boolean;
    enabled: boolean;
    updatedAt: number;
  };
}

interface DirectoryUserShape {
  id: number;
  handle: string;
  kind: string;
  presence: string;
}

function agentBody(handle: string, extra: Record<string, unknown> = {}) {
  return {
    handle,
    displayName: `Agent ${handle}`,
    provider: "huggingface",
    model: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    systemPrompt: "You answer briefly.",
    ...extra,
  };
}

test("an admin creates, lists, patches and deactivates an agent", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });

  const created = await api(h, admin, "POST", "/api/admin/agents", {
    ...agentBody("scout"),
    avatarKey: "202612/agent.webp",
  });
  assert.equal(created.statusCode, 201);
  const agent = created.json<{ agent: AgentShape }>().agent;
  assert.equal(agent.kind, "agent");
  assert.equal(agent.handle, "scout");
  assert.equal(agent.displayName, "Agent scout");
  assert.equal(agent.isActive, true);
  assert.equal(agent.avatarUrl, `/api/users/${agent.id}/avatar`);
  assert.deepEqual(agent.config.tools, ["read_conversation"]);
  assert.equal(agent.config.contextLimit, 20);
  assert.equal(agent.config.maxToolCalls, 2);
  assert.equal(agent.config.timeoutMs, 60000);
  assert.equal(agent.config.maxOutputTokens, 800);
  assert.equal(agent.config.isPublic, true);
  assert.equal(agent.config.enabled, true);
  assert.equal(typeof agent.config.updatedAt, "number");

  const row = h.db.get<{ kind: string; password_hash: string }>(
    `SELECT kind, password_hash FROM users WHERE id = ?`,
    agent.id,
  );
  assert.equal(row?.kind, "agent");
  assert.ok((row?.password_hash.length ?? 0) > 20, "a real hash, not a plaintext marker");

  const listed = await api(h, admin, "GET", "/api/admin/agents");
  assert.equal(listed.statusCode, 200);
  assert.equal(
    listed.json<{ agents: AgentShape[] }>().agents.some((entry) => entry.id === agent.id),
    true,
  );

  const patched = await api(h, admin, "PATCH", `/api/admin/agents/${agent.id}`, {
    displayName: "Scout Two",
    model: "openrouter/deepseek-v4",
    systemPrompt: "Be terse.",
    contextLimit: 30,
    tools: ["read_conversation", "search_conversation"],
    maxToolCalls: 3,
    timeoutMs: 90000,
    maxOutputTokens: 1200,
    isPublic: false,
    enabled: false,
  });
  assert.equal(patched.statusCode, 200);
  const updated = patched.json<{ agent: AgentShape }>().agent;
  assert.equal(updated.displayName, "Scout Two");
  assert.equal(updated.config.model, "openrouter/deepseek-v4");
  assert.deepEqual(updated.config.tools, ["read_conversation", "search_conversation"]);
  assert.equal(updated.config.contextLimit, 30);
  assert.equal(updated.config.maxToolCalls, 3);
  assert.equal(updated.config.timeoutMs, 90000);
  assert.equal(updated.config.maxOutputTokens, 1200);
  assert.equal(updated.config.isPublic, false);
  assert.equal(updated.config.enabled, false);
  assert.ok(updated.config.updatedAt >= agent.config.updatedAt);

  // A session (not a product path, but DELETE promises revocation).
  const now = Date.now();
  h.db.run(
    `INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    agent.id,
    createHash("sha256").update("agent-session").digest("hex"),
    now,
    now,
    now + 86_400_000,
  );

  const deleted = await api(h, admin, "DELETE", `/api/admin/agents/${agent.id}`);
  assert.equal(deleted.statusCode, 204);
  assert.equal(
    h.db.get<{ is_active: number }>(`SELECT is_active FROM users WHERE id = ?`, agent.id)?.is_active,
    0,
  );
  const session = h.db.get<{ revoked_at: number | null }>(
    `SELECT revoked_at FROM sessions WHERE user_id = ?`,
    agent.id,
  );
  assert.equal(typeof session?.revoked_at, "number");

  const after = await api(h, admin, "GET", "/api/admin/agents");
  assert.equal(
    after
      .json<{ agents: AgentShape[] }>()
      .agents.find((entry) => entry.id === agent.id)?.isActive,
    false,
    "the list keeps deactivated agents visible to admins",
  );
});

test("an existing handle cannot be reused for an agent", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  seedUser(h, { handle: "ada" });

  const taken = await api(h, admin, "POST", "/api/admin/agents", agentBody("ada"));
  assert.equal(taken.statusCode, 409);
  assert.equal(taken.json<ErrorShape>().error.code, "handle_taken");

  const first = await api(h, admin, "POST", "/api/admin/agents", agentBody("scout"));
  assert.equal(first.statusCode, 201);
  const duplicate = await api(h, admin, "POST", "/api/admin/agents", agentBody("@scout"));
  assert.equal(duplicate.statusCode, 409);
  assert.equal(
    h.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM users WHERE kind = 'agent'`)?.count,
    1,
  );
});

test("every agent admin route refuses a non-admin", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const plain = seedUser(h, { handle: "plain" });

  const create = await api(h, plain, "POST", "/api/admin/agents", agentBody("scout"));
  assert.equal(create.statusCode, 403);
  assert.equal(create.json<ErrorShape>().error.code, "forbidden");
  const list = await api(h, plain, "GET", "/api/admin/agents");
  assert.equal(list.statusCode, 403);
  const patch = await api(h, plain, "PATCH", "/api/admin/agents/1", { model: "x" });
  assert.equal(patch.statusCode, 403);
  const remove = await api(h, plain, "DELETE", "/api/admin/agents/1");
  assert.equal(remove.statusCode, 403);
});

test("a private agent is hidden from the directory until granted", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const viewer = seedUser(h, { handle: "viewer" });
  const other = seedUser(h, { handle: "other" });

  const privateAgent = (
    await api(
      h,
      admin,
      "POST",
      "/api/admin/agents",
      agentBody("privatebot", { isPublic: false }),
    )
  ).json<{ agent: AgentShape }>().agent;
  const publicAgent = (await api(h, admin, "POST", "/api/admin/agents", agentBody("publicbot")))
    .json<{ agent: AgentShape }>().agent;

  const hidden = await api(h, viewer, "GET", "/api/users?q=privatebot");
  assert.deepEqual(hidden.json<{ users: DirectoryUserShape[] }>().users, []);
  const hiddenProfile = await api(h, viewer, "GET", `/api/users/${privateAgent.id}`);
  assert.equal(hiddenProfile.statusCode, 404);

  const publicEntry = await api(h, viewer, "GET", "/api/users?q=publicbot");
  const publicUsers = publicEntry.json<{ users: DirectoryUserShape[] }>().users;
  assert.equal(publicUsers.length, 1);
  assert.equal(publicUsers[0]?.kind, "agent");
  assert.equal(publicUsers[0]?.presence, "offline");
  const publicProfile = await api(h, viewer, "GET", `/api/users/${publicAgent.id}`);
  assert.equal(publicProfile.statusCode, 200);

  h.db.run(
    `INSERT INTO agent_access (agent_user_id, user_id, enabled_at) VALUES (?, ?, ?)`,
    privateAgent.id,
    viewer.id,
    Date.now(),
  );

  const granted = await api(h, viewer, "GET", "/api/users?q=privatebot");
  const grantedUsers = granted.json<{ users: DirectoryUserShape[] }>().users;
  assert.equal(grantedUsers.length, 1);
  assert.equal(grantedUsers[0]?.id, privateAgent.id);
  assert.equal(grantedUsers[0]?.kind, "agent");

  const profile = await api(h, viewer, "GET", `/api/users/${privateAgent.id}`);
  assert.equal(profile.statusCode, 200);
  const profileUser = profile.json<{ user: DirectoryUserShape }>().user;
  assert.equal(profileUser.kind, "agent");
  assert.equal(profileUser.presence, "offline");

  const stillHidden = await api(h, other, "GET", "/api/users?q=privatebot");
  assert.deepEqual(stillHidden.json<{ users: DirectoryUserShape[] }>().users, []);
});

test("an agent shows offline even with a live socket, including as a DM peer", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const person = seedUser(h, { handle: "person" });
  const agent = (
    await api(h, admin, "POST", "/api/admin/agents", agentBody("presencebot"))
  ).json<{ agent: AgentShape }>().agent;

  const now = Date.now();
  const token = randomBytes(32).toString("hex");
  const session = h.db.run(
    `INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    agent.id,
    createHash("sha256").update(token).digest("hex"),
    now,
    now,
    now + 86_400_000,
  );
  const agentUser: SeededUser = {
    id: agent.id,
    handle: agent.handle,
    sessionId: Number(session.lastInsertRowid),
    token,
    cookie: `bt_session=${token}`,
  };
  const socket = connect(h, agentUser);
  assert.equal(h.hub.isOnline(agent.id), true);
  assert.equal(socket.closed, null);

  const profile = await api(h, person, "GET", `/api/users/${agent.id}`);
  assert.equal(profile.json<{ user: DirectoryUserShape }>().user.presence, "offline");

  const dm = await api(h, person, "POST", "/api/conversations", {
    kind: "dm",
    userId: agent.id,
  });
  assert.equal(dm.statusCode, 201);
  const list = await api(h, person, "GET", "/api/conversations");
  const summary = list
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find(
      (conversation) => conversation.kind === "dm" && conversation.peer?.id === agent.id,
    );
  assert.equal(summary?.peer?.presence, "offline");
});

test("an agent can author a message through the ordinary send path", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const agent = (
    await api(h, admin, "POST", "/api/admin/agents", agentBody("writerbot"))
  ).json<{ agent: AgentShape }>().agent;
  const conversationId = await createGroup(h, owner, "Agents", [agent.id]);

  // The send path only asks for membership (`D-30`); no kind gate exists.
  const conversations = createConversationService({ db: h.db, hub: h.hub });
  const messages = createMessageService({ db: h.db, hub: h.hub, conversations });
  const sent = messages.send(agent.id, conversationId, { body: "reporting in" });
  assert.equal(sent.authorId, agent.id);

  const page = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  const rows = page.json<{ messages: MessageShape[] }>().messages;
  assert.deepEqual(
    rows.map((message) => [message.authorId, message.body]),
    [[agent.id, "reporting in"]],
  );
});
