import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { OrcaBridge } from "../src/mapping.mjs";
import { startEventServer } from "../src/eventserver.mjs";

const S1 = "11111111-1111-1111-1111-111111111111";
const S2 = "22222222-2222-2222-2222-222222222222";

const WORKTREES = [{
  worktreeId: "repo-1::C:/repo/dictionary",
  repo: "dictionary",
  path: "C:/repo/dictionary",
  branch: "refs/heads/main",
  displayName: "main",
  agents: [{
    orcaSessionId: S1,
    paneKey: `structured-agent-session-${S1}:pane-1`,
    state: "working",
    mainAgent: { state: "working" },
  }],
}];

function agent(overrides = {}) {
  return {
    orcaSessionId: S1,
    kind: "chat",
    state: "working",
    repo: "dictionary",
    workspace: "main",
    worktreeId: "repo-1::C:/repo/dictionary",
    paneKey: `structured-agent-session-${S1}:pane-1`,
    title: "整理一下项目里有没有多余的文件和文档是不是最新的",
    ...overrides,
  };
}

function chatEvent(overrides = {}) {
  return {
    workspaceId: "repo-1::C:/repo/dictionary",
    worktreeId: "repo-1::C:/repo/dictionary",
    paneKey: `structured-agent-session-${S1}:pane-1`,
    sessionId: "claude-session-uuid",
    state: "working",
    receivedAt: Date.now(),
    mainAgent: { state: "working", stateStartedAt: Date.now() },
    ...overrides,
  };
}

function makeBridge(sent) {
  return new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });
}

test("event path: resolves paneKey to orcaSessionId, dedups repeated events, shares naming", async () => {
  const sent = [];
  const bridge = makeBridge(sent);
  await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].session_id, S1);

  // Repeated working events (Orca emits duplicates) are ignored.
  await bridge.applyEvent(chatEvent());
  await bridge.applyEvent(chatEvent());
  assert.equal(sent.length, 1);

  // done/success event emits one attention/Stop with the same session key.
  await bridge.applyEvent(chatEvent({
    state: "done",
    mainAgent: { state: "done", outcome: "success", stateStartedAt: Date.now() },
  }));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].session_id, S1);
  assert.equal(sent[1].state, "attention");
  assert.equal(sent[1].event, "Stop");
  assert.equal(sent[1].bubble_text, "dictionary — 整理一下项目里有没有多余的文件和文档是不是最新的 已完成");
});

test("event then poll: poll does not resend the same transition", async () => {
  const sent = [];
  const bridge = makeBridge(sent);
  await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
  assert.equal(sent.length, 1);

  await bridge.applyEvent(chatEvent({
    state: "done",
    mainAgent: { state: "done", outcome: "success" },
  }));
  assert.equal(sent.length, 2);

  await bridge.applySnapshot({
    agents: [agent({ state: "done" })],
    worktrees: [{
      ...WORKTREES[0],
      agents: [{ ...WORKTREES[0].agents[0], state: "done", mainAgent: { state: "done", outcome: "success" } }],
    }],
  });
  assert.equal(sent.length, 2);
});

test("poll then event: event does not resend the same transition", async () => {
  const sent = [];
  const bridge = makeBridge(sent);
  await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
  assert.equal(sent.length, 1);

  await bridge.applySnapshot({
    agents: [agent({ state: "done" })],
    worktrees: [{
      ...WORKTREES[0],
      agents: [{ ...WORKTREES[0].agents[0], state: "done", mainAgent: { state: "done", outcome: "failure" } }],
    }],
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].state, "error");

  await bridge.applyEvent(chatEvent({
    state: "done",
    mainAgent: { state: "done", outcome: "failure" },
  }));
  assert.equal(sent.length, 2);
});

test("concurrent duplicate events are serialized and sent once", async () => {
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });
  await bridge.applySnapshot({ agents: [], worktrees: WORKTREES });
  await Promise.all([
    bridge.applyEvent(chatEvent()),
    bridge.applyEvent(chatEvent()),
    bridge.applyEvent(chatEvent()),
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].session_id, S1);
});

test("event before baseline follows baseline rule (working sent, done silent)", async () => {
  const sent = [];
  const bridge = makeBridge(sent);
  await bridge.applyEvent(chatEvent({
    paneKey: `structured-agent-session-${S2}:pane-2`,
    state: "done",
    mainAgent: { state: "done", outcome: "success" },
  }));
  assert.equal(sent.length, 0);

  await bridge.applyEvent(chatEvent());
  assert.equal(sent.length, 1);
  assert.equal(sent[0].session_id, S1);
  assert.equal(sent[0].state, "working");
  assert.equal(sent[0].event, "UserPromptSubmit");
});

test("event server: accepts valid events, health, rejects bad payloads", async () => {
  const received = [];
  const server = await startEventServer({
    port: 0,
    onEvent: (event, body) => {
      received.push({ event, body });
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);

    const ok = await fetch(`${base}/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "orca-plugin", event: chatEvent() }),
    });
    assert.equal(ok.status, 202);
    assert.equal(received.length, 1);
    assert.equal(received[0].event.state, "working");

    const bad = await fetch(`${base}/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nope: true }),
    });
    assert.equal(bad.status, 400);

    const missing = await fetch(`${base}/nope`);
    assert.equal(missing.status, 404);
  } finally {
    await server.close();
  }
});

test("event server: rejects oversized bodies", async () => {
  const server = await startEventServer({ port: 0, onEvent: () => {} });
  try {
    const huge = JSON.stringify({ event: chatEvent({ title: "x".repeat(40 * 1024) }) });
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: server.port,
        path: "/event",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(huge) },
      }, (r) => {
        r.resume();
        r.on("end", () => resolve(r.statusCode));
      });
      req.on("error", () => resolve(413));
      req.end(huge);
    });
    assert.equal(res, 413);
  } finally {
    await server.close();
  }
});
