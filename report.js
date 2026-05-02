// Behavioral Progress Report — one-page A4 PDF for Healthier SG GP check-ins.
// Uses pdf-lib (pure JS, Cloudflare Workers-compatible).
//
// Coordinate system: pdf-lib uses bottom-left origin (x=0, y=0 at bottom-left).
// We track a cursor `cy` starting near the top and decrementing as we draw.

import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

// Palette
const GREEN = rgb(0.357, 0.557, 0.420);   // #5B8E6B — Stride sage
const DARK  = rgb(0.102, 0.102, 0.102);   // #1A1A1A
const MID   = rgb(0.45, 0.45, 0.45);      // #737373 — secondary text
const LIGHT = rgb(0.94, 0.94, 0.94);      // #F0F0F0 — row fills
const WHITE = rgb(1, 1, 1);
const RED   = rgb(0.753, 0.224, 0.169);   // #C0392B

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;
const USABLE_W = PAGE_W - MARGIN * 2;

// Format a Date as "2 May 2026"
function fmtDate(d) {
  return new Date(d).toLocaleDateString("en-SG", {
    day: "numeric", month: "short", year: "numeric",
  });
}

// Truncate a string to fit within maxWidth using the given font + size.
function fitText(str, font, size, maxWidth) {
  if (font.widthOfTextAtSize(str, size) <= maxWidth) return str;
  let s = str;
  while (s.length > 1 && font.widthOfTextAtSize(s + "...", size) > maxWidth) {
    s = s.slice(0, -1);
  }
  return s + "...";
}

