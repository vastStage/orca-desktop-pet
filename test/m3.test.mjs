import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  OrcaBridge,
  buildStatePayload,
  mapOrcaToClawd,
} from "../src/mapping.mjs";
import { createBridgeRuntime } from "../src/bridge.mjs";
import {
  describeClawdHttpFailure,
  postClawdState,
  readClawdRuntime,
  readClawdRuntimeIdentity,
} from "../src/clawd.mjs";

const S1 = "11111111-1111-1111-1111-111111111111";
const S2 = "22222222-2222-2222-2222-222222222222";
const WORKTREE_ID = "repo-1::C:/repo/dictionary";
const PANE_KEY = `structured-agent-session-${S1}:pane-1`;
const TITLE = "整理一下项目里有没有多余的文件和文档是不是最新的";

const WORKTREES = [{
  worktreeId: WORKTREE_ID,
  repo: "dictionary",
  path: "C:/repo/dictionary",
  branch: "refs/heads/main",
  displayName: "main",
  agents: [{
    orcaSessionId: S1,
    paneKey: PANE_KEY,
    state: "working",
    mainAgent: { state: "working" },
  }],
}];

function agent(overrides = {}) {
  const orcaSessionId = overrides.orcaSessionId || S1;
  return {
    orcaSessionId,
    kind: "chat",
    state: "working",
    repo: "dictionary",
    workspace: "main",
    worktreeId: WORKTREE_ID,
    paneKey: `structured-agent-session-${orcaSessionId}:pane-1`,
    title: TITLE,
    ...overrides,
  };
}

function worktreesFor(agentState, outcome) {
  const mainAgent = { state: agentState };
  if (outcome) mainAgent.outcome = outcome;
  return [{
    ...WORKTREES[0],
    agents: [{
      orcaSessionId: S1,
      paneKey: PANE_KEY,
      state: agentState,
      mainAgent,
    }],
  }];
}

function snapshot({ sessions, worktrees } = {}) {
  return {
    agents: sessions || [agent(), agent({ orcaSessionId: S2, state: "done", title: "old task" })],
    worktrees: worktrees || worktreesFor("working"),
    fetchedAt: Date.now(),
  };
}

function stateSnapshot(state, outcome) {
  return snapshot({
    sessions: [
      agent({ state }),
      agent({ orcaSessionId: S2, state: "done", title: "old task" }),
    ],
    worktrees: worktreesFor(state, outcome),
  });
}

function chatEvent(overrides = {}) {
  const { outcome, state = "working", ...rest } = overrides;
  const mainAgent = { state, stateStartedAt: Date.now() };
  if (outcome) mainAgent.outcome = outcome;
  return {
    workspaceId: WORKTREE_ID,
    worktreeId: WORKTREE_ID,
    paneKey: PANE_KEY,
    sessionId: "claude-session-uuid",
    state,
    receivedAt: Date.now(),
    mainAgent,
    ...rest,
  };
}

function makeBridge({ log = () => {}, send } = {}) {
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    log,
    send: send || (async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    }),
  });
  return { bridge, sent };
}

