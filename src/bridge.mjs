#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { resolveBridgePort, resolveClawdAgentId, resolveClawdRuntimePath, resolvePollMs } from "./config.mjs";
import { postClawdState, readClawdRuntimeIdentity } from "./clawd.mjs";
import { startEventServer } from "./eventserver.mjs";
import { OrcaBridge } from "./mapping.mjs";
import { fetchOrcaSnapshot } from "./orca.mjs";

export function defaultLog(level, message) {
  const stamp = new Date().toISOString();
  process.stdout.write(`${stamp} [${level}] ${message}\n`);
}

export function parseArgs(argv) {
  const args = { once: false, events: true };
  for (const arg of argv) {
    if (arg === "--once") args.once = true;
    if (arg === "--no-events") args.events = false;
  }
  return args;
}

// Wires the OrcaBridge to a transport (Clawd /state), an Orca snapshot source
// and the loopback event server. Poll failures and Clawd restarts are handled
// here so both event and polling paths share the same recovery behavior.
export function createBridgeRuntime({
  agentId,
  pollMs,
  runtimePath,
  eventPort,
  events = true,
  once = false,
  fetchSnapshot = fetchOrcaSnapshot,
  send = (payload) => postClawdState(payload, { runtimePath }),
  runtimeIdentity = () => readClawdRuntimeIdentity(runtimePath),
  startServer = startEventServer,
  log = defaultLog,
} = {}) {
  const bridge = new OrcaBridge({
    agentId,
    send,
    log: (kind, detail) => log(kind === "sent" ? "INFO" : "WARN", `${kind} ${detail}`),
  });

  let lastRuntimeIdentity = null;
  let lastPollError = null;
  let eventServer = null;

  // Clawd keeps sessions in memory. When it restarts (new ownerPid/port),
  // re-send active sessions while keeping delivered completion reminders
  // silent, and let pending failed sends retry through the normal path.
  async function checkRuntimeChange() {
    const current = runtimeIdentity();
    if (!current || !current.ok) return false;
    if (lastRuntimeIdentity === null) {
      lastRuntimeIdentity = current.identity;
      log("INFO", `Clawd runtime detected: ${current.identity}`);
      return false;
    }
    if (current.identity === lastRuntimeIdentity) return false;
    log(
      "WARN",
      `Clawd runtime changed (${lastRuntimeIdentity} -> ${current.identity}); resyncing active sessions`,
    );
    lastRuntimeIdentity = current.identity;
    await bridge.resyncAfterClawdRestart();
    return true;
  }

  async function pollOnce() {
    await checkRuntimeChange();
    try {
      const snapshot = await fetchSnapshot();
      if (lastPollError) {
        log("INFO", "Orca CLI reachable again");
        lastPollError = null;
      }
      return await bridge.applySnapshot(snapshot);
    } catch (err) {
      const message = (err && err.message) || String(err);
      if (message !== lastPollError) {
        log("WARN", `poll failed: ${message}`);
        lastPollError = message;
      }
      return [];
    }
  }

  async function handleEvent(event) {
    await checkRuntimeChange();
    // First event of a terminal agent may arrive before any poll learned its
    // orcaSessionId. Learn aliases from one snapshot (no state emitted) so the
    // session_id stays canonical across event and poll paths.
    if (typeof bridge.needsTerminalKeyLookup === "function" && bridge.needsTerminalKeyLookup(event)) {
      try {
        const snapshot = await fetchSnapshot();
        if (snapshot) bridge.learnSnapshot(snapshot);
      } catch (err) {
        log("WARN", `event key lookup failed: ${(err && err.message) || err}`);
      }
    }
    return bridge.applyEvent(event);
  }

  async function startEvents() {
    if (once || !events || eventServer) return eventServer;
    try {
      eventServer = await startServer({
        port: eventPort,
        host: "127.0.0.1",
        log,
        onEvent: handleEvent,
      });
      log("INFO", `event server listening on http://127.0.0.1:${eventServer.port}/event`);
    } catch (err) {
      // Polling fallback must keep working even if the event port is unavailable.
      log(
        "WARN",
        `event server failed to start on 127.0.0.1:${eventPort}: ${(err && err.message) || err}; polling only`,
      );
      eventServer = null;
    }
    return eventServer;
  }

  async function close() {
    if (eventServer) {
      await eventServer.close();
      log("INFO", "event server closed");
      eventServer = null;
    }
  }

  return { bridge, pollOnce, handleEvent, startEvents, checkRuntimeChange, close };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pollMs = resolvePollMs();
  const runtimePath = resolveClawdRuntimePath();
  const agentId = resolveClawdAgentId();
  const eventPort = resolveBridgePort();

  defaultLog(
    "INFO",
    `bridge started: agent=${agentId} poll=${pollMs}ms runtime=${runtimePath}`,
  );

  const runtime = createBridgeRuntime({
    agentId,
    pollMs,
    runtimePath,
    eventPort,
    events: args.events,
    once: args.once,
  });

  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  if (args.once) {
    await runtime.pollOnce();
    await runtime.close();
    return;
  }

  await runtime.startEvents();
  while (!stopping) {
    const started = Date.now();
    await runtime.pollOnce();
    const remaining = Math.max(0, pollMs - (Date.now() - started));
    if (stopping) break;
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
  await runtime.close();
  defaultLog("INFO", "bridge stopped");
}

const isEntrypoint = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((err) => {
    defaultLog("ERROR", (err && err.stack) || String(err));
    process.exit(1);
  });
}