export async function buildReport(profile, entries) {
  const pdfDoc = await PDFDocument.create();
  const reg  = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const page = pdfDoc.addPage([PAGE_W, PAGE_H]);

  // Convenience wrappers
  const txt = (str, x, y, { size = 10, font = reg, color = DARK } = {}) =>
    page.drawText(String(str), { x, y, size, font, color });

  const box = (x, y, w, h, color, opts = {}) =>
    page.drawRectangle({ x, y, width: w, height: h, color, ...opts });

  const rule = (y, color = LIGHT) =>
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.5, color });

  // Colored dot (filled circle) used as status indicator in the activity log.
  const dot = (x, y, color) =>
    page.drawEllipse({ x, y: y + 3, xScale: 4, yScale: 4, color });

  // ── Header bar ────────────────────────────────────────────────────────────
  box(0, PAGE_H - 52, PAGE_W, 52, GREEN);
  txt("STRIDE", MARGIN, PAGE_H - 33, { size: 20, font: bold, color: WHITE });

  const tagLine = "Behavioral Activity Report";
  const tagW = reg.widthOfTextAtSize(tagLine, 10);
  txt(tagLine, PAGE_W - MARGIN - tagW, PAGE_H - 33, { size: 10, color: WHITE });

  // ── Report meta ───────────────────────────────────────────────────────────
  let cy = PAGE_H - 68;                       // cursor: just below header

  const now = new Date();
  const cutoff = new Date(now.getTime() - 28 * 24 * 60 * 60 * 1000);
  const periodStr = `${fmtDate(cutoff)} - ${fmtDate(now)}`;

  txt(`Prepared for: ${profile.name || "Patient"}`, MARGIN, cy, { size: 10, font: bold });
  const pwW = reg.widthOfTextAtSize(periodStr, 9);
  txt(periodStr, PAGE_W - MARGIN - pwW, cy, { size: 9, color: MID });

  cy -= 10;
  rule(cy, LIGHT);

  // ── Summary stats ─────────────────────────────────────────────────────────
  cy -= 22;
  txt("4-WEEK SUMMARY", MARGIN, cy, { size: 8, font: bold, color: MID });

  cy -= 20;
  const decided   = entries.filter((e) => e.completed !== null);
  const doneCount = entries.filter((e) => e.completed === true).length;
  const rate      = decided.length ? Math.round((doneCount / decided.length) * 100) : 0;

  // Streak: consecutive weeks (from most recent) with >= 1 completion
  let streak = 0;
  for (let w = 0; w < 8; w++) {
    const wEnd   = new Date(now.getTime() - w * 7 * 24 * 60 * 60 * 1000);
    const wStart = new Date(wEnd.getTime() - 7 * 24 * 60 * 60 * 1000);
    const had = entries.some((e) => {
      const d = new Date(e.date);
      return d >= wStart && d < wEnd && e.completed === true;
    });
    if (had) streak++;
    else break;
  }

  const stats = [
    { label: "GOALS SET",       value: String(entries.length) },
    { label: "COMPLETED",       value: String(doneCount) },
    { label: "COMPLETION RATE", value: `${rate}%` },
    { label: "CURRENT STREAK",  value: `${streak} wk${streak !== 1 ? "s" : ""}` },
  ];

  const statW = (USABLE_W - 12) / 4;   // 4 boxes, 4px gaps
  stats.forEach((s, i) => {
    const bx = MARGIN + i * (statW + 4);
    box(bx, cy - 42, statW, 52, LIGHT);
    txt(s.label, bx + 8, cy + 4, { size: 7, font: bold, color: MID });
    // Large value — shrink font for longer strings
    const valSize = s.value.length > 4 ? 20 : 26;
    txt(s.value, bx + 8, cy - 28, { size: valSize, font: bold, color: GREEN });
  });

  cy -= 58;
  rule(cy, LIGHT);

  // ── Activity log ──────────────────────────────────────────────────────────
  cy -= 16;
  txt("ACTIVITY LOG", MARGIN, cy, { size: 8, font: bold, color: MID });
  cy -= 4;

  // Column x positions
  const COL = {
    date:     MARGIN,
    activity: MARGIN + 85,
    duration: MARGIN + 340,
    status:   MARGIN + 415,
  };
  const ACTIVITY_MAX_W = COL.duration - COL.activity - 10;

  // Table header row
  cy -= 14;
  box(MARGIN, cy - 3, USABLE_W, 15, LIGHT);
  txt("Date",     COL.date + 4,     cy, { size: 8, font: bold, color: MID });
  txt("Activity", COL.activity,     cy, { size: 8, font: bold, color: MID });
  txt("Duration", COL.duration,     cy, { size: 8, font: bold, color: MID });
  txt("Done",     COL.status + 4,   cy, { size: 8, font: bold, color: MID });
  cy -= 14;

  // Data rows — cap at 12 so we don't overflow the page
  const rows = entries.slice(0, 12);   // already most-recent-first from getLedgerEntries

  if (rows.length === 0) {
    txt("No activity recorded in this period.", MARGIN + 4, cy, { size: 9, color: MID });
    cy -= 15;
  } else {
    rows.forEach((entry, i) => {
      // Alternating row background
      if (i % 2 === 0) box(MARGIN, cy - 4, USABLE_W, 14, rgb(0.97, 0.97, 0.97));

      txt(entry.date || "", COL.date + 4, cy, { size: 8 });

      let actLabel = entry.activity || "";
      if (entry.pivoted) actLabel += " (P)";   // (P) = negotiated pivot
      txt(fitText(actLabel, reg, 8, ACTIVITY_MAX_W), COL.activity, cy, { size: 8 });

      txt(entry.duration || "", COL.duration, cy, { size: 8, color: MID });

      // Colored dot indicator
      if (entry.completed === true) {
        dot(COL.status + 6, cy, GREEN);
      } else if (entry.completed === false) {
        dot(COL.status + 6, cy, RED);
      } else {
        dot(COL.status + 6, cy, LIGHT);     // pending/unknown
      }

      cy -= 14;
    });
  }

  // Legend for dot colors
  cy -= 4;
  dot(MARGIN + 4, cy, GREEN);
  txt("Completed", MARGIN + 14, cy, { size: 7, color: MID });
  dot(MARGIN + 74, cy, RED);
  txt("Not completed", MARGIN + 84, cy, { size: 7, color: MID });
  dot(MARGIN + 164, cy, LIGHT);
  txt("Pending confirmation", MARGIN + 174, cy, { size: 7, color: MID });
  txt("(P) = adjusted goal", MARGIN + 290, cy, { size: 7, color: MID });

  cy -= 14;
  rule(cy, LIGHT);

  // ── Weekly progress ───────────────────────────────────────────────────────
  cy -= 16;
  txt("WEEKLY PROGRESS (last 4 weeks)", MARGIN, cy, { size: 8, font: bold, color: MID });
  cy -= 6;

  const BAR_MAX_W = USABLE_W - 100;

  for (let w = 0; w < 4; w++) {
    cy -= 14;
    const wEnd   = new Date(now.getTime() -  w      * 7 * 24 * 60 * 60 * 1000);
    const wStart = new Date(now.getTime() - (w + 1) * 7 * 24 * 60 * 60 * 1000);
    const week   = `Week ${4 - w}`;

    const weekEntries   = entries.filter((e) => { const d = new Date(e.date); return d >= wStart && d < wEnd; });
    const hadGoal       = weekEntries.length > 0;
    const hadCompletion = weekEntries.some((e) => e.completed === true);

    txt(week, MARGIN, cy, { size: 8, color: MID });

    if (hadGoal) {
      // Background track
      box(MARGIN + 55, cy - 2, BAR_MAX_W, 9, LIGHT);
      // Fill: green if completed, red-tinted if not
      const fillColor = hadCompletion ? GREEN : RED;
      const fillW = hadCompletion ? BAR_MAX_W : BAR_MAX_W * 0.25;
      box(MARGIN + 55, cy - 2, fillW, 9, fillColor);
      const label = hadCompletion ? "Goal completed" : "Goal not completed";
      const labelColor = hadCompletion ? GREEN : RED;
      txt(label, MARGIN + 55 + BAR_MAX_W + 8, cy, { size: 8, font: bold, color: labelColor });
    } else {
      box(MARGIN + 55, cy - 2, BAR_MAX_W, 9, rgb(0.96, 0.96, 0.96));
      txt("No goal set", MARGIN + 55 + BAR_MAX_W + 8, cy, { size: 8, color: MID });
    }
  }

  cy -= 16;
  rule(cy, LIGHT);

  // ── Interests note ────────────────────────────────────────────────────────
  if (profile.interests?.length) {
    cy -= 12;
    const interestsStr = `Activity interests: ${profile.interests.join(", ")}`;
    txt(fitText(interestsStr, reg, 8, USABLE_W), MARGIN, cy, { size: 8, color: MID });
    cy -= 12;
    rule(cy, LIGHT);
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  const footerY = 32;
  rule(footerY + 10, LIGHT);
  txt("Generated by Stride   |   For your Healthier SG check-in", MARGIN, footerY, { size: 7.5, color: MID });
  const genStr = `Generated ${fmtDate(now)}`;
  const genW = reg.widthOfTextAtSize(genStr, 7.5);
  txt(genStr, PAGE_W - MARGIN - genW, footerY, { size: 7.5, color: MID });

  return pdfDoc.save();   // Uint8Array
}