test("M3 mapping: full state/outcome matrix and bubble texts", () => {
  const working = mapOrcaToClawd({ state: "working" });
  assert.deepEqual([working.state, working.event, working.bubbleSuffix], ["working", "UserPromptSubmit", ""]);

  for (const outcome of [undefined, "success", "unconfirmed"]) {
    const mapped = mapOrcaToClawd({ state: "done" }, { outcome });
    assert.deepEqual([mapped.state, mapped.event, mapped.bubbleSuffix], ["attention", "Stop", "已完成"]);
  }

  const cases = [
    [{ state: "done" }, { outcome: "failure" }, "error", "PostToolUseFailure", "失败"],
    [{ state: "done" }, { outcome: "cancellation" }, "error", "Notification", "已取消"],
    [{ state: "done" }, { outcome: "interruption" }, "error", "Notification", "已中断"],
    [{ state: "blocked" }, {}, "notification", "Notification", "等待你确认"],
    [{ state: "waiting" }, {}, "notification", "Notification", "等待你输入"],
    [{ state: "error" }, {}, "error", "PostToolUseFailure", "失败"],
  ];
  for (const [input, options, state, event, suffix] of cases) {
    const mapped = mapOrcaToClawd(input, options);
    assert.deepEqual([mapped.state, mapped.event, mapped.bubbleSuffix], [state, event, suffix]);
  }

  const superseded = mapOrcaToClawd({ state: "done" }, { outcome: "superseded" });
  assert.equal(superseded.state, "idle");
  assert.equal(superseded.event, "SessionEnd");
  assert.equal(superseded.silent, true);
  assert.equal(superseded.bubbleSuffix, "");
  assert.equal(mapOrcaToClawd({ state: "unknown" }), null);

  const payload = buildStatePayload({
    agentId: "custom-orca-test",
    sessionKey: S1,
    mapped: mapOrcaToClawd({ state: "done" }, { outcome: "failure" }),
    taskName: "dictionary — 整理",
    cwd: "C:/repo/dictionary",
  });
  assert.equal(payload.bubble_text, "dictionary — 整理 失败");
  assert.equal(payload.state, "error");
  const endPayload = buildStatePayload({
    agentId: "custom-orca-test",
    sessionKey: S1,
    mapped: { state: "idle", event: "SessionEnd", bubbleSuffix: "" },
    taskName: "dictionary — 整理",
    cwd: "C:/repo/dictionary",
  });
  assert.equal(Object.hasOwn(endPayload, "bubble_text"), false);
});

test("M3 poll path: complete / fail / interrupt / blocked / waiting / restart / close", async () => {
  const { bridge, sent } = makeBridge();
  const seen = () => sent.length;

  // Baseline: working is sent, already-done old session is silent.
  await bridge.applySnapshot(snapshot());
  assert.equal(seen(), 1);
  assert.equal(sent[0].state, "working");
  assert.equal(sent[0].event, "UserPromptSubmit");
  assert.equal(sent[0].session_id, S1);
  assert.equal(sent[0].session_title, `dictionary — ${TITLE}`);
  assert.equal(sent[0].cwd, "C:/repo/dictionary");
  assert.equal(Object.hasOwn(sent[0], "bubble_text"), false);

  // Duplicate working snapshot: no repeat.
  await bridge.applySnapshot(snapshot());
  assert.equal(seen(), 1);

  // working -> done/success: completion animation + bubble.
  await bridge.applySnapshot(stateSnapshot("done", "success"));
  assert.equal(seen(), 2);
  assert.equal(sent[1].state, "attention");
  assert.equal(sent[1].event, "Stop");
  assert.equal(sent[1].bubble_text, `dictionary — ${TITLE} 已完成`);

  // Duplicate done: no repeat.
  await bridge.applySnapshot(stateSnapshot("done", "success"));
  assert.equal(seen(), 2);

  // done -> working again: restart into working.
  await bridge.applySnapshot(stateSnapshot("working"));
  assert.equal(seen(), 3);
  assert.equal(sent[2].state, "working");
  assert.equal(sent[2].event, "UserPromptSubmit");

  // working -> done/failure: error animation + failure bubble.
  await bridge.applySnapshot(stateSnapshot("done", "failure"));
  assert.equal(seen(), 4);
  assert.deepEqual([sent[3].state, sent[3].event, sent[3].bubble_text], [
    "error", "PostToolUseFailure", `dictionary — ${TITLE} 失败`,
  ]);

  // done/failure -> working again.
  await bridge.applySnapshot(stateSnapshot("working"));
  assert.equal(seen(), 5);
  assert.equal(sent[4].state, "working");

  // working -> blocked: notification + waiting-for-confirmation bubble.
  await bridge.applySnapshot(stateSnapshot("blocked"));
  assert.equal(seen(), 6);
  assert.deepEqual([sent[5].state, sent[5].event, sent[5].bubble_text], [
    "notification", "Notification", `dictionary — ${TITLE} 等待你确认`,
  ]);

  // blocked -> waiting: new notification bubble for input.
  await bridge.applySnapshot(stateSnapshot("waiting"));
  assert.equal(seen(), 7);
  assert.deepEqual([sent[6].state, sent[6].event, sent[6].bubble_text], [
    "notification", "Notification", `dictionary — ${TITLE} 等待你输入`,
  ]);

  // waiting -> done/cancellation: error notification + cancelled bubble.
  await bridge.applySnapshot(stateSnapshot("done", "cancellation"));
  assert.equal(seen(), 8);
  assert.deepEqual([sent[7].state, sent[7].event, sent[7].bubble_text], [
    "error", "Notification", `dictionary — ${TITLE} 已取消`,
  ]);

  // done/cancellation -> working again -> done/interruption.
  await bridge.applySnapshot(stateSnapshot("working"));
  assert.equal(seen(), 9);
  await bridge.applySnapshot(stateSnapshot("done", "interruption"));
  assert.equal(seen(), 10);
  assert.deepEqual([sent[9].state, sent[9].event, sent[9].bubble_text], [
    "error", "Notification", `dictionary — ${TITLE} 已中断`,
  ]);

  // Duplicate interruption snapshot: no repeat.
  await bridge.applySnapshot(stateSnapshot("done", "interruption"));
  assert.equal(seen(), 10);

  // Sessions disappear from Orca: SessionEnd cleanup (no bubble).
  await bridge.applySnapshot({ agents: [], worktrees: [] });
  const sessionEnds = sent.slice(10);
  assert.equal(sessionEnds.length, 2);
  assert.ok(sessionEnds.every((p) => p.state === "idle" && p.event === "SessionEnd"));
  assert.ok(sessionEnds.every((p) => !Object.hasOwn(p, "bubble_text")));
  assert.equal(bridge.tracked.size, 0);

  // Repeated empty snapshot: no duplicate SessionEnd.
  await bridge.applySnapshot({ agents: [], worktrees: [] });
  assert.equal(seen(), 12);
});

