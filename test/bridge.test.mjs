import test from "node:test";
import assert from "node:assert/strict";
import { OrcaBridge, buildBubbleText, mapOrcaToClawd } from "../src/mapping.mjs";
import { buildTaskName, truncateTitle, stripBranchRef } from "../src/naming.mjs";

const WORKTREES = [{
  worktreeId: "repo-1::C:/repo/dictionary",
  repo: "dictionary",
  path: "C:/repo/dictionary",
  branch: "refs/heads/main",
  displayName: "main",
  agents: [{ orcaSessionId: "s1", state: "working", mainAgent: { state: "working" } }],
}];

function agent(overrides = {}) {
  return {
    orcaSessionId: "s1",
    kind: "chat",
    state: "working",
    repo: "dictionary",
    workspace: "main",
    worktreeId: "repo-1::C:/repo/dictionary",
    title: "整理一下项目里有没有多余的文件和文档是不是最新的",
    ...overrides,
  };
}

test("task naming: displayName > repo/branch > truncated title", () => {
  assert.equal(stripBranchRef("refs/heads/main"), "main");
  assert.equal(truncateTitle("a".repeat(40), 10), "aaaaaaaaaa…");
  const name = buildTaskName(
    agent({ title: "整理一下项目里有没有多余的文件和文档是不是最新的以及依赖版本是否需要一起升级" }),
    new Map([[WORKTREES[0].worktreeId, WORKTREES[0]]]),
  );
  assert.match(name, /^dictionary — /);
  assert.ok(name.endsWith("…"));
  // A user-renamed displayName wins over repo/branch.
  const renamed = buildTaskName(
    agent({ worktreeId: "repo-1::C:/repo/feat", workspace: "feat", title: "修解析器" }),
    new Map([["repo-1::C:/repo/feat", { worktreeId: "repo-1::C:/repo/feat", repo: "dictionary", branch: "refs/heads/fix-parser", displayName: "feat", path: "C:/repo/feat" }]]),
  );
  assert.equal(renamed, "feat — 修解析器");
  // Without a custom displayName, a feature branch uses repo/branch.
  const branchName = buildTaskName(
    agent({ worktreeId: "repo-1::C:/repo/feat2", workspace: "fix-parser", title: "修解析器" }),
    new Map([["repo-1::C:/repo/feat2", { worktreeId: "repo-1::C:/repo/feat2", repo: "dictionary", branch: "refs/heads/fix-parser", displayName: "fix-parser", path: "C:/repo/feat2" }]]),
  );
  assert.equal(branchName, "dictionary/fix-parser — 修解析器");
});

test("mapping: working/done/failure/blocked/waiting/outcome", () => {
  assert.deepEqual(
    { state: mapOrcaToClawd({ state: "working" }).state, event: mapOrcaToClawd({ state: "working" }).event },
    { state: "working", event: "UserPromptSubmit" },
  );
  assert.equal(mapOrcaToClawd({ state: "done" }).state, "attention");
  assert.equal(mapOrcaToClawd({ state: "done" }).event, "Stop");
  assert.equal(mapOrcaToClawd({ state: "done" }, { outcome: "failure" }).state, "error");
  assert.equal(mapOrcaToClawd({ state: "done" }, { outcome: "failure" }).bubbleSuffix, "失败");
  assert.equal(mapOrcaToClawd({ state: "done" }, { outcome: "cancellation" }).bubbleSuffix, "已取消");
  assert.equal(mapOrcaToClawd({ state: "done" }, { outcome: "interruption" }).bubbleSuffix, "已中断");
  assert.equal(mapOrcaToClawd({ state: "blocked" }).state, "notification");
  assert.equal(mapOrcaToClawd({ state: "waiting" }).bubbleSuffix, "等待你输入");
  assert.equal(buildBubbleText("dictionary — 整理", "已完成"), "dictionary — 整理 已完成");
});

test("bridge: baseline sends only active sessions, then emits transitions once", async () => {
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200, body: "ok" };
    },
  });

  // Baseline: one working and one already-done session.
  await bridge.applySnapshot({
    agents: [
      agent({ orcaSessionId: "s-working" }),
      agent({ orcaSessionId: "s-done", state: "done", title: "old task" }),
    ],
    worktrees: WORKTREES,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].session_id, "s-working");
  assert.equal(sent[0].state, "working");
  assert.equal(sent[0].agent_id, "custom-orca-test");
  assert.equal(sent[0].cwd, "C:/repo/dictionary");
  assert.match(sent[0].session_title, /^dictionary — /);

  // Same state again: no duplicate event (already-done session stays quiet).
  await bridge.applySnapshot({
    agents: [
      agent({ orcaSessionId: "s-working" }),
      agent({ orcaSessionId: "s-done", state: "done", title: "old task" }),
    ],
    worktrees: WORKTREES,
  });
  assert.equal(sent.length, 1);

  // working -> done: one attention/Stop event.
  await bridge.applySnapshot({
    agents: [
      agent({ orcaSessionId: "s-working", state: "done" }),
      agent({ orcaSessionId: "s-done", state: "done", title: "old task" }),
    ],
    worktrees: WORKTREES,
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].state, "attention");
  assert.equal(sent[1].event, "Stop");
  assert.equal(sent[1].bubble_text, "dictionary — 整理一下项目里有没有多余的文件和文档是不是最新的 已完成");

  // Sessions disappear: each is removed from Clawd with SessionEnd.
  await bridge.applySnapshot({ agents: [], worktrees: [] });
  assert.equal(sent.length, 4);
  assert.ok(sent.slice(2).every((p) => p.state === "idle" && p.event === "SessionEnd"));
  assert.equal(bridge.tracked.size, 0);
});

test("bridge: failed send is retried on the next poll", async () => {
  let fail = true;
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      if (fail) return { ok: false, status: 0, error: "offline" };
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });
  await bridge.applySnapshot({ agents: [agent({ orcaSessionId: "s2" })], worktrees: WORKTREES });
  assert.equal(sent.length, 0);
  fail = false;
  await bridge.applySnapshot({ agents: [agent({ orcaSessionId: "s2" })], worktrees: WORKTREES });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].state, "working");
});
