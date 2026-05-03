// Event Scout (Plan 026) — finds HPB/OnePA group events for a given activity
// type and location using a web-search-capable LLM via OpenRouter.
//
// Uses a separate "scout model" (default: perplexity/llama-3.1-sonar-large-128k-online)
// so the main coaching LLM never processes untrusted web content.
//
// Output is validated before being sent to the user:
//   - Must be ≤ 400 chars
//   - Must contain at least one recognised event marker (emoji anchor)
// Anything that doesn't pass is silently dropped — a scout failure never blocks
// Week Card delivery.
//
// Enabled by default. Set EVENT_SCOUT_MODEL=off to disable.

const SCOUT_SYSTEM = `You are a Singapore group fitness event finder.
Find 1-2 specific upcoming group fitness or wellness events in Singapore that match the activity type and area provided.

Search these sources: HPB (hpb.gov.sg), ActiveSG (myactivesg.com), OnePA (onepa.gov.sg), PA Sports.

Reply using ONLY this format — no preamble, no explanation:
🏃 [Event name]
📅 [Date and time]
📍 [Venue name]
🔗 [Direct URL]

Separate multiple events with a blank line.
If no relevant upcoming events exist, reply with exactly: NO_EVENTS`;

// Validate scout output before relaying to user.
// Guards against garbled results, over-long web content, or injected instructions.
const EVENT_MARKERS = ["📅", "📍", "🔗", "🏃"];
function isValidEventResponse(text) {
  if (!text || text.length > 400) return false;
  return EVENT_MARKERS.some((m) => text.includes(m));
}

// Find upcoming HPB/OnePA events matching activity + location.
// Returns a formatted Markdown string, or null if nothing found / feature disabled.
export async function findEvents(activity, location, llm, scoutModel) {
  if (!llm || !scoutModel || scoutModel === "off") return null;

  const area = location && location.toLowerCase() !== "home" ? location : "Singapore";
  const query = `Upcoming group ${activity} events in ${area}, Singapore`;

  try {
    const completion = await llm.chat.completions.create({
      model: scoutModel,
      max_tokens: 200,
      messages: [
        { role: "system", content: SCOUT_SYSTEM },
        { role: "user", content: query },
      ],
    });
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    if (!text || text.startsWith("NO_EVENTS")) return null;
    if (!isValidEventResponse(text)) return null;
    return text;
  } catch (err) {
    console.warn("eventScout: search failed —", err?.message ?? err);
    return null;
  }
}