test("M3 poll path: superseded is silent and repeated silently once", async () => {
  const { bridge, sent } = makeBridge();
  await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
  assert.equal(sent.length, 1);

  const superseded = snapshot({
    sessions: [agent({ state: "done" })],
    worktrees: worktreesFor("done", "superseded"),
  });
  await bridge.applySnapshot(superseded);
  assert.equal(sent.length, 2);
  assert.deepEqual([sent[1].state, sent[1].event], ["idle", "SessionEnd"]);
  assert.equal(Object.hasOwn(sent[1], "bubble_text"), false);

  await bridge.applySnapshot(superseded);
  assert.equal(sent.length, 2);
});

test("M3 event path matches poll path for every state and cross-dedups", async () => {
  const scenarios = [
    { name: "success", state: "done", outcome: "success" },
    { name: "failure", state: "done", outcome: "failure" },
    { name: "cancellation", state: "done", outcome: "cancellation" },
    { name: "interruption", state: "done", outcome: "interruption" },
    { name: "superseded", state: "done", outcome: "superseded" },
    { name: "blocked", state: "blocked", outcome: null },
    { name: "waiting", state: "waiting", outcome: null },
  ];

  for (const sc of scenarios) {
    const poll = makeBridge();
    const evt = makeBridge();
    const baseline = snapshot({ sessions: [agent()], worktrees: worktreesFor("working") });
    await poll.bridge.applySnapshot(baseline);
    await evt.bridge.applySnapshot(baseline);
    assert.equal(poll.sent.length, 1, `${sc.name}: poll baseline`);
    assert.equal(evt.sent.length, 1, `${sc.name}: event baseline`);

    await poll.bridge.applySnapshot(snapshot({
      sessions: [agent({ state: sc.state })],
      worktrees: worktreesFor(sc.state, sc.outcome),
    }));
    await evt.bridge.applyEvent(chatEvent({
      state: sc.state,
      outcome: sc.outcome || undefined,
      paneKey: PANE_KEY,
    }));

    assert.equal(poll.sent.length, 2, `${sc.name}: poll sent transition once`);
    assert.equal(evt.sent.length, 2, `${sc.name}: event sent transition once`);
    const pollPayload = poll.sent[1];
    const eventPayload = evt.sent[1];
    assert.deepEqual(
      {
        session_id: eventPayload.session_id,
        state: eventPayload.state,
        event: eventPayload.event,
        session_title: eventPayload.session_title,
        cwd: eventPayload.cwd,
        bubble_text: eventPayload.bubble_text,
      },
      {
        session_id: pollPayload.session_id,
        state: pollPayload.state,
        event: pollPayload.event,
        session_title: pollPayload.session_title,
        cwd: pollPayload.cwd,
        bubble_text: pollPayload.bubble_text,
      },
      `${sc.name}: event path payload matches poll path`,
    );

    // Duplicate event and cross-path snapshot must not resend.
    await evt.bridge.applyEvent(chatEvent({
      state: sc.state,
      outcome: sc.outcome || undefined,
      paneKey: PANE_KEY,
    }));
    assert.equal(evt.sent.length, 2, `${sc.name}: duplicate event deduped`);

    await poll.bridge.applySnapshot(snapshot({
      sessions: [agent({ state: sc.state })],
      worktrees: worktreesFor(sc.state, sc.outcome),
    }));
    assert.equal(poll.sent.length, 2, `${sc.name}: duplicate poll deduped`);

    await evt.bridge.applySnapshot(snapshot({
      sessions: [agent({ state: sc.state })],
      worktrees: worktreesFor(sc.state, sc.outcome),
    }));
    assert.equal(evt.sent.length, 2, `${sc.name}: event then poll deduped`);

    await poll.bridge.applyEvent(chatEvent({
      state: sc.state,
      outcome: sc.outcome || undefined,
      paneKey: PANE_KEY,
    }));
    assert.equal(poll.sent.length, 2, `${sc.name}: poll then event deduped`);
  }
});

