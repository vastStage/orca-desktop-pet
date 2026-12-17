// Orca plugin worker: forwards agent.status.changed events to the local
// orca-desktop-pet bridge (127.0.0.1 only). Fails open: if the bridge is not
// running, the event is logged and dropped; Orca is never affected.

const BRIDGE_EVENT_URL = process.env.ORCA_DESKTOP_PET_BRIDGE_URL || "http://127.0.0.1:17890/event";
const FORWARD_TIMEOUT_MS = 800;

let subscription = null;

async function forward(payload) {
  const body = JSON.stringify({
    source: "orca-plugin",
    pluginReceivedAt: Date.now(),
    event: payload,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FORWARD_TIMEOUT_MS);
  try {
    const res = await fetch(BRIDGE_EVENT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[orca-desktop-pet] bridge returned HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn(`[orca-desktop-pet] bridge forward failed: ${(err && err.message) || err}`);
  } finally {
    clearTimeout(timer);
  }
}

export default function activate(orca) {
  console.log(`[orca-desktop-pet] worker activated, forwarding to ${BRIDGE_EVENT_URL}`);
  subscription = orca.events.on("agent.status.changed", (payload) => {
    console.log(`[orca-desktop-pet] agent.status.changed ${JSON.stringify(payload)}`);
    void forward(payload);
  });
}

export function deactivate() {
  if (subscription && typeof subscription.dispose === "function") subscription.dispose();
  subscription = null;
}
