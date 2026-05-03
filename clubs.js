// Curated list of Singapore running and walking clubs (Plan 027).
//
// Schedules are typically stable across months. Verify URLs and meeting times
// before an external pilot — club social media pages are the most current source.
//
// Sources / last verified: May 2026
//   - Club websites and Facebook pages
//   - runsociety.com/sg-running-clubs/
//   - Walk Singapore community listings

export const CLUBS = [
  // --- Running clubs ---
  {
    name: "Straits Runners",
    type: ["running"],
    schedule: "Saturdays, 6:30am",
    areas: ["East Coast Park", "City"],
    level: "All levels",
    url: "https://www.straitsrunners.com",
  },
  {
    name: "Run Society Singapore",
    type: ["running"],
    schedule: "Weekends — check website for dates",
    areas: ["various"],
    level: "All levels",
    url: "https://www.runsociety.com/sg-running-clubs/",
  },
  {
    name: "Night Owls Running Team",
    type: ["running"],
    schedule: "Weeknight evenings",
    areas: ["CBD", "Marina Bay", "Orchard"],
    level: "All levels",
    url: "https://www.nightowlsrunningteam.com",
  },
  {
    name: "Singapore Hash House Harriers",
    type: ["running", "walking"],
    schedule: "Weekly — check calendar for next run",
    areas: ["varies weekly"],
    level: "Social, all fitness levels welcome",
    url: "https://singaporehash.com",
  },
  {
    name: "Runners for Life",
    type: ["running"],
    schedule: "Saturdays, 7am",
    areas: ["MacRitchie", "Bishan Park"],
    level: "Beginners and intermediate",
    url: "https://www.facebook.com/runnersforlifesg",
  },

  // --- Walking clubs ---
  {
    name: "Walk Singapore",
    type: ["walking"],
    schedule: "Monthly organised walks — check website",
    areas: ["various"],
    level: "All levels",
    url: "https://www.walksingapore.com",
  },
  {
    name: "Nature Society (Singapore) — group walks",
    type: ["walking", "hiking"],
    schedule: "Monthly — see activities calendar",
    areas: ["nature reserves", "Southern Ridges", "Bukit Timah"],
    level: "All levels",
    url: "https://www.nss.org.sg/activities.aspx",
  },
  {
    name: "Active Ageing Centre walks (ActiveSG)",
    type: ["walking"],
    schedule: "Weekday mornings — varies by community club",
    areas: ["neighbourhood community clubs"],
    level: "Seniors and general public",
    url: "https://www.myactivesg.com/Programmes/Category/Walking",
  },
];

// Return clubs matching a given activity type keyword.
// type: "running" | "walking" | "hiking"
export function getClubsByType(type) {
  return CLUBS.filter((c) => c.type.includes(type));
}

// Return clubs whose areas overlap with a given neighbourhood string.
// Falls back to all clubs of that type if no area match.
export function getClubsNear(type, neighbourhood) {
  const all = getClubsByType(type);
  if (!neighbourhood) return all;
  const loc = neighbourhood.toLowerCase();
  const nearby = all.filter((c) =>
    c.areas.some((a) => a.toLowerCase().includes(loc) || loc.includes(a.toLowerCase())),
  );
  return nearby.length > 0 ? nearby : all;
}
