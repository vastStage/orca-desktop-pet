import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveOrcaCli, DEFAULT_ORCA_TIMEOUT_MS } from "./config.mjs";

const execFileAsync = promisify(execFile);

export async function runOrcaJson(args, options = {}) {
  const cli = options.cli || resolveOrcaCli();
  const timeout = options.timeoutMs || DEFAULT_ORCA_TIMEOUT_MS;
  let stdout;
  try {
    ({ stdout } = await execFileAsync(cli, args, {
      timeout,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    }));
  } catch (err) {
    const detail = err && err.killed
      ? `timed out after ${timeout}ms`
      : (err && err.message) || "failed to run orca";
    throw new Error(`orca ${args.join(" ")}: ${detail}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    throw new Error(`orca ${args.join(" ")}: invalid JSON (${err.message})`);
  }
  if (!parsed || parsed.ok === false) {
    const message = parsed && parsed.error && parsed.error.message
      ? parsed.error.message
      : `orca ${args.join(" ")} returned ok=false`;
    throw new Error(message);
  }
  return parsed.result !== undefined ? parsed.result : parsed;
}

export async function fetchOrcaAgents(options = {}) {
  const result = await runOrcaJson(["agent", "list", "--json"], options);
  return Array.isArray(result && result.agents) ? result.agents : [];
}

// Worktree listing enriches agent rows with branch/displayName/outcome.
// It is optional: older/remote hosts may refuse it, so callers treat failure as empty.
export async function fetchOrcaWorktrees(options = {}) {
  try {
    const result = await runOrcaJson(["worktree", "ps", "--json"], options);
    return Array.isArray(result && result.worktrees) ? result.worktrees : [];
  } catch {
    return [];
  }
}

export async function fetchOrcaSnapshot(options = {}) {
  const [agents, worktrees] = await Promise.all([
    fetchOrcaAgents(options),
    fetchOrcaWorktrees(options),
  ]);
  return { agents, worktrees, fetchedAt: Date.now() };
}
