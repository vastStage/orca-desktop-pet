import fs from "node:fs";
import http from "node:http";
import { resolveClawdRuntimePath } from "./config.mjs";

export const MAX_STATE_BODY_BYTES = 16 * 1024;

export function defaultRuntimePath(env = process.env) {
  return resolveClawdRuntimePath(env);
}

export function readClawdRuntime(runtimePath = defaultRuntimePath()) {
  let raw;
  try {
    raw = fs.readFileSync(runtimePath, "utf8");
  } catch (err) {
    return {
      ok: false,
      error: err && err.code === "ENOENT"
        ? `runtime.json not found at ${runtimePath}`
        : `cannot read runtime.json: ${(err && err.message) || err}`,
    };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `runtime.json invalid JSON: ${err.message}` };
  }
  if (!data || data.app !== "clawd-on-desk") {
    return {
      ok: false,
      error: `runtime.json app is not clawd-on-desk (got ${JSON.stringify(data && data.app)})`,
    };
  }
  const port = Number(data.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      error: `runtime.json has an invalid port (${JSON.stringify(data.port)})`,
    };
  }
  const ownerNumber = Number(data.ownerPid);
  const ownerPid = Number.isInteger(ownerNumber) && ownerNumber > 0 ? ownerNumber : null;
  return { ok: true, port, ownerPid };
}

// Identity of the running Clawd instance. Used to detect a restart (new
// ownerPid / port) so the bridge can resync its active sessions.
export function readClawdRuntimeIdentity(runtimePath = defaultRuntimePath()) {
  const runtime = readClawdRuntime(runtimePath);
  if (!runtime.ok) return { ok: false, identity: null, error: runtime.error };
  return {
    ok: true,
    identity: `${runtime.port}:${runtime.ownerPid ?? "unknown"}`,
    port: runtime.port,
    ownerPid: runtime.ownerPid,
  };
}

export function describeClawdHttpFailure(status, body = "") {
  const detail = body ? `: ${body}` : "";
  if (status === 204) {
    return "HTTP 204: custom agent disabled or not registered (check Clawd AI Coding Tools registration and CLAWD_AGENT_ID)";
  }
  if (status === 400) return `HTTP 400: request rejected (unknown state or invalid payload)${detail}`;
  if (status === 403) return `HTTP 403: forbidden${detail}`;
  if (status === 413) return "HTTP 413: payload exceeds Clawd limit";
  if (status === 415) return `HTTP 415: unsupported content type${detail}`;
  return `HTTP ${status}${detail}`;
}

// POST one state event to Clawd's loopback /state endpoint.
// The runtime file is re-read on every call because Clawd may restart on a new port.
export function postClawdState(payload, options = {}) {
  const runtimePath = options.runtimePath || defaultRuntimePath();
  const timeoutMs = options.timeoutMs || 3000;
  const runtime = readClawdRuntime(runtimePath);
  if (!runtime.ok) return Promise.resolve({ ok: false, status: 0, error: runtime.error });

  const body = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(body, "utf8");
  if (byteLength > MAX_STATE_BODY_BYTES) {
    return Promise.resolve({ ok: false, status: 0, error: "state payload exceeds 16 KiB" });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = http.request({
      host: "127.0.0.1",
      port: runtime.port,
      path: "/state",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": byteLength,
      },
      timeout: timeoutMs,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (text.length < 300) text += chunk;
      });
      res.on("end", () => {
        const status = res.statusCode || 0;
        const responseBody = text.trim();
        finish({
          ok: status === 200,
          status,
          body: responseBody,
          error: status === 200 ? undefined : describeClawdHttpFailure(status, responseBody),
        });
      });
      res.on("error", (err) => finish({ ok: false, status: 0, error: err.message }));
    });
    req.on("timeout", () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    req.on("error", (err) => finish({ ok: false, status: 0, error: err.message }));
    req.end(body);
  });
}
