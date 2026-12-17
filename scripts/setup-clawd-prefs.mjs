#!/usr/bin/env node
// Registers Orca as a Clawd on Desk custom HTTP agent by merging a minimal
// clawd-prefs.json. On a fresh install it also leaves Claude Code / Codex
// integrations disabled so launching Clawd does not rewrite their hook config.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PREFS_VERSION = 21;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--prefs") args.prefs = argv[++i];
    else if (arg === "--orca-dir") args.orcaDir = argv[++i];
    else if (arg === "--orca-exe") args.orcaExe = argv[++i];
    else if (arg === "--disable-builtin-hooks") args.disableBuiltinHooks = true;
    else if (arg === "--pin-hud") args.pinHud = true;
  }
  return args;
}

function defaultOrcaDir() {
  if (process.env.ORCA_INSTALL_DIR) return process.env.ORCA_INSTALL_DIR;
  return "C:/Program Files/Orca";
}

function appDataDir() {
  if (process.platform === "win32") {
    return process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support");
  }
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
}

export function buildOrcaCustomApplication({ orcaDir = defaultOrcaDir(), orcaExe } = {}) {
  const executablePath = orcaExe
    ? path.resolve(orcaExe)
    : path.win32.join(path.win32.normalize(orcaDir), "Orca.exe");
  const name = "Orca";
  const key = process.platform === "win32" || orcaExe
    ? executablePath.toLowerCase()
    : executablePath;
  const id = `custom-${name.toLowerCase()}-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
  return {
    id,
    name,
    sourcePath: orcaDir,
    executablePath,
    processName: path.win32.basename(executablePath).replace(/\.app$/i, ""),
    category: "code",
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const prefsPath = args.prefs || path.join(appDataDir(), "clawd-on-desk", "clawd-prefs.json");
  const orcaExe = args.orcaExe || (args.orcaDir ? undefined : undefined);
  const orcaDir = args.orcaDir || defaultOrcaDir();
  const application = buildOrcaCustomApplication({ orcaDir, orcaExe });

  let prefs = {};
  let existed = false;
  if (fs.existsSync(prefsPath)) {
    existed = true;
    try {
      prefs = JSON.parse(fs.readFileSync(prefsPath, "utf8"));
    } catch (err) {
      console.error(`Refusing to overwrite invalid prefs: ${prefsPath}: ${err.message}`);
      process.exit(1);
    }
  }

  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) prefs = {};
  if (!Number.isFinite(prefs.version)) prefs.version = PREFS_VERSION;
  if (!prefs.lang) prefs.lang = "zh";
  if (!prefs.theme) prefs.theme = "clawd";

  const applications = Array.isArray(prefs.customApplications) ? [...prefs.customApplications] : [];
  const existingIndex = applications.findIndex((entry) => entry && entry.id === application.id);
  if (existingIndex >= 0) applications[existingIndex] = { ...applications[existingIndex], ...application };
  else applications.push(application);
  prefs.customApplications = applications;

  const agents = prefs.agents && typeof prefs.agents === "object" && !Array.isArray(prefs.agents)
    ? { ...prefs.agents }
    : {};
  if (!existed || args.disableBuiltinHooks) {
    agents["claude-code"] = { ...(agents["claude-code"] || {}), enabled: false, integrationInstalled: false };
    agents.codex = { ...(agents.codex || {}), enabled: false, integrationInstalled: false };
  }
  agents[application.id] = {
    ...(agents[application.id] || {}),
    integrationInstalled: false,
    enabled: true,
    permissionsEnabled: false,
    notificationHookEnabled: true,
  };
  prefs.agents = agents;
  if (args.pinHud) prefs.sessionHudPinned = true;

  fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
  fs.writeFileSync(prefsPath, `${JSON.stringify(prefs, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({
    prefsPath,
    existed,
    agentId: application.id,
    executablePath: application.executablePath,
    theme: prefs.theme,
    lang: prefs.lang,
  }, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isMain) main();
