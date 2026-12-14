// Conservative request/context parsing for optional community discovery (DT43).
// These helpers do not mutate coaching state or ask a model to infer intent.
const GROUP_COMMAND = /^\/groups(?:@[a-z0-9_]+)?(?:\s+|$)/i;
const SOCIAL = /\b(?:groups?|clubs?|company|companions?|partners?|budd(?:y|ies)|others|someone|anyone|people)\b/i;
const ACTIVITIES = [
  ["walking", /\b(?:walk(?:ing)?|stroll(?:ing)?)\b/i],
  ["running", /\b(?:run(?:ning)?|jog(?:ging)?|5k|10k|marathon)\b/i],
  ["hiking", /\b(?:hik(?:e|ing)|trek(?:king)?)\b/i],
  ["yoga", /\byoga\b/i],
  ["swimming", /\bswim(?:ming)?\b/i],
  ["cycling", /\b(?:cycl(?:e|ing)|bik(?:e|ing))\b/i],
  ["gym", /\b(?:gym|strength(?: training)?|weights|workout)\b/i],
  ["pilates", /\bpilates\b/i],
  ["dance", /\b(?:danc(?:e|ing)|zumba)\b/i],
  ["badminton", /\bbadminton\b/i],
  ["pickleball", /\bpickleball\b/i],
  ["tai chi", /\btai\s*chi\b/i],
];

