// Coach tool surface (Plan 036 — agentic F1).
//
// Tool-calling layer for the main coaching conversation. Each tool maps 1:1 to
// a text marker the model previously emitted (see weekCard.js `extract`); the
// model now *requests* the side effect as a structured call and hand-written
// code in app.js *validates and executes* it. Per DT24 the control does not
// move — these are intents, not actions.
//
// `extractFromToolCalls` returns the EXACT same shape as `extract`, so every
// downstream persistence/rendering branch in app.js is identical for both the
// tool path and the marker fallback.

import { BUTTON_LABEL_MAX } from "./weekCard.js";

// OpenAI / OpenRouter `tools` array. Names + arg shapes mirror the markers:
//   setProfileField   ← ONBOARD_NAME / ONBOARD_LOCATION / ONBOARD_MOTIVATION
//   completeOnboarding ← ONBOARD_COMPLETE
//   scheduleActivity  ← ```json Week Card block
//   setTtmStage       ← [TTM: <Stage>]
//   offerChoices      ← [BTN: <label>] options
export const COACH_TOOLS = [
  {
    type: "function",
    function: {
      name: "setProfileField",
      description:
        "Save one onboarding profile field the moment the user provides it (their name, neighbourhood, or motivation). Call this during onboarding as each answer comes in.",
      parameters: {
        type: "object",
        properties: {
          field: {
            type: "string",
            enum: ["name", "location", "motivation"],
            description: "Which profile field to set.",
          },
          value: {
            type: "string",
            description:
              "The value the user gave. For motivation when the user taps 'Skip for now', use the literal 'Not stated'.",
          },
        },
        required: ["field", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "completeOnboarding",
      description:
        "Call once, at the end of onboarding, after name, location, interests, and motivation are all collected. Then proceed to Stage 1 (Warm Open).",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          location: { type: "string" },
          interests: { type: "array", items: { type: "string" } },
        },
        required: ["name", "location", "interests"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "scheduleActivity",
      description:
        "Deliver the Week Card — the one concrete activity the user has committed to this week. Call only at Stage 3, after day, time, and location are confirmed.",
      parameters: {
        type: "object",
        properties: {
          activity: { type: "string", description: "e.g. '15-min evening walk'" },
          duration: { type: "string", description: "e.g. '15 minutes' (optional)" },
          day: {
            type: "string",
            description: "Day name like 'Wednesday', or 'Today' / 'Tomorrow'.",
          },
          time: { type: "string", description: "e.g. '7:30pm' or '7-8pm'." },
          location: {
            type: "string",
            description: "Specific place, or 'Home' for home activities.",
          },
          benefit: {
            type: "string",
            description: "One short, vivid, personally-relevant payoff.",
          },
        },
        required: ["activity", "day", "time", "location", "benefit"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "setTtmStage",
      description:
        "Record a forward shift in the user's readiness (Transtheoretical Model) stage. Use at most once per session, only when confident. Stage can only advance — never regress.",
      parameters: {
        type: "object",
        properties: {
          stage: {
            type: "string",
            enum: ["Precontemplation", "Contemplation", "Preparation", "Action", "Maintenance"],
          },
        },
        required: ["stage"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "offerChoices",
      description:
        "Attach tappable quick-reply buttons for a bounded choice (activity options, day, time, yes/no). Put your conversational text in the message content; pass only the short button labels here.",
      parameters: {
        type: "object",
        properties: {
          choices: {
            type: "array",
            items: { type: "string" },
            description: "2–4 short button labels, each ≤30 characters.",
          },
        },
        required: ["choices"],
      },
    },
  },
];

// Convert an assistant message that carried tool_calls into the same object
// shape `weekCard.extract` returns. The visible reply is the message content;
// markers are not parsed here because in tool mode the model expresses side
// effects as tool calls, not text.
export function extractFromToolCalls(message) {
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];

  let card = null;
  let onboard = null;
  let onboardName = null;
  let onboardLocation = null;
  let onboardMotivation = null;
  let ttmStage = null;
  const buttons = [];

  for (const tc of toolCalls) {
    const name = tc?.function?.name;
    let args = {};
    try {
      args = JSON.parse(tc?.function?.arguments || "{}");
    } catch {
      continue; // malformed args — skip this call, never throw
    }
    // JSON null, arrays and primitives are valid JSON but are not tool
    // argument objects. Ignore them without losing valid conversational text.
    if (!args || typeof args !== "object" || Array.isArray(args)) continue;

    switch (name) {
      case "setProfileField": {
        const value = String(args.value ?? "").trim() || null;
        if (args.field === "name") onboardName = value;
        else if (args.field === "location") onboardLocation = value;
        else if (args.field === "motivation") onboardMotivation = value;
        break;
      }
      case "completeOnboarding":
        onboard = {
          name: args.name,
          location: args.location,
          interests: Array.isArray(args.interests) ? args.interests : [],
        };
        break;
      case "scheduleActivity":
        card = {
          activity: args.activity,
          duration: args.duration,
          day: args.day,
          time: args.time,
          location: args.location,
          benefit: args.benefit,
        };
        break;
      case "setTtmStage":
        ttmStage = args.stage || null;
        break;
      case "offerChoices":
        if (Array.isArray(args.choices)) {
          for (let label of args.choices) {
            label = String(label ?? "").trim();
            if (label.length > BUTTON_LABEL_MAX) {
              label = label.slice(0, BUTTON_LABEL_MAX - 1) + "…";
            }
            if (label) buttons.push(label);
          }
        }
        break;
      default:
        break; // unknown tool — ignore
    }
  }

  const cleaned = String(message?.content ?? "").trim();
  return { card, onboard, onboardName, onboardLocation, onboardMotivation, buttons, ttmStage, cleaned };
}