test("M3 event path: done -> working restart sends working again", async () => {
  const { bridge, sent } = makeBridge();
  await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
  await bridge.applyEvent(chatEvent({ state: "done", outcome: "success" }));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].state, "attention");

  await bridge.applyEvent(chatEvent({ state: "working" }));
  assert.equal(sent.length, 3);
  assert.deepEqual([sent[2].state, sent[2].event], ["working", "UserPromptSubmit"]);

  // The following poll snapshot for the same working state must not resend.
  await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
  assert.equal(sent.length, 3);
});

test("M3 superseded send failure is retried on both paths", async () => {
  for (const pathName of ["poll", "event"]) {
    let fail = false;
    const sent = [];
    const { bridge } = makeBridge({
      send: async (payload) => {
        if (fail) return { ok: false, status: 0, error: "Clawd offline" };
        sent.push(payload);
        return { ok: true, status: 200 };
      },
    });
    await bridge.applySnapshot({ agents: [agent()], worktrees: WORKTREES });
    assert.equal(sent.length, 1, `${pathName}: baseline`);
    assert.equal(bridge.tracked.get(S1).state, "working");

    fail = true;
    const applySuperseded = () => (pathName === "poll"
      ? bridge.applySnapshot(snapshot({
        sessions: [agent({ state: "done" })],
        worktrees: worktreesFor("done", "superseded"),
      }))
      : bridge.applyEvent(chatEvent({ state: "done", outcome: "superseded" })));
    await applySuperseded();
    assert.equal(bridge.tracked.get(S1).state, "working", `${pathName}: failed silent send not committed`);

    fail = false;
    await applySuperseded();
    assert.equal(sent.length, 2, `${pathName}: retried silently`);
    assert.deepEqual([sent[1].state, sent[1].event], ["idle", "SessionEnd"]);
    assert.equal(bridge.tracked.get(S1).state, "idle");

    await applySuperseded();
    assert.equal(sent.length, 2, `${pathName}: silent state deduped after commit`);
  }
});

