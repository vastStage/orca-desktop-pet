export const SESSION_TITLE_MAX = 28;
export const STRUCTURED_CHAT_PANE_PREFIX = "structured-agent-session-";
export const TERMINAL_PANE_KEY_RE = /^[\w-]+:[\w-]+$/;
export const WORKTREE_ID_RE = /^[\w-]+::.+$/;

export function isStructuredChatPaneKey(paneKey) {
  return typeof paneKey === "string" && paneKey.startsWith(STRUCTURED_CHAT_PANE_PREFIX);
}

// ORCA_PANE_KEY ("<tabId>:<leafId>") for terminal-pane sessions. Native Chat
// sessions also carry a paneKey ("structured-agent-session-<session>:<uuid>"),
// which is not an Orca terminal pane key and must not be sent as orca_pane_key.
export function terminalPaneKeyFor(source) {
  if (!source || typeof source !== "object") return "";
  const paneKey = typeof source.paneKey === "string" ? source.paneKey.trim() : "";
  if (!paneKey || paneKey.length > 256 || isStructuredChatPaneKey(paneKey)) return "";
  return TERMINAL_PANE_KEY_RE.test(paneKey) ? paneKey : "";
}

// Orca worktree id accepted by `orca worktree activate --worktree id:<id>`.
// Folder workspaces are excluded: the CLI cannot activate them yet.
export function worktreeFocusIdFor(worktreeId) {
  const id = typeof worktreeId === "string" ? worktreeId.trim() : "";
  if (!id || id.length > 512 || /[\0\r\n]/.test(id)) return "";
  if (id.startsWith("folder:")) return "";
  return WORKTREE_ID_RE.test(id) ? id : "";
}

export function truncateTitle(text, max = SESSION_TITLE_MAX) {
  const clean = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`;
}

export function stripBranchRef(branch) {
  return String(branch == null ? "" : branch).trim().replace(/^refs\/heads\//, "");
}

export function buildWorktreeMap(worktrees = []) {
  const map = new Map();
  for (const wt of worktrees) {
    if (!wt) continue;
    const id = wt.worktreeId || wt.id;
    if (id) map.set(id, wt);
  }
  return map;
}

export function buildWorktreeAgentIndex(worktrees = []) {
  const index = new Map();
  for (const wt of worktrees) {
    if (!wt || !Array.isArray(wt.agents)) continue;
    for (const agent of wt.agents) {
      if (!agent) continue;
      if (agent.orcaSessionId) index.set(agent.orcaSessionId, agent);
      if (agent.paneKey) index.set(agent.paneKey, agent);
    }
  }
  return index;
}

export function sessionKeyFor(agent) {
  if (!agent) return "";
  return agent.orcaSessionId || agent.sessionId || agent.paneKey || "";
}

// Display name per requirements 3.3: a user-renamed workspace displayName
// wins; otherwise repo + "/" + feature branch (plain repo on the default
// branch); appended with the truncated Orca session title.
export function buildTaskName(agent, worktreeMap = new Map()) {
  const wt = (agent && worktreeMap.get(agent.worktreeId)) || null;
  const repo = String((wt && wt.repo) || (agent && agent.repo) || "").trim();
  const branch = stripBranchRef((wt && wt.branch) || (agent && agent.branch) || "");
  const displayName = String((wt && wt.displayName) || (agent && agent.workspace) || "").trim();

  const defaultBranch = !branch
    || branch.toLowerCase() === "main"
    || branch.toLowerCase() === "master";
  const displayIsCustom = displayName
    && displayName.toLowerCase() !== "main"
    && displayName !== repo
    && displayName !== branch;

  let base;
  if (displayIsCustom) {
    base = displayName;
  } else if (repo && !defaultBranch) {
    base = `${repo}/${branch}`;
  } else {
    base = repo || displayName || "Orca 任务";
  }

  const title = truncateTitle((agent && agent.title) || "");
  return title && title !== base ? `${base} — ${title}` : base;
}

export function cwdFor(agent, worktreeMap = new Map()) {
  const wt = agent && worktreeMap.get(agent.worktreeId);
  if (wt && typeof wt.path === "string" && wt.path) return wt.path;
  const id = String((agent && agent.worktreeId) || "");
  const marker = id.indexOf("::");
  return marker >= 0 ? id.slice(marker + 2) : "";
}
