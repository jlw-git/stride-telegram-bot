#!/usr/bin/env node
// Pure discovery routing/context fixtures. No persistence or network requests.
import assert from "node:assert/strict";
import { isGroupRequest, resolveGroupRequest } from "../groupDiscovery.js";

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }
const profile = { location: "Bedok", interests: ["Walking", "Yoga"] };
const goal = { activity: "evening walk", location: "East Coast Park" };

for (const text of [
  "/groups", "/groups@stride_bot yoga near Tampines", "Any walking groups near Bedok?",
  "Can you find a running club?", "I'd like company for my walk", "Find someone to run with",
  "I'd like company", "Find a running partner",
  "Can I run with a group?",
  "Find people to do sailing near Bedok",
  "Can I do this with others?", "Recommend a pickleball group in Bishan", "yoga groups near Tampines",
]) check(`recognises explicit request: ${text}`, () => assert.equal(isGroupRequest(text), true));

for (const text of [
  "No groups please", "I don't want company", "I'm not interested in running clubs",
  "I'd rather walk alone than join a group", "No thanks, I don't need a group",
  "I go to a running club", "Walking", "I work for a company", "The group was fun yesterday",
  "I prefer to walk alone, no groups", "I'd like to walk without other people",
  "I need someone to talk to", "Can you recommend people for work?", "I don't want to walk with anyone",
  "I don't have anyone to walk with", "Can you recommend a company?", "I need company for work",
]) check(`keeps ordinary/declined text in coaching: ${text}`, () => assert.equal(isGroupRequest(text), false));

check("explicit activity and area override saved context", () => {
  assert.deepEqual(resolveGroupRequest("Find yoga groups near Tampines", profile, goal), { activity: "yoga", location: "Tampines" });
});
check("bare command can use clear current plan", () => {
  assert.deepEqual(resolveGroupRequest("/groups", profile, goal), { activity: "walking", location: "East Coast Park" });
});
check("an empty generic group request does not become an activity", () => {
  for (const text of ["Find a group near Bedok", "Any groups near Bedok?", "Can you find me a club in Bedok?", "I want to join a group near Bedok", "I'd like to find a group in Bedok"]) {
    assert.deepEqual(resolveGroupRequest(text, profile, goal), { activity: "walking", location: "Bedok" });
  }
});
check("home and nearby use the profile neighbourhood", () => {
  for (const text of ["Find a walking group near home", "Any walking groups nearby?", "Find a walking group near me"]) {
    assert.deepEqual(resolveGroupRequest(text, profile, goal), { activity: "walking", location: "Bedok" });
  }
});
check("saved home location falls back to profile area", () => {
  assert.deepEqual(resolveGroupRequest("/groups", { location: "Bedok", interests: ["Walking"] }, { activity: "walk", location: "home" }), { activity: "walking", location: "Bedok" });
});
check("single profile interest works without a goal", () => {
  assert.deepEqual(resolveGroupRequest("/groups", { location: "Bedok", interests: ["Yoga"] }), { activity: "yoga", location: "Bedok" });
});
check("multiple profile interests require clarification", () => {
  assert.match(resolveGroupRequest("/groups", profile).clarification, /Which activity/);
});
check("explicit alternatives do not fall back to a saved activity", () => {
  for (const text of ["Find walking or yoga groups in Tampines", "Find walking or kayaking groups in Tampines", "Find walking and kayaking groups in Tampines"]) {
    assert.match(resolveGroupRequest(text, profile, goal).clarification, /Which activity/);
  }
});
check("multiple activities in a saved goal remain ambiguous", () => {
  assert.match(resolveGroupRequest("/groups", profile, { activity: "yoga or walking", location: "Bedok" }).clarification, /Which activity/);
});
check("missing activity and area get a useful example", () => {
  assert.match(resolveGroupRequest("/groups").clarification, /activity and neighbourhood/);
});
check("missing area is not invented from home", () => {
  assert.match(resolveGroupRequest("/groups walking", {}, { activity: "walk", location: "home" }).clarification, /Which neighbourhood/);
});
check("time-of-day phrases are not mistaken for location", () => {
  assert.deepEqual(resolveGroupRequest("Any walking groups in the morning?", { interests: ["Walking"], location: "Bedok" }), { activity: "walking", location: "Bedok", time: "8am" });
});
check("place-name activity words do not create false ambiguity", () => {
  assert.deepEqual(resolveGroupRequest("Find yoga groups near Gym Road", profile, goal), { activity: "yoga", location: "Gym Road" });
});
check("unknown explicit activity does not silently reuse the saved goal", () => {
  for (const text of ["/groups paddleboarding near Bedok", "Find a paddleboarding group near Bedok", "Find a group for paddleboarding near Bedok"]) {
    assert.deepEqual(resolveGroupRequest(text, profile, goal), { activity: "paddleboarding", location: "Bedok" });
  }
});
check("unknown social movement requests clarify rather than reuse the saved activity", () => {
  for (const text of ["Find people to do sailing near Bedok", "I'd like someone to go sailing near Bedok"]) {
    assert.equal(isGroupRequest(text), true);
    assert.match(resolveGroupRequest(text, profile, goal).clarification, /Which activity/);
  }
});
check("explicit dayparts are preserved as ranking references", () => {
  for (const [phrase, time] of [["morning", "8am"], ["evening", "8pm"], ["lunchtime", "12:30pm"], ["afternoon", "3pm"]]) {
    assert.deepEqual(resolveGroupRequest(`Find ${phrase} walking groups near Bedok`, profile, goal), { activity: "walking", location: "Bedok", time });
  }
});
check("explicit clock time overrides the saved goal time", () => {
  assert.deepEqual(resolveGroupRequest("Find yoga groups at 7:30pm near Tampines", profile, { ...goal, time: "8am" }), { activity: "yoga", location: "Tampines", time: "7:30pm" });
});
check("saved time is used only when the activity came from saved context", () => {
  const timedGoal = { ...goal, time: "7pm" };
  assert.deepEqual(resolveGroupRequest("/groups", profile, timedGoal), { activity: "walking", location: "East Coast Park", time: "7pm" });
  assert.deepEqual(resolveGroupRequest("/groups yoga near Bedok", profile, timedGoal), { activity: "yoga", location: "Bedok" });
  assert.deepEqual(resolveGroupRequest("/groups walking near Bedok", profile, timedGoal), { activity: "walking", location: "Bedok" });
});
check("alternative times are clarified without choosing the first", () => {
  for (const text of ["Find yoga groups near Bedok in the morning or evening", "Find yoga groups near Bedok at 7pm or 8pm"]) {
    assert.match(resolveGroupRequest(text, profile, goal).clarification, /Which time of day/);
  }
});
check("compact command arguments are supported", () => {
  assert.deepEqual(resolveGroupRequest("/groups running Tampines", profile, goal), { activity: "running", location: "Tampines" });
});
check("alternative neighbourhoods are clarified", () => {
  for (const text of ["Find yoga groups in Bedok or Tampines", "Find yoga groups in Bedok and Tampines"]) {
    assert.match(resolveGroupRequest(text, profile, goal).clarification, /Which neighbourhood/);
  }
});
check("profile and goal objects stay untouched", () => {
  const before = JSON.stringify({ profile, goal });
  resolveGroupRequest("Find yoga groups near Tampines", profile, goal);
  assert.equal(JSON.stringify({ profile, goal }), before);
});

console.log(`${passed} passed, 0 failed`);
