import test from "node:test";
import assert from "node:assert/strict";
import { OrcaBridge } from "../src/mapping.mjs";
import {
  SESSION_TITLE_MAX,
  buildTaskName,
  terminalPaneKeyFor,
  truncateTitle,
  worktreeFocusIdFor,
} from "../src/naming.mjs";

const CHAT_WORKTREE = {
  worktreeId: "daa0cc08-1589-4523-8be4-9565e4825006::C:/Users/<USER>/Desktop/aiProject/personal/orca-desktop-pet",
  repo: "orca-desktop-pet",
  path: "C:/Users/<USER>/Desktop/aiProject/personal/orca-desktop-pet",
  branch: "refs/heads/main",
  displayName: "main",
};

function worktreeMap(...worktrees) {
  return new Map(worktrees.map((wt) => [wt.worktreeId, wt]));
}

test("M4 naming: requirements 3.3 priority and truncation", () => {
  // Main worktree uses repo (automatic displayName "main" is not a custom name).
  const main = buildTaskName({
    orcaSessionId: "s-main",
    worktreeId: CHAT_WORKTREE.worktreeId,
    repo: "orca-desktop-pet",
    workspace: "main",
    title: "继续 orca-desktop-pet 项目的下一个里程碑 M4（交互与收尾）的任务说明超长标题",
  }, worktreeMap(CHAT_WORKTREE));
  assert.match(main, /^orca-desktop-pet — /);
  const titlePart = main.slice("orca-desktop-pet — ".length);
  assert.ok(titlePart.endsWith("…"));
  assert.equal(titlePart, truncateTitle("继续 orca-desktop-pet 项目的下一个里程碑 M4（交互与收尾）的任务说明超长标题"));
  // Truncated CJK title keeps 28 chars + ellipsis.
  assert.equal(titlePart.length, SESSION_TITLE_MAX + 1);

  // A user-renamed displayName wins over repo/branch.
  const renamedWt = {
    worktreeId: "a1cc3421-0481-4a00-b5ee-9ed578d48f44::C:/Users/<USER>/orca/workspaces/面试回答/pickerel",
    repo: "面试回答",
    path: "C:/Users/<USER>/orca/workspaces/面试回答/pickerel",
    branch: "refs/heads/feature/docs-conn-lifecycle-ack",
    displayName: "Docs conn lifecycle ack",
  };
  assert.equal(
    buildTaskName({ worktreeId: renamedWt.worktreeId, title: "只回复 OK" }, worktreeMap(renamedWt)),
    "Docs conn lifecycle ack — 只回复 OK",
  );

  // Otherwise a feature branch renders as repo/branch (requirements 3.3:2).
  const featureWt = {
    worktreeId: "96fbc906-372a-468a-8ecf-2c4da5a51b42::C:/Users/<USER>/Desktop/dictionary-fix",
    repo: "dictionary",
    path: "C:/Users/<USER>/Desktop/dictionary-fix",
    branch: "refs/heads/fix-parser",
    displayName: "main",
  };
  assert.equal(
    buildTaskName({ worktreeId: featureWt.worktreeId, title: "检查多余文件" }, worktreeMap(featureWt)),
    "dictionary/fix-parser — 检查多余文件",
  );

  // Title equal to the base is not duplicated; empty title falls back to base.
  assert.equal(buildTaskName({ worktreeId: featureWt.worktreeId, title: "dictionary/fix-parser" }, worktreeMap(featureWt)), "dictionary/fix-parser");
  assert.equal(buildTaskName({ worktreeId: featureWt.worktreeId, title: "" }, worktreeMap(featureWt)), "dictionary/fix-parser");
});

test("M4 focus metadata: terminal pane key vs chat structured pane key", () => {
  assert.equal(terminalPaneKeyFor({ paneKey: "8ce1fff7-tab:9813824b-leaf" }), "8ce1fff7-tab:9813824b-leaf");
  // Native chat pane keys look like structured-agent-session-<session>:<uuid>
  // and must never be forwarded as orca_pane_key.
  assert.equal(
    terminalPaneKeyFor({ paneKey: "structured-agent-session-68aa18bf-2e54-48bc-8c67-21b8010d4718:c1a4d40e-6b30-443c-a8b5-b8bed518b0c7" }),
    "",
  );
  assert.equal(terminalPaneKeyFor({ paneKey: "not a pane key" }), "");
  assert.equal(worktreeFocusIdFor(CHAT_WORKTREE.worktreeId), CHAT_WORKTREE.worktreeId);
  assert.equal(worktreeFocusIdFor("folder:9bcf0388-188c-4f5f-8eab-0f646fece8e8"), "");
  assert.equal(worktreeFocusIdFor("bad\nid::x"), "");
});