test("M3 send failure retry logging: throttled and reports recovery", async () => {
  let now = 1000;
  let fail = true;
  const sent = [];
  const logs = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    now: () => now,
    failureLogIntervalMs: 30000,
    log: (kind, detail) => logs.push({ kind, detail }),
    send: async (payload) => {
      if (fail) return { ok: false, status: 0, error: "Clawd offline" };
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });
  const snap = { agents: [agent()], worktrees: WORKTREES };

  await bridge.applySnapshot(snap); // baseline attempt 1
  await bridge.applySnapshot(snap); // attempt 2, same message inside interval
  now = 40000;
  await bridge.applySnapshot(snap); // attempt 3, interval elapsed -> log again
  assert.equal(sent.length, 0);
  const failureLogs = logs.filter((l) => l.kind === "send-failed");
  assert.equal(failureLogs.length, 2);
  assert.match(failureLogs[0].detail, /attempt=1 .*Clawd offline/);
  assert.match(failureLogs[1].detail, /attempt=3 .*Clawd offline/);

  fail = false;
  await bridge.applySnapshot(snap); // retry succeeds
  assert.equal(sent.length, 1);
  assert.equal(sent[0].state, "working");
  const sentLogs = logs.filter((l) => l.kind === "sent");
  assert.equal(sentLogs.length, 1);
  assert.match(sentLogs[0].detail, /recovered after 3 failed attempt\(s\)/);

  // Next transition works normally after recovery.
  await bridge.applySnapshot(snapshot({
    sessions: [agent({ state: "done" })],
    worktrees: worktreesFor("done", "success"),
  }));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].state, "attention");
});

test("M3 Clawd restart: runtime identity change resyncs active only", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-pet-m3-"));
  const runtimePath = path.join(dir, "runtime.json");
  const writeRuntime = (ownerPid) => {
    fs.writeFileSync(runtimePath, JSON.stringify({
      app: "clawd-on-desk",
      port: 23999,
      ownerPid,
    }));
  };
  writeRuntime(100);

  const sent = [];
  const logs = [];
  let sessions = [agent(), agent({ orcaSessionId: S2, state: "done", title: "old task" })];
  let worktrees = worktreesFor("working");
  const runtime = createBridgeRuntime({
    agentId: "custom-orca-test",
    pollMs: 100,
    runtimePath,
    eventPort: 0,
    events: false,
    fetchSnapshot: async () => ({ agents: sessions, worktrees }),
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
    log: (level, message) => logs.push(`${level} ${message}`),
  });

  try {
    await runtime.pollOnce();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].state, "working");
    assert.ok(logs.some((l) => l.includes("Clawd runtime detected: 23999:100")));

    // Same runtime, same snapshot: still no duplicate.
    await runtime.pollOnce();
    assert.equal(sent.length, 1);

    // Clawd restarts on the same port with a new ownerPid.
    writeRuntime(200);
    await runtime.pollOnce();
    assert.ok(logs.some((l) => l.includes("Clawd runtime changed (23999:100 -> 23999:200); resyncing active sessions")));
    // Active working session re-sent; finished session NOT re-alerted.
    assert.equal(sent.length, 2);
    assert.deepEqual([sent[1].session_id, sent[1].state], [S1, "working"]);
    assert.ok(!sent.some((p) => p.session_id === S2 && p.state === "attention"));
    assert.equal(runtime.bridge.tracked.get(S2).state, "attention");

    // Event arriving after another restart resyncs before applying the event.
    writeRuntime(300);
    sessions = [
      agent({ state: "working" }),
      agent({ orcaSessionId: S2, state: "done", title: "old task" }),
    ];
    worktrees = worktreesFor("working");
    await runtime.handleEvent(chatEvent({ state: "working" }));
    assert.equal(sent.length, 3);
    assert.equal(sent[2].state, "working");
    assert.ok(logs.some((l) => l.includes("23999:200 -> 23999:300")));
    await runtime.pollOnce();
    assert.equal(sent.length, 3);

    // Runtime temporarily unreadable: no false resync, bridge keeps polling.
    fs.rmSync(runtimePath);
    await runtime.pollOnce();
    assert.equal(sent.length, 3);
    writeRuntime(400);
    sessions = [
      agent({ state: "working" }),
      agent({ orcaSessionId: S2, state: "done", title: "old task" }),
    ];
    await runtime.pollOnce();
    assert.equal(sent.length, 4);
    assert.equal(sent[3].state, "working");
  } finally {
    await runtime.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("M3 Clawd offline: failed completion is retried once after Clawd comes back", async () => {
  const sent = [];
  const logs = [];
  let identity = "23999:100";
  let clawdUp = true;
  let sessions = [agent()];
  let worktrees = worktreesFor("working");
  const runtime = createBridgeRuntime({
    agentId: "custom-orca-test",
    pollMs: 100,
    runtimePath: "unused",
    eventPort: 0,
    events: false,
    runtimeIdentity: () => ({ ok: true, identity }),
    fetchSnapshot: async () => ({ agents: sessions, worktrees }),
    send: async (payload) => {
      if (!clawdUp) return { ok: false, status: 0, error: "connect ECONNREFUSED 127.0.0.1:23999" };
      sent.push(payload);
      return { ok: true, status: 200 };
    },
    log: (level, message) => logs.push(`${level} ${message}`),
  });

  await runtime.pollOnce();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].state, "working");

  // Task completes while Clawd is down: the completion reminder fails.
  clawdUp = false;
  sessions = [agent({ state: "done" })];
  worktrees = worktreesFor("done", "success");
  await runtime.pollOnce();
  await runtime.pollOnce();
  assert.equal(sent.length, 1);
  assert.ok(logs.some((l) => l.includes("send-failed") && l.includes("ECONNREFUSED")));

  // Clawd restarts (new runtime identity) and the pending reminder is sent once.
  identity = "23999:200";
  clawdUp = true;
  await runtime.pollOnce();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].state, "attention");
  assert.equal(sent[1].bubble_text, `dictionary — ${TITLE} 已完成`);

  await runtime.pollOnce();
  assert.equal(sent.length, 2, "completion reminder is not replayed");
});

