import {
  buildTaskName,
  buildWorktreeMap,
  buildWorktreeAgentIndex,
  cwdFor,
  sessionKeyFor,
  terminalPaneKeyFor,
  worktreeFocusIdFor,
} from "./naming.mjs";

export const CLAWD_STATES = Object.freeze([
  "idle", "thinking", "working", "juggling", "error", "attention", "notification",
]);

export function mapOrcaToClawd(agent, options = {}) {
  const state = String((agent && agent.state) || "").toLowerCase();
  const outcome = options.outcome ? String(options.outcome).toLowerCase() : null;

  if (state === "working") {
    return { state: "working", event: "UserPromptSubmit", bubbleSuffix: "" };
  }
  if (state === "blocked") {
    return { state: "notification", event: "Notification", bubbleSuffix: "等待你确认" };
  }
  if (state === "waiting") {
    return { state: "notification", event: "Notification", bubbleSuffix: "等待你输入" };
  }
  if (state === "error" || state === "failed") {
    return { state: "error", event: "PostToolUseFailure", bubbleSuffix: "失败" };
  }
  if (state === "done") {
    if (outcome === "failure") {
      return { state: "error", event: "PostToolUseFailure", bubbleSuffix: "失败", outcome };
    }
    if (outcome === "cancellation") {
      return { state: "error", event: "Notification", bubbleSuffix: "已取消", outcome };
    }
    if (outcome === "interruption") {
      return { state: "error", event: "Notification", bubbleSuffix: "已中断", outcome };
    }
    if (outcome === "superseded") {
      return { state: "idle", event: "SessionEnd", silent: true, bubbleSuffix: "", outcome };
    }
    return { state: "attention", event: "Stop", bubbleSuffix: "已完成", outcome: outcome || "success" };
  }
  return null;
}

export function buildBubbleText(taskName, suffix) {
  return suffix ? `${taskName} ${suffix}` : taskName;
}

// Clawd-facing dedup key. Includes bubble suffix so that distinct Orca states
// sharing one Clawd animation (blocked vs waiting, failure vs cancellation)
// still surface their distinct reminder text, while true repeats are dropped.
function mappedSignature(mapped) {
  return `${mapped.state}|${mapped.event}|${mapped.bubbleSuffix || ""}`;
}

export function buildStatePayload({ agentId, sessionKey, mapped, taskName, cwd, focus = {} }) {
  const payload = {
    agent_id: agentId,
    session_id: sessionKey,
    state: mapped.state,
    event: mapped.event,
    session_title: taskName,
  };
  if (cwd) payload.cwd = cwd;
  if (focus.orcaPaneKey) payload.orca_pane_key = focus.orcaPaneKey;
  if (focus.orcaWorktreeId) payload.orca_worktree_id = focus.orcaWorktreeId;
  if (mapped.bubbleSuffix && mapped.state !== "idle") {
    payload.bubble_text = buildBubbleText(taskName, mapped.bubbleSuffix);
  }
  return payload;
}

const STRUCTURED_SESSION_RE = /^structured-agent-session-([0-9a-fA-F-]{36})/;
export const FAILURE_LOG_INTERVAL_MS = 30000;

// Stateful reducer: compares each Orca snapshot / plugin event with the last
// successfully acknowledged Clawd state and emits only transitions.
// Both event and polling paths share tracked state, aliases and naming.
export class OrcaBridge {
  constructor({
    send,
    agentId,
    log = () => {},
    now = () => Date.now(),
    failureLogIntervalMs = FAILURE_LOG_INTERVAL_MS,
  } = {}) {
    if (typeof send !== "function") throw new TypeError("send function is required");
    if (!agentId) throw new TypeError("agentId is required");
    this.send = send;
    this.agentId = agentId;
    this.log = log;
    this.now = now;
    this.failureLogIntervalMs = failureLogIntervalMs;
    this.tracked = new Map();
    this.meta = new Map();
    this.aliases = new Map();
    this.worktreeMap = new Map();
    this.failures = new Map();
    this.baselined = false;
    this.queue = Promise.resolve();
  }