test("M4 bridge payload: chat sends orca_worktree_id, terminal sends orca_pane_key", async () => {
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });

  const terminalWt = {
    worktreeId: "daa0cc08-1589-4523-8be4-9565e4825006::C:/Users/<USER>/Desktop/aiProject/personal/orca-desktop-pet",
    repo: "orca-desktop-pet",
    path: "C:/Users/<USER>/Desktop/aiProject/personal/orca-desktop-pet",
    branch: "refs/heads/main",
    displayName: "main",
    agents: [{
      orcaSessionId: "term-1",
      paneKey: "8ce1fff7-tab:9813824b-leaf",
      state: "working",
      mainAgent: { state: "working" },
    }],
  };

  await bridge.applySnapshot({
    agents: [
      {
        orcaSessionId: "chat-1",
        kind: "chat",
        state: "working",
        worktreeId: CHAT_WORKTREE.worktreeId,
        repo: "orca-desktop-pet",
        workspace: "main",
        paneKey: "structured-agent-session-chat-1:11111111-1111-4111-8111-111111111111",
        title: "检查文档",
      },
      {
        orcaSessionId: "term-1",
        kind: "terminal",
        state: "working",
        worktreeId: terminalWt.worktreeId,
        repo: "orca-desktop-pet",
        workspace: "main",
        paneKey: "8ce1fff7-tab:9813824b-leaf",
        title: "终端任务",
      },
    ],
    worktrees: [terminalWt],
  });

  const chatPayload = sent.find((p) => p.session_id === "chat-1");
  assert.equal(chatPayload.orca_worktree_id, CHAT_WORKTREE.worktreeId);
  assert.equal(chatPayload.orca_pane_key, undefined);

  const terminalPayload = sent.find((p) => p.session_id === "term-1");
  assert.equal(terminalPayload.orca_pane_key, "8ce1fff7-tab:9813824b-leaf");
  assert.equal(terminalPayload.orca_worktree_id, terminalWt.worktreeId);
});

test("M4 event path carries focus metadata; folder workspaces stay unfocusable", async () => {
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });

  await bridge.applyEvent({
    paneKey: "structured-agent-session-chat-2:22222222-2222-4222-8222-222222222222",
    worktreeId: CHAT_WORKTREE.worktreeId,
    state: "working",
    title: "事件任务",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].orca_worktree_id, CHAT_WORKTREE.worktreeId);
  assert.equal(sent[0].orca_pane_key, undefined);

  await bridge.applyEvent({
    paneKey: "8ce1fff7-tab:9813824b-leaf",
    terminalId: "term-2",
    state: "working",
    title: "终端事件",
  });
  const terminalEvent = sent.find((p) => p.session_id === "8ce1fff7-tab:9813824b-leaf");
  assert.ok(terminalEvent);
  assert.equal(terminalEvent.orca_pane_key, "8ce1fff7-tab:9813824b-leaf");

  sent.length = 0;
  const folderBridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });
  await folderBridge.applySnapshot({
    agents: [{
      orcaSessionId: "folder-chat",
      kind: "chat",
      state: "working",
      worktreeId: "folder:9bcf0388-188c-4f5f-8eab-0f646fece8e8",
      workspace: "Analyst",
      title: "Bots 任务",
    }],
    worktrees: [{
      worktreeId: "folder:9bcf0388-188c-4f5f-8eab-0f646fece8e8",
      repo: "Bots",
      path: "C:/Users/<USER>/.orca/bots/analyst",
      branch: "",
      displayName: "Analyst",
    }],
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].session_title, "Analyst — Bots 任务");
  assert.equal(sent[0].orca_worktree_id, undefined);
  assert.equal(sent[0].orca_pane_key, undefined);
});

test("M4 terminal agent keeps one stable session_id from first event through poll", async () => {
  const paneKey = "8ce1fff7-tab:9813824b-leaf";
  const baseTerminalAgent = {
    orcaSessionId: "term-orca-1",
    kind: "terminal",
    state: "working",
    worktreeId: CHAT_WORKTREE.worktreeId,
    repo: "orca-desktop-pet",
    workspace: "main",
    paneKey,
    title: "终端任务",
  };

  // With a snapshot lookup before the first event, the event resolves to the
  // canonical orcaSessionId (requirements 3.3 session_id rule).
  const sent = [];
  const bridge = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      sent.push(payload);
      return { ok: true, status: 200 };
    },
  });
  bridge.learnSnapshot({ agents: [baseTerminalAgent], worktrees: [CHAT_WORKTREE] });
  assert.equal(bridge.needsTerminalKeyLookup({ paneKey }), false);
  await bridge.applyEvent({ paneKey, terminalId: "term_handle", sessionId: "agent-sid", state: "working", title: "终端任务" });
  assert.equal(sent.at(-1).session_id, "term-orca-1");
  assert.equal(sent.at(-1).orca_pane_key, paneKey);
  await bridge.applySnapshot({ agents: [{ ...baseTerminalAgent, state: "done", mainAgent: { state: "done", outcome: "success" } }], worktrees: [CHAT_WORKTREE] });
  assert.equal(sent.at(-1).session_id, "term-orca-1");
  assert.equal(sent.at(-1).state, "attention");
  assert.equal(sent.filter((p) => p.event === "SessionEnd").length, 0);

  // If the lookup was unavailable, the first event falls back to paneKey and
  // that fallback identity stays stable after the poll sees orcaSessionId.
  const fallbackSent = [];
  const fallback = new OrcaBridge({
    agentId: "custom-orca-test",
    send: async (payload) => {
      fallbackSent.push(payload);
      return { ok: true, status: 200 };
    },
  });
  assert.equal(fallback.needsTerminalKeyLookup({ paneKey }), true);
  await fallback.applyEvent({ paneKey, terminalId: "term_handle", sessionId: "agent-sid", state: "working", title: "终端任务" });
  assert.equal(fallbackSent.at(-1).session_id, paneKey);
  await fallback.applySnapshot({ agents: [{ ...baseTerminalAgent, state: "done", mainAgent: { state: "done", outcome: "success" } }], worktrees: [CHAT_WORKTREE] });
  assert.equal(fallbackSent.at(-1).session_id, paneKey);
  assert.equal(fallbackSent.at(-1).state, "attention");
  assert.equal(fallbackSent.filter((p) => p.event === "SessionEnd").length, 0);
});
