# Plan 062 — Preserve unknown outcomes in reports

Only explicit true/false responses count in completion rates. Missing/null
outcomes remain unknown in weekly labels and fallback narrative. Mixed weeks
must not hide unanswered goals. Preserve raw ledger data and do not implement
goal identity or supersession in this correction.

## Implemented

- Report, narrative, and prompt-summary completion rates only count explicit
  boolean outcomes. Raw ledger entries remain unchanged.
- The PDF displays `Unknown` when no outcomes have been reported and states the
  response denominator below its summary. Weekly bars retain gray unknown
  segments and label the count of each present outcome, including mixed weeks.
- Narrative statistics include an unknown count. The deterministic fallback
  never converts an absent rate to zero and identifies unanswered goals in
  mixed records. The optional narrative model receives the same uncertainty
  count and an explicit instruction to preserve its meaning.
- Weekly labels have dedicated space within the page margin.

## Verification

- `node scripts/verify-unknown-report-outcomes.mjs`: 31 assertions covering
  absent, null, malformed, positive, negative, and mixed outcomes across the
  actual generated PDF text, narrative, and in-memory prompt summary.
- `node scripts/verify-report-narrative.mjs`: existing 20 assertions pass.
- Two synthetic PDFs (mixed outcomes and all unknown) were rendered with
  Poppler and visually inspected: one page each, no clipping or overlap, and
  accurate unknown labels and weekly segments. The fixtures can be regenerated
  with `--write-pdfs <temporary-output-directory>` on the new verification
  script. No network calls or production data are used.