test("M3 Orca CLI outage and recovery: logs once, keeps event path, reconciles after recovery", async () => {
  const sent = [];
  const logs = [];
  let mode = "down";
  let errorMessage = "orca agent list --json: runtime unavailable";
  const runtime = createBridgeRuntime({
    agentId: "custom-orca-test",
    pollMs: 100,
    runtimePath: "unused",
    eventPort: 0,
    events: false,
    runtimeIdentity: () => ({ ok: true, identity: "1:1" }),
    fetchSnapshot: async () => {
      if (mode === "down") throw new Error(errorMessage);
      return { agents: [agent()], worktrees: WORKTREES };
    },
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
    log: (level, message) => logs.push(`${level} ${message}`),
  });

  await runtime.pollOnce();
  await runtime.pollOnce();
  assert.equal(logs.filter((l) => l.includes("poll failed")).length, 1);
  assert.match(logs.find((l) => l.includes("poll failed")), /runtime unavailable/);

  // Event path still works while Orca CLI polling is down.
  const actions = await runtime.handleEvent(chatEvent({ state: "working" }));
  assert.equal(actions.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].state, "working");

  mode = "up";
  await runtime.pollOnce();
  assert.ok(logs.some((l) => l.includes("Orca CLI reachable again")));
  assert.equal(sent.length, 1, "same working state from poll does not duplicate event");

  // A new CLI failure with a different message logs again.
  mode = "down";
  errorMessage = "orca agent list --json: timed out after 15000ms";
  await runtime.pollOnce();
  assert.equal(logs.filter((l) => l.includes("poll failed")).length, 2);
});

test("M3 event server failure falls back to polling only and logs it", async () => {
  const logs = [];
  const sent = [];
  const runtime = createBridgeRuntime({
    agentId: "custom-orca-test",
    pollMs: 100,
    runtimePath: "unused",
    eventPort: 17890,
    events: true,
    once: false,
    runtimeIdentity: () => ({ ok: true, identity: "1:1" }),
    fetchSnapshot: async () => ({ agents: [agent()], worktrees: WORKTREES }),
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
    startServer: async () => {
      throw new Error("listen EADDRINUSE: 127.0.0.1:17890");
    },
    log: (level, message) => logs.push(`${level} ${message}`),
  });

  const server = await runtime.startEvents();
  assert.equal(server, null);
  assert.ok(logs.some((l) => l.includes("event server failed to start") && l.includes("polling only")));
  await runtime.pollOnce();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].state, "working");
});

