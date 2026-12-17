#!/usr/bin/env node
// Manual acceptance helper: post one state event to a running Clawd on Desk.
// Usage: node scripts/send-state.mjs <session_id> <state> <event> "<session_title>"
import { postClawdState } from "../src/clawd.mjs";
import { resolveClawdAgentId } from "../src/config.mjs";

const [sessionId, state, event, title, bubbleText] = process.argv.slice(2);
if (!sessionId || !state || !event) {
  console.error("usage: node scripts/send-state.mjs <session_id> <state> <event> [title] [bubble_text]");
  process.exit(1);
}
const payload = {
  agent_id: resolveClawdAgentId(),
  session_id: sessionId,
  state,
  event,
};
if (title) payload.session_title = title;
if (bubbleText) payload.bubble_text = bubbleText;
const result = await postClawdState(payload);
console.log(JSON.stringify({ payload, result }));
process.exit(result.ok ? 0 : 1);
