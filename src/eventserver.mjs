import http from "node:http";

export const MAX_EVENT_BODY_BYTES = 32 * 1024;

function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text, "utf8"),
  });
  res.end(text);
}

function extractEvent(body) {
  if (!body || typeof body !== "object") return null;
  const event = body.event && typeof body.event === "object" ? body.event : body;
  if (!event || typeof event !== "object") return null;
  if (typeof event.state !== "string" || !event.state) return null;
  if (!event.paneKey && !event.sessionId && !event.terminalId) return null;
  return event;
}

// Loopback-only HTTP intake for Orca plugin events.
// POST /event  body: agent.status.changed payload, or { source, event }
// GET  /health -> { ok: true }
export function startEventServer({ port, host = "127.0.0.1", onEvent, log = () => {} } = {}) {
  if (typeof onEvent !== "function") throw new TypeError("onEvent function is required");
  const server = http.createServer((req, res) => {
    const pathname = String(req.url || "").split("?")[0];

    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, { ok: true, service: "orca-desktop-pet-bridge" });
      return;
    }
    if (req.method !== "POST" || pathname !== "/event") {
      sendJson(res, 404, { ok: false, error: "not found" });
      return;
    }

    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_EVENT_BODY_BYTES) {
        tooLarge = true;
        sendJson(res, 413, { ok: false, error: "body too large" });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        sendJson(res, 400, { ok: false, error: "invalid JSON" });
        return;
      }
      const event = extractEvent(body);
      if (!event) {
        sendJson(res, 400, { ok: false, error: "invalid event payload" });
        return;
      }
      (async () => {
        try {
          await onEvent(event, body);
          sendJson(res, 202, { ok: true });
        } catch (err) {
          log("WARN", `event handler failed: ${(err && err.message) || err}`);
          sendJson(res, 202, { ok: true, warning: "event handler failed" });
        }
      })();
    });
    req.on("error", () => {});
  });

  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      const address = server.address();
      resolve({
        server,
        host,
        port: address && typeof address === "object" ? address.port : port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
