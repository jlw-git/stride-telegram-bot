// A pending plan is a proposal, never a saved goal. Keep its calendar instant
// anchored to when the details were offered so "today" cannot drift overnight.
import { nextOccurrence, parseClockTime, resolveDurationMinutes } from "./weekCard.js";

const DAY = /\b(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thurs?|fri|sat|sun)\b|\b\d{4}-\d{2}-\d{2}\b/gi;
const CLOCK = /(?<![\d:.])\b(?:\d{1,2}(?:[:.]\d{2})?\s*[ap]m|\d{2}[:.]\d{2}|noon|midnight)\b/gi;
const ACTIVITY = /\b(?:(?:gentle|easy|brisk|short|indoor|outdoor|morning|evening|lunchtime)\s+){0,2}(?:walk(?:ing)?|run(?:ning)?|jog(?:ging)?|yoga|stretch(?:ing|es)?|swim(?:ming)?|cycl(?:e|ing)|bike ride|gym(?: session)?)\b/gi;
const DURATION = /\b\d+(?:\.\d+)?[ -]*(?:minutes?|mins?|hours?|hrs?)\b/gi;
const unique = values => [...new Set(values.map(value => value.toLowerCase()))];
const clockLabel = clock => `${clock.hour % 12 || 12}${clock.minute ? `:${String(clock.minute).padStart(2, "0")}` : ""}${clock.hour < 12 ? "am" : "pm"}`;
const clean = text => String(text ?? "").replace(/[*_`]/g, "").replace(/[’‘]/g, "'")
  .replace(/[‐‑‒–—]/g, "-").replace(/\b([ap])\s*\.\s*m\.(?=\s|$|[,!?])/gi, "$1m").trim();

export function stripJournalScaffolding(text) {
  return String(text ?? "").replace(/^\s*`{0,3}#{1,3}\s+\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?(?:\s*\(continued\))?\s*`{0,3}\s*\n*/gim, "").trim();
}

export function isPlanAcceptance(text) {
  return /^(?:(?:yes|yep|yup|yeah|sure|ok|okay|sounds good|that works|go ahead|do it|let's do it|let's do that)(?:,?\s+(?:please|thanks|thank you|save it|save the plan|save this plan|let's do it))?|please save (?:it|the plan|this plan)|save (?:it|the plan|this plan))[.!🌿\s]*$/iu.test(clean(text));
}

export function isPlanRefusal(text) {
  return /^(?:no(?:pe)?(?: thanks)?|not now|no thanks|cancel(?: (?:it|the plan))?|forget it|don't save(?: it)?|do not save(?: it)?|stop(?: planning)?|leave me alone)[.!\s]*$/i.test(clean(text));
}

export function extractPlanFields(input, profile = {}, { partial = false, now = new Date() } = {}) {
  let invalidAnnotation = false;
  const text = clean(input).replace(/\b(today|tonight|tomorrow)\s*\((mon(?:day)?|tues?(?:day)?|wed(?:nesday)?|thurs?(?:day)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\)/gi, (original, relative, weekday) => {
    const relativeDay = nextOccurrence(relative, "11:59pm", now);
    const namedDay = nextOccurrence(weekday, "11:59pm", now);
    if (!relativeDay || relativeDay.getTime() !== namedDay?.getTime()) { invalidAnnotation = true; return original; }
    return relative;
  });
  if (invalidAnnotation) return null;
  // Multiple alternatives, negation and questions about feasibility are not
  // commitments. Leave those to contextual coaching rather than infer a plan.
  if (!text || text.length > 1800 || /\b(?:or|instead|another day|different|think about|maybe|might|not|no|don't|do not|can't|cannot|won't)\b/i.test(text)) return null;
  // These are explicit but unsupported changes, not omitted fields. Returning
  // no extraction prevents a partial update from inheriting an older value.
  if (/\b\d+(?:\.\d+)?\s*(?:[-–—]|to)\s*\d+\s*(?:min|hour|hr)/i.test(text) ||
      /\b\d{1,2}(?:[:.]\d{1,2})?\s*(?:[ap]m)?\s*(?:[-–—]|to)\s*\d{1,2}(?:[:.]\d{1,2})?\s*[ap]m\b/i.test(text) ||
      /\b(?:next|this)\s+(?:mon|tue|wed|thu|fri|sat|sun)/i.test(text) ||
      /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|half|quarter)\s+(?:minutes?|mins?|hours?|hrs?)\b/i.test(text) ||
      /\b(?:UTC|GMT|[ECMP][DS]T|IST|BST|CET|CEST|JST|AEST|AEDT)\b|\b(?:Singapore|London|Tokyo|New York|local) time\b/i.test(text)) return null;
  const suppliedClocks = [...text.matchAll(/\b(?:at|from|start(?:ing)?(?: at)?)\s+(\d{1,2}(?:[:.]\d{1,2})?\s*(?:[ap]m)?)(?!\d)/gi)];
  if (suppliedClocks.some(match => !parseClockTime(match[1])) ||
      /^\d{1,2}(?:[:.]\d{1,2})?\s*(?:[ap]m)?[.!]?$/.test(text) && !parseClockTime(text.replace(/[!]$/, ""))) return null;
  const activities = [...text.matchAll(ACTIVITY)];
  if (unique(activities.map(m => m[0])).length > 1) return null;
  if (!activities.length && !partial) return null;
  const activity = activities[0];
  const clauses = text.split(/(?<!\d)[.!?;\n](?!\d)/u);
  const clauseIndex = activity ? clauses.findIndex(piece => piece.includes(activity[0])) : -1;
  const clause = clauseIndex >= 0 ? clauses[clauseIndex] : text;
  // A finish-only continuation can qualify this activity. An unrelated event
  // or a later corrected start must go through contextual clarification.
  const continuation = clauses[clauseIndex + 1]?.trim() ?? "";
  const finishContinuation = /^(?:(?:with )?an aim to |aim(?:ing)? to |and )?(?:finish|end)(?:ing)?\s+(?:by|at)\s+/i.test(continuation) ? continuation : "";
  const scheduleText = `${clause} ${finishContinuation}`;
  if (activity && clauses.some((piece, index) => index !== clauseIndex && piece !== finishContinuation &&
      piece.trim() !== finishContinuation && (piece.match(CLOCK) || piece.match(DURATION) || piece.match(DAY)))) return null;
  const times = [...scheduleText.matchAll(CLOCK)].filter(m => !/\b(?:finish|end)(?:ing)?(?:\s+by|\s+at)?\s*$/i.test(scheduleText.slice(0, m.index)));
  const clocks = unique(times.map(m => {
    const value = parseClockTime(m[0]);
    return value ? clockLabel(value) : m[0];
  }));
  if (clocks.length > 1) return null;
  const days = unique(clause.match(DAY) ?? []);
  if (days.length > 1) return null;
  const fields = {};
  if (activity) fields.activity = activity[0][0].toUpperCase() + activity[0].slice(1);
  if (clocks.length) fields.time = clocks[0];
  if (days.length) fields.day = days[0];
  const durationSource = activity ? clause.slice(Math.max(0, clause.indexOf(activity[0]) - 35)) : clause;
  const durations = unique(durationSource.match(DURATION) ?? []);
  if (durations.length > 1) return null;
  if (durations.length === 1) fields.duration = durations[0];
  // An explicit start and finish on the same afternoon can specify duration;
  // reject overnight/range guesses and conflicting explicit minutes.
  if (fields.time) {
    const finish = scheduleText.match(/\b(?:finish|end)(?:ing)?(?:\s+(?:it|the (?:jog|run|walk)))?\s+(?:by|at)\s+(\d{1,2}(?:[:.]\d{2})?\s*[ap]m|\d{2}[:.]\d{2})/i);
    const start = parseClockTime(fields.time), end = finish && parseClockTime(finish[1]);
    const minutes = start && end && (end.hour * 60 + end.minute - start.hour * 60 - start.minute);
    if (finish && (!(minutes > 0 && minutes <= 180) || fields.duration && resolveDurationMinutes(fields) !== minutes)) return null;
    if (minutes > 0 && minutes <= 180 && !fields.duration) fields.duration = `${minutes} minutes`;
  }
  const place = clause.match(/\b(?:at|near|around|in)\s+((?!(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|noon|midnight|the|a|an)\b)[a-z][\w'-]*(?:\s+(?!(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|at|on|for|from|starting|finishing|and|with|would|by)\b)[a-z][\w'-]*){0,4})(?=\s*(?:[,?.!]|$|\b(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|at|on|for|from|starting|finishing|and|with|would|by)\b))/i);
  if (place) fields.location = /^(?:at|in)$/i.test(place[0].split(" ")[0]) ? place[1] : `Near ${place[1]}`;
  if (activity && !fields.location) fields.location = /\b(?:home|indoor)\b/i.test(text) ? "Home" : !partial && profile.location ? `Near ${profile.location}` : null;
  // Standalone numbers, acknowledgements and arbitrary prose must never
  // modify a pending plan. At least one explicit planning field is required.
  return Object.values(fields).some(Boolean) ? fields : null;
}

export function proposalFromReply(reply, profile, now = new Date(), context = null) {
  const text = clean(reply);
  const questions = text.match(/[^.!?]*(?:\.(?=\d)[^.!?]*)*\?/g) ?? [];
  // Consent belongs to the question actually asked. A historical activity or
  // an invitation to discuss alternatives is never a save confirmation.
  if (questions.length !== 1 && !(questions.length === 2 && /^\s*how about\b/i.test(questions[0]))) return null;
  const question = questions.at(-1) ?? "";
  const refersToPlan = /\b(?:save (?:this plan|that plan|the plan|it)|make this (?:a )?saved|does that work for you|does (?:that|this) sound good|shall we (?:do|save) (?:this|that)(?: plan)?)\s*\?/i.test(question);
  const offersActivity = /\b(?:(?:shall|can|should) I save|would you like (?:me to save|to save)|how about)\b/i.test(question) && Boolean(question.match(ACTIVITY));
  const startQuestion = question.match(/\bhow about starting at\b[^?]*\?/i)?.[0];
  // The observed save question may include a duration before "plan".
  const savedPlan = /\bwould you like to make this a saved(?:[ -]+\d+[ -]+minutes?)?[ -]+plan\s*\?/i.test(question);
  if (!refersToPlan && !offersActivity && !savedPlan && !startQuestion) return null;
  const questionStart = text.lastIndexOf(question);
  const questionDuration = unique(question.match(DURATION) ?? []);
  // A referential save question can supply the duration, while text after it
  // can describe the calendar reminder. Neither is a new activity/start time.
  const referential = !question.match(ACTIVITY) && (refersToPlan || savedPlan);
  const planText = text.slice(0, questionStart + (referential ? 0 : question.length));
  if (/\b(?:prefer|something else|another|discuss|you did|you went|you completed|yesterday|last week)\b/i.test(planText)) return null;
  if (/\b(?:next|this)\s+(?:mon|tue|wed|thu|fri|sat|sun)/i.test(planText)) return null;
  let fieldText = planText;
  let headingVenue = null;
  const timedHeadings = String(reply).split("\n").filter(line => /^\s*\*\*.+\*\*\s*$/.test(line))
    .map(clean).filter(line => line.match(ACTIVITY) && line.match(DURATION) && line.match(CLOCK));
  if (referential && timedHeadings.length) {
    if (timedHeadings.length !== 1) return null;
    const heading = timedHeadings[0];
    const rest = planText.replace(heading, "");
    if (rest.match(CLOCK) || rest.match(DURATION)) return null;
    // A place supplied outside the heading is meaningful too. Keep this
    // unsupported layout on the clarification path instead of erasing it.
    if (/\b(?:at|near|around|in)\s+[a-z]/i.test(rest)) return null;
    const activityRoot = value => value.match(/walk|run|jog|yoga|stretch|swim|cycl|bike|gym/i)?.[0].toLowerCase();
    if ([...rest.matchAll(ACTIVITY)].some(match => activityRoot(match[0]) !== activityRoot(heading))) return null;
    const restDays = unique(rest.match(DAY) ?? []);
    if (restDays.length > 1) return null;
    fieldText = `${heading} ${restDays[0] ?? ""}`;
    const venue = heading.match(/^([A-Z][\w' -]{1,60}?)\s+-\s+(?=\d{1,2}(?:[:.]\d{2})?\s*[ap]m\b)/);
    if (venue) headingVenue = venue[1].trim();
  }
  if (startQuestion && !question.match(ACTIVITY)) {
    // A single activity heading followed by "How about starting at ...?"
    // is one offer. Join only those two pieces; reject competing details in
    // the intervening prose rather than treating any nearby time as its start.
    const activityLines = planText.split("\n").filter(line => line.match(ACTIVITY));
    if (activityLines.length !== 1 || !activityLines[0].match(DURATION)) return null;
    const rest = planText.replace(activityLines[0], "").replace(question, "");
    if (rest.match(DAY) || rest.match(CLOCK) || rest.match(DURATION) || rest.match(ACTIVITY)) return null;
    fieldText = `${activityLines[0]} ${startQuestion}`;
    const label = activityLines[0].trim().match(/^((?:[A-Z][\w'-]*\s+){1,4})(?:walk|run|jog)\s*[–—-]\s*\d/);
    if (label && !/^(?:gentle|short|easy|morning|evening|lunchtime|brisk|outdoor|indoor|a|an|the)$/i.test(label[1].trim())) headingVenue = label[1].trim();
  }
  const fields = extractPlanFields(fieldText, context?.location ? {} : profile, { now });
  if (!fields) return null;
  if (headingVenue) fields.location = headingVenue;
  if (referential && questionDuration.length) {
    if (questionDuration.length !== 1 || /\d+\s*[-–—]\s*\d+/.test(question)) return null;
    const minutes = resolveDurationMinutes({ duration: questionDuration[0] });
    if (!minutes || fields.duration && resolveDurationMinutes(fields) !== minutes) return null;
    fields.duration = `${minutes} minutes`;
  }
  // The current user request can already specify a day which the concise
  // offer omits. Carry only explicitly extracted current-request fields.
  return makePendingPlan(fields, { now, previous: context ? { card: context } : null, status: "offered" });
}

export function makePendingPlan(card, { now = new Date(), previous = null, status = "collecting", commitRequested = false } = {}) {
  const reference = previous?.reference_at ? new Date(previous.reference_at) : now;
  const merged = { ...(previous?.card ?? {}), ...Object.fromEntries(Object.entries(card).filter(([, value]) => value != null && value !== "")) };
  const scheduled = merged.day && merged.time ? nextOccurrence(merged.day, merged.time, reference) : null;
  const minutes = resolveDurationMinutes(merged);
  if (minutes != null) merged.duration = `${minutes} minutes`;
  const expires = Math.min(reference.getTime() + 24 * 60 * 60 * 1000, scheduled?.getTime() ?? Infinity);
  return { card: merged, scheduled_iso: scheduled?.toISOString() ?? null,
    reference_at: reference.toISOString(), offered_at: now.toISOString(), expires_at: new Date(expires).toISOString(),
    status, commit_requested: previous?.commit_requested || commitRequested };
}

export function missingPlanFields(proposal, now = new Date()) {
  const card = proposal.card;
  const missing = ["activity", "day", "time", "location"].filter(field => typeof card[field] !== "string" || !card[field].trim());
  if (resolveDurationMinutes(card) == null) missing.push("duration");
  if (card.time && !parseClockTime(card.time) && !missing.includes("time")) missing.push("time");
  // Check each field separately so a malformed time does not erase a valid day.
  const reference = new Date(proposal.reference_at);
  if (card.day && !nextOccurrence(card.day, "11:59pm", reference) && !missing.includes("day")) missing.push("day");
  if (card.day && card.time && !missing.includes("day") && !missing.includes("time") &&
      (!proposal.scheduled_iso || Date.parse(proposal.scheduled_iso) <= now.getTime())) missing.push("day");
  return [...new Set(missing)];
}

export function planQuestion(proposal, now = new Date()) {
  const missing = missingPlanFields(proposal, now);
  const known = [proposal.card.activity, proposal.card.duration, proposal.card.day, proposal.card.time].filter(Boolean).join(" · ");
  if (!missing.length) return `${known}${proposal.card.location ? ` · ${proposal.card.location}` : ""}. Save this plan? 🌿`;
  const names = { activity: "activity", day: "day", time: "start time (with am/pm)", duration: "duration in minutes", location: "place" };
  return `${known ? `I've kept ${known}. ` : ""}What ${missing.map(field => names[field]).join(" and ")} would work? 🌿`;
}

export function pendingPlanExpired(proposal, now = new Date()) {
  return !Number.isFinite(Date.parse(proposal?.expires_at)) || Date.parse(proposal.expires_at) <= now.getTime();
}