const normalise = (value) => String(value || "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const activityMatches = (text) => ACTIVITIES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
const hasUnresolvedActivityRequest = (text) => /\b(?:find|show|recommend|suggest|looking for|look for|search for|want|like)\b.*\b(?:people|someone|anyone|companions?|partners?|buddies)\s+to\s+(?:do|go)\s+\p{L}/iu.test(text);

function requestedTimes(text) {
  const clocks = [...text.matchAll(/\b(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)\b/gi)]
    .map((clock) => `${clock[1]}${clock[2] && clock[2] !== "00" ? `:${clock[2]}` : ""}${clock[3].toLowerCase()}`);
  if (clocks.length) return [...new Set(clocks)];
  // These are ranking reference points, not a proposed or saved appointment.
  return [
    [/\b(?:lunchtime|lunch time|noon)\b/i, "12:30pm"],
    [/\bmorning\b/i, "8am"], [/\bafternoon\b/i, "3pm"], [/\bevening\b/i, "8pm"],
  ].filter(([pattern]) => pattern.test(text)).map(([, time]) => time);
}

export function isGroupRequest(text) {
  const input = normalise(text);
  if (GROUP_COMMAND.test(input)) return true;
  if (!SOCIAL.test(input)) return false;
  // Declines and statements of preference should remain ordinary coaching.
  if (/\b(?:no thanks|not interested|prefer (?:to \w+ )?alone|rather (?:\w+ ){0,3}alone)\b/i.test(input) ||
      /\b(?:no|not|don't|do not|avoid|without)\b[^.!?;]{0,45}\b(?:groups?|clubs?|company|companions?|partners?|budd(?:y|ies)|others|people|anyone|someone)\b/i.test(input)) return false;
  const groupNoun = /\b(?:groups?|clubs?)\b/i.test(input);
  const movement = activityMatches(input).length > 0;
  const contextualCompany = /\b(?:want|would like|i'd like|need)\s+(?:some\s+)?company[.!?]*$/i.test(input) ||
    /\b(?:can|could) i\s+do (?:this|that) with others\b/i.test(input);
  // People/company alone can mean emotional support or work. Those messages
  // must keep their ordinary safety/coaching route and pending-answer owner.
  if (!groupNoun && !movement && !contextualCompany && !hasUnresolvedActivityRequest(input)) return false;
  if (/\b(?:find|show|recommend|suggest|looking for|look for|search for)\b/i.test(input)) return true;
  if (/\b(?:any|where|are there|is there|can you|could you)\b/i.test(input)) return true;
  if (/\b(?:want|would like|i'd like|need|join)\b/i.test(input)) return true;
  if (/\b(?:can|could) i\b.*\bwith (?:others|someone|people|a group|a club)\b/i.test(input)) return true;
  // A short search-like fragment is clear; "I go to a running club" is not.
  return /^(?:walking|running|hiking|yoga|swimming|cycling|gym|pilates|dance|badminton|pickleball|tai chi)\s+(?:groups?|clubs?)\b/i.test(input);
}

function explicitArea(text) {
  const matches = [...text.matchAll(/\b(?:near|around|in|at)\s+(.+?)(?=\s+\b(?:near|around|in|at)\b|[?.!;\n]|$)/gi)];
  for (const match of matches) {
    const area = match[1]
      .replace(/\s+(?:for|with|that|which|where|on|at)\b.*$/i, "")
      .replace(/\s+(?:please|thanks|thank you)$/i, "")
      .replace(/[,\s]+$/, "")
      .trim();
    if (/^(?:(?:the|this|next|a)\s+)?(?:morning|afternoon|evening|night|weekend|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|^\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i.test(area)) continue;
    if (/^(?:me|home|my (?:home|area|neighbourhood|neighborhood))$/i.test(area)) return null;
    if (area && area.length <= 100) return area;
  }
  return null;
}

function contextualArea(value) {
  const area = normalise(value);
  return area && !/^(?:home|near home|nearby|near me|outside|indoors|outdoors|park|the park|gym|the gym)$/i.test(area) ? area : null;
}

function contextualActivity(value) {
  const activity = normalise(value);
  if (!activity) return [];
  if (/\b(?:or|and)\b|[,/]/i.test(activity)) return [null, null];
  const matches = activityMatches(activity);
  if (matches.length) return matches;
  // A saved, single activity can be used even outside the common vocabulary.
  return [activity];
}

export function resolveGroupRequest(text, profile = {}, goal = null) {
  const input = normalise(text);
  const args = input.replace(GROUP_COMMAND, "").trim();
  const command = GROUP_COMMAND.test(input);
  let location = explicitArea(args);
  // Exclude place names from activity detection (e.g. "Gym Road").
  const activityPart = args.replace(/\b(?:near|around|in|at)\s+.*$/i, "");
  let activities = activityMatches(activityPart);
  if (activities.length === 0 && hasUnresolvedActivityRequest(activityPart)) {
    return { clarification: "Which activity would you like a group for? Include its name and area after /groups, such as /groups sailing near Bedok." };
  }
  let usesSavedActivity = false;
  if (/\b(?:or|and)\b|[,/]/i.test(activityPart)) activities = [null, null];

  if (!command && activities.length === 0) {
    const beforeGroup = activityPart.match(/^(.*?)\b(?:groups?|clubs?)\b/i)?.[1];
    const afterSocial = activityPart.match(/\b(?:groups?|clubs?|company)\s+for\s+(.+)$/i)?.[1];
    const phrase = normalise(afterSocial || beforeGroup || "")
      .replace(/^(?:(?:can|could|would) you\s+)?(?:(?:please\s+)?(?:find|show|recommend|suggest)(?: me)?|are there|is there|i(?:'d| would)? (?:like|want|need)|i'm looking for)\s*/i, "")
      .replace(/^(?:to\s+)?(?:join|find|try|get|see)\s+/i, "")
      .replace(/^(?:(?:a|an|any|some|local|nearby|my)(?:\s+|$))+/i, "")
      .trim();
    if (phrase && !/\b(?:i|you|me|can|could|would|to|please|for|with|do|want|like|need|join|find|anywhere)\b/i.test(phrase) && phrase.split(/\s+/).length <= 5 && /^[\p{L}\p{N} '-]+$/u.test(phrase)) {
      activities = /\b(?:or|and)\b/i.test(phrase) ? [null, null] : [phrase];
    }
  }

  if (command && args && activities.length === 0) {
    // Explicit command arguments may name a less common activity. Keep a
    // bounded activity phrase, never send the whole free-form request as one.
    const phrase = activityPart.replace(/\b(?:groups?|clubs?)\b/gi, "").trim();
    if (phrase && phrase.split(/\s+/).length <= 5 && /^[\p{L}\p{N} '-]+$/u.test(phrase)) {
      activities = /\b(?:or|and)\b/i.test(phrase) ? [null, null] : [phrase];
    }
  }

  // Support compact "/groups running Bedok" without treating "or yoga" as
  // a location. Natural language uses the clearer in/near/around form.
  if (command && activities.length === 1 && !location && !/\b(?:near|around|in|at)\b/i.test(args)) {
    const pattern = ACTIVITIES.find(([name]) => name === activities[0])?.[1];
    const match = pattern && args.match(pattern);
    if (match?.index === 0) {
      const remainder = args.slice(match[0].length).replace(/^\s*(?:groups?|clubs?)\b/i, "").trim();
      if (remainder && !/\b(?:or|and|with|for|please|nearby)\b/i.test(remainder) && remainder.length <= 100) location = remainder;
    }
  }

  if (activities.length === 0) {
    activities = contextualActivity(goal?.activity);
    usesSavedActivity = activities.length === 1 && Boolean(activities[0]);
    if (activities.length === 0) {
      const interests = Array.isArray(profile.interests) ? profile.interests : normalise(profile.interests).split(",").filter(Boolean);
      activities = interests.flatMap(contextualActivity);
      activities = [...new Set(activities)];
    }
  }
  if (!location && /\b(?:near me|near home|near my (?:home|area|neighbourhood|neighborhood)|nearby)\b/i.test(args)) {
    location = contextualArea(profile.location) || contextualArea(goal?.location);
  }
  location ||= contextualArea(goal?.location) || contextualArea(profile.location);

  if (activities.length > 1) return { clarification: "Which activity would you like a group for? Try /groups walking near Bedok, for example." };
  if (location && /\b(?:or|and)\b/i.test(location)) return { clarification: "Which neighbourhood should I look in? You can include it after /groups and the activity." };
  if (!activities[0] && !location) return { clarification: "Which activity and neighbourhood should I look in? For example: /groups walking near Bedok." };
  if (!activities[0]) return { clarification: "Which activity would you like a group for? You can include it after /groups." };
  if (!location) return { clarification: "Which neighbourhood should I look in? Include the activity and area, such as /groups walking near Bedok." };
  const times = requestedTimes(args);
  if (times.length > 1) return { clarification: "Which time of day should I look for? Include it after /groups with the activity and area." };
  const savedTimes = usesSavedActivity ? requestedTimes(normalise(goal?.time)) : [];
  const time = times[0] || (savedTimes.length === 1 ? savedTimes[0] : null);
  return { activity: activities[0], location, ...(time ? { time } : {}) };
}