test("M3 Clawd runtime parsing and readable HTTP errors", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-pet-runtime-"));
  const runtimePath = path.join(dir, "runtime.json");
  try {
    let info = readClawdRuntime(runtimePath);
    assert.equal(info.ok, false);
    assert.match(info.error, /runtime\.json not found/);
    assert.equal(readClawdRuntimeIdentity(runtimePath).ok, false);

    fs.writeFileSync(runtimePath, "{bad json");
    info = readClawdRuntime(runtimePath);
    assert.equal(info.ok, false);
    assert.match(info.error, /invalid JSON/);

    fs.writeFileSync(runtimePath, JSON.stringify({ app: "other", port: 23333 }));
    info = readClawdRuntime(runtimePath);
    assert.equal(info.ok, false);
    assert.match(info.error, /app is not clawd-on-desk/);

    fs.writeFileSync(runtimePath, JSON.stringify({ app: "clawd-on-desk", port: 70000 }));
    info = readClawdRuntime(runtimePath);
    assert.equal(info.ok, false);
    assert.match(info.error, /invalid port/);

    fs.writeFileSync(runtimePath, JSON.stringify({ app: "clawd-on-desk", port: 23333, ownerPid: 42 }));
    info = readClawdRuntime(runtimePath);
    assert.deepEqual(info, { ok: true, port: 23333, ownerPid: 42 });
    assert.equal(readClawdRuntimeIdentity(runtimePath).identity, "23333:42");

    fs.writeFileSync(runtimePath, JSON.stringify({ app: "clawd-on-desk", port: 23334 }));
    assert.equal(readClawdRuntimeIdentity(runtimePath).identity, "23334:unknown");

    assert.match(describeClawdHttpFailure(204), /custom agent disabled or not registered/);
    assert.match(describeClawdHttpFailure(400, "unknown state"), /request rejected.*unknown state/);
    assert.match(describeClawdHttpFailure(403), /forbidden/);
    assert.match(describeClawdHttpFailure(413), /payload exceeds/);
    assert.match(describeClawdHttpFailure(415), /unsupported content type/);
    assert.match(describeClawdHttpFailure(500), /HTTP 500/);

    const seenRequests = [];
    let respondWith = { status: 200, body: "ok" };
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        seenRequests.push({ headers: req.headers, body });
        res.writeHead(respondWith.status, { "Content-Type": "text/plain" });
        res.end(respondWith.body);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    fs.writeFileSync(runtimePath, JSON.stringify({ app: "clawd-on-desk", port, ownerPid: 7 }));
    try {
      const payload = {
        agent_id: "custom-orca-test",
        session_id: S1,
        state: "attention",
        event: "Stop",
        session_title: "dictionary — 整理",
        bubble_text: "dictionary — 整理 已完成",
      };
      const ok = await postClawdState(payload, { runtimePath });
      assert.equal(ok.ok, true);
      assert.equal(seenRequests.length, 1);
      assert.equal(seenRequests[0].headers["content-type"], "application/json");
      assert.equal(seenRequests[0].headers.origin, undefined);
      assert.deepEqual(JSON.parse(seenRequests[0].body), payload);

      respondWith = { status: 204, body: "" };
      const disabled = await postClawdState(payload, { runtimePath });
      assert.equal(disabled.ok, false);
      assert.equal(disabled.status, 204);
      assert.match(disabled.error, /custom agent disabled or not registered/);

      respondWith = { status: 400, body: "unknown state" };
      const rejected = await postClawdState(payload, { runtimePath });
      assert.equal(rejected.ok, false);
      assert.match(rejected.error, /HTTP 400: request rejected/);
      assert.match(rejected.error, /unknown state/);

      const before = seenRequests.length;
      const tooLarge = await postClawdState({ ...payload, session_title: "x".repeat(17 * 1024) }, { runtimePath });
      assert.equal(tooLarge.ok, false);
      assert.match(tooLarge.error, /exceeds 16 KiB/);
      assert.equal(seenRequests.length, before);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    fs.rmSync(runtimePath);
    const missing = await postClawdState({ session_id: S1 }, { runtimePath });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /runtime\.json not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