  // Clawd keeps sessions in memory: after a restart its active-session rows
  // are gone. Forget acknowledged active entries (working / notification) so
  // the next snapshot or event re-sends them, while keeping terminal entries
  // so already-delivered completion/error reminders are not replayed. Entries
  // whose send previously failed are not in `tracked` and will be retried by
  // the normal transition path.
  resyncAfterClawdRestart() {
    return this.enqueue(() => {
      for (const [key, entry] of [...this.tracked.entries()]) {
        if (entry.state === "working" || entry.state === "notification") {
          this.tracked.delete(key);
        }
      }
    });
  }

  // Serialize event and snapshot application: Orca emits bursts of identical
  // events, and overlapping handlers would otherwise race on `tracked`.
  enqueue(task) {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => {}, () => {});
    return run;
  }

  applySnapshot(snapshot) {
    return this.enqueue(() => this.applySnapshotNow(snapshot));
  }

  applyEvent(event) {
    return this.enqueue(() => this.applyEventNow(event));
  }

  // Snapshot key for an agent. Native Chat sessions always use orcaSessionId.
  // A terminal session whose first event already established a stable
  // paneKey fallback keeps that key for its whole lifetime.
  resolveSnapshotKey(agent, rich) {
    const canonical = sessionKeyFor(agent);
    if (!canonical) return "";
    const paneKey = terminalPaneKeyFor(agent) || terminalPaneKeyFor(rich);
    const aliased = paneKey ? this.aliases.get(paneKey) : "";
    if (aliased && aliased !== canonical
      && (this.tracked.has(aliased) || this.meta.has(aliased))) {
      return aliased;
    }
    return canonical;
  }

  // Metadata-only snapshot learning for the first terminal event: maps its
  // paneKey/terminalId to the canonical orcaSessionId without emitting state.
  learnSnapshot({ agents = [], worktrees = [] } = {}) {
    this.worktreeMap = buildWorktreeMap(worktrees);
    const worktreeAgents = buildWorktreeAgentIndex(worktrees);
    for (const agent of agents) {
      const canonical = sessionKeyFor(agent);
      if (!canonical) continue;
      const rich = worktreeAgents.get(canonical) || null;
      const key = this.resolveSnapshotKey(agent, rich);
      const taskName = buildTaskName(agent, this.worktreeMap);
      const cwd = cwdFor(agent, this.worktreeMap);
      this.rememberAgent(agent, { taskName, cwd, key });
      if (rich) {
        for (const alias of [rich.paneKey, rich.sessionId, rich.terminalId, rich.orcaSessionId]) {
          if (alias) this.aliases.set(alias, key);
        }
        const richPaneKey = terminalPaneKeyFor(rich);
        if (richPaneKey) {
          const meta = this.meta.get(key);
          if (meta) meta.orcaPaneKey = richPaneKey;
        }
      }
      for (const alias of [agent.orcaSessionId, agent.sessionId, agent.paneKey, agent.terminalId]) {
        if (alias) this.aliases.set(alias, key);
      }
    }
    return true;
  }

  needsTerminalKeyLookup(event) {
    const paneKey = terminalPaneKeyFor(event);
    if (!paneKey) return false;
    const aliased = this.aliases.get(paneKey);
    return !aliased || (!this.meta.has(aliased) && !this.tracked.has(aliased));
  }

  rememberAgent(agent, { taskName, cwd, key: explicitKey } = {}) {
    const key = explicitKey || sessionKeyFor(agent);
    if (!key) return;
    const prev = this.meta.get(key) || {};
    const paneKey = terminalPaneKeyFor(agent);
    this.meta.set(key, {
      ...prev,
      taskName: taskName || prev.taskName || "",
      cwd: cwd !== undefined ? cwd : (prev.cwd || ""),
      worktreeId: agent.worktreeId || prev.worktreeId || "",
      title: agent.title || prev.title || "",
      workspace: agent.workspace || prev.workspace || "",
      repo: agent.repo || prev.repo || "",
      branch: agent.branch || prev.branch || "",
      orcaPaneKey: paneKey || prev.orcaPaneKey || "",
    });
    for (const alias of [agent.orcaSessionId, agent.sessionId, agent.paneKey, agent.terminalId]) {
      if (alias) this.aliases.set(alias, key);
    }
  }

  // Map an agent.status.changed payload to the same session key used by
  // `orca agent list --json` (orcaSessionId), so both paths share dedup state.
  resolveEventKey(event) {
    if (!event) return "";
    if (event.paneKey) {
      const aliased = this.aliases.get(event.paneKey);
      if (aliased) return aliased;
    }
    const paneKey = String(event.paneKey || "");
    const parsed = STRUCTURED_SESSION_RE.exec(paneKey);
    if (parsed) return parsed[1];
    // Terminal agent events use the stable ORCA_PANE_KEY; prefer it over the
    // per-report terminalId/sessionId so a pre-poll event keeps one identity.
    const terminalPaneKey = terminalPaneKeyFor(event);
    if (terminalPaneKey) return terminalPaneKey;
    for (const alias of [event.terminalId, event.sessionId]) {
      if (!alias) continue;
      const key = this.aliases.get(alias);
      if (key) return key;
    }
    return event.terminalId || event.sessionId || paneKey || "";
  }

  async applySnapshotNow({ agents = [], worktrees = [] } = {}) {
    this.worktreeMap = buildWorktreeMap(worktrees);
    const worktreeAgents = buildWorktreeAgentIndex(worktrees);
    const seen = new Set();
    const actions = [];

    for (const agent of agents) {
      const canonical = sessionKeyFor(agent);
      if (!canonical) continue;
      const rich = worktreeAgents.get(canonical) || null;
      const key = this.resolveSnapshotKey(agent, rich);
      seen.add(key);
      const taskName = buildTaskName(agent, this.worktreeMap);
      const cwd = cwdFor(agent, this.worktreeMap);
      this.rememberAgent(agent, { taskName, cwd, key });
      if (rich) {
        for (const alias of [rich.paneKey, rich.sessionId, rich.terminalId, rich.orcaSessionId]) {
          if (alias) this.aliases.set(alias, key);
        }
        const richPaneKey = terminalPaneKeyFor(rich);
        if (richPaneKey) {
          const meta = this.meta.get(key);
          if (meta) meta.orcaPaneKey = richPaneKey;
        }
      }
      const outcome = (rich && rich.mainAgent && rich.mainAgent.outcome) || null;
      const mapped = mapOrcaToClawd(agent, { outcome });
      if (!mapped) continue;
      const signature = mappedSignature(mapped);

      const prev = this.tracked.get(key);

      if (prev && prev.signature === signature) {
        // Refresh metadata without re-triggering the animation.
        prev.taskName = taskName;
        prev.cwd = cwd;
        prev.event = mapped.event;
        continue;
      }

      if (!this.baselined && !prev) {
        // Startup reconciliation: remember existing done sessions silently; only
        // in-flight (working/waiting) sessions are reported to Clawd.
        if (mapped.state === "working" || mapped.state === "notification") {
          actions.push(await this.dispatch({ key, mapped, taskName, cwd, initial: true, source: "poll" }));
        } else {
          this.tracked.set(key, { state: mapped.state, event: mapped.event, signature, taskName, cwd });
        }
        continue;
      }

      if (mapped.silent && prev && prev.state === "idle") continue;
      const action = await this.dispatch({
        key, mapped, taskName, cwd, previous: prev ? prev.state : null, source: "poll",
      });
      actions.push(action);
      if (mapped.silent) {
        if (action.res && action.res.ok) {
          // Keep a quiet idle record so repeated silent snapshots do not resend.
          this.tracked.set(key, { state: mapped.state, event: mapped.event, signature, taskName, cwd });
        }
      }
    }

    // Sessions that disappeared from Orca: remove them from Clawd.
    for (const [key, prev] of [...this.tracked.entries()]) {
      if (seen.has(key)) continue;
      const mapped = { state: "idle", event: "SessionEnd", bubbleSuffix: "" };
      actions.push(await this.dispatch({
        key, mapped, taskName: prev.taskName, cwd: prev.cwd, reason: "session-gone", source: "poll",
      }));
    }

    this.baselined = true;
    return actions;
  }

  // Apply one agent.status.changed event from the Orca plugin. Uses the same
  // tracked state and dedup rules as polling, so whichever path sees a
  // transition first sends it and the other becomes a no-op.
  async applyEventNow(event) {
    if (!event || typeof event !== "object") return [];
    const key = this.resolveEventKey(event);
    if (!key) return [];
    const meta = this.meta.get(key) || {};
    const worktreeId = event.worktreeId || event.workspaceId || meta.worktreeId || "";
    const title = event.title || meta.title || "";
    const pseudo = {
      orcaSessionId: key,
      worktreeId,
      title,
      workspace: meta.workspace,
      repo: meta.repo,
      branch: meta.branch,
    };
    const taskName = (meta.taskName && !this.worktreeMap.size)
      ? meta.taskName
      : buildTaskName(pseudo, this.worktreeMap);
    const cwd = cwdFor(pseudo, this.worktreeMap) || meta.cwd || "";
    const eventPaneKey = terminalPaneKeyFor(event);
    this.meta.set(key, {
      ...meta,
      taskName,
      cwd,
      worktreeId,
      title,
      orcaPaneKey: eventPaneKey || meta.orcaPaneKey || "",
    });
    for (const alias of [event.paneKey, event.terminalId, event.sessionId]) {
      if (alias) this.aliases.set(alias, key);
    }

    const outcome = (event.mainAgent && event.mainAgent.outcome) || null;
    const mapped = mapOrcaToClawd({ state: event.state }, { outcome });
    if (!mapped) return [];
    const signature = mappedSignature(mapped);

    const prev = this.tracked.get(key);
    if (prev && prev.signature === signature) {
      prev.taskName = taskName;
      prev.cwd = cwd;
      prev.event = mapped.event;
      return [];
    }
    if (!this.baselined && !prev) {
      if (mapped.state === "working" || mapped.state === "notification") {
        return [await this.dispatch({ key, mapped, taskName, cwd, initial: true, source: "event" })];
      }
      this.tracked.set(key, { state: mapped.state, event: mapped.event, signature, taskName, cwd });
      return [];
    }
    if (mapped.silent && prev && prev.state === "idle") return [];

    const action = await this.dispatch({
      key, mapped, taskName, cwd, previous: prev ? prev.state : null, source: "event",
    });
    if (mapped.silent && action.res && action.res.ok) {
      this.tracked.set(key, { state: mapped.state, event: mapped.event, signature, taskName, cwd });
    }
    return [action];
  }

  async dispatch({ key, mapped, taskName, cwd, ...meta }) {
    const remembered = this.meta.get(key) || {};
    const payload = buildStatePayload({
      agentId: this.agentId,
      sessionKey: key,
      mapped,
      taskName,
      cwd,
      focus: {
        orcaPaneKey: remembered.orcaPaneKey || "",
        orcaWorktreeId: worktreeFocusIdFor(remembered.worktreeId || ""),
      },
    });
    let res;
    try {
      res = await this.send(payload);
    } catch (err) {
      res = { ok: false, status: 0, error: (err && err.message) || String(err) };
    }
    if (res && res.ok) {
      if (mapped.event === "SessionEnd") {
        this.tracked.delete(key);
      } else {
        this.tracked.set(key, {
          state: mapped.state,
          event: mapped.event,
          signature: mappedSignature(mapped),
          taskName,
          cwd,
        });
      }
    }
    const action = { key, payload, res, ...meta };
    const summary = `${mapped.state}/${mapped.event} "${taskName}"${meta.source ? ` [${meta.source}]` : ""}`;
    if (res && res.ok) {
      const priorFailure = this.failures.get(key);
      this.failures.delete(key);
      if (priorFailure) {
        this.log("sent", `${summary} (recovered after ${priorFailure.attempts} failed attempt(s))`);
      } else {
        this.log("sent", summary);
      }
    } else {
      const errorText = (res && (res.error || `HTTP ${res.status}`)) || "unknown error";
      const signature = `${mapped.state}/${mapped.event} ${taskName} -> ${errorText}`;
      const prior = this.failures.get(key) || { attempts: 0, signature: "", lastLoggedAt: 0 };
      const nowMs = this.now();
      const shouldLog = prior.signature !== signature
        || nowMs - prior.lastLoggedAt >= this.failureLogIntervalMs;
      prior.attempts += 1;
      prior.signature = signature;
      if (shouldLog) {
        prior.lastLoggedAt = nowMs;
        this.log("send-failed", `${summary} attempt=${prior.attempts} -> ${errorText}`);
      }
      this.failures.set(key, prior);
    }
    return action;
  }
}
