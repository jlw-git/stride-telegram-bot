---
plan: 022
title: Auto-report user preferences (/autoreport command)
status: implementing
---

## Problem

Plan 021 added a quarterly auto-report with no user control. Users may want different cadences (monthly for more frequent visibility) or want to align the report with a specific GP appointment date rather than a fixed quarterly schedule. Some users may want to opt out entirely.

## Solution

`/autoreport` command with an inline keyboard. Four modes:

| Mode | Behaviour |
|---|---|
| Off | No auto-send. User can still run `/report` manually. |
| Monthly | 1st of every month. |
| Quarterly | 1st of Jan, Apr, Jul, Oct (default). |
| Before appointment | User sets a date; report fires 2 days before. |

Preference stored in `state.json` under `report_schedule: { mode, appointment_iso }`.
`last_auto_report_at` replaces `last_quarterly_report_at` and works for all modes.

## Changes

### chatStore.js
- Add `report_schedule: null` to EMPTY_STATE (null → default quarterly)
- Rename `last_quarterly_report_at` → `last_auto_report_at` (backward-compat: scheduler reads either)
- Add `setReportSchedule(chatId, schedule)` export
- Add `markAutoReportSent(chatId)` export (replaces `markQuarterlyReportSent`)

### scheduler.js
- Rename `maybeFireQuarterlyReport` → `maybeFireAutoReport`
- Read `state.report_schedule?.mode` (default "quarterly")
- Monthly: fire on date===1, last sent in a different month
- Quarterly: existing logic  
- Appointment: fire when today matches appointment_iso minus 2 days
- Off: return immediately

### app.js
- Add `parseAppointmentDate(text)` — tries direct parse + year-append variants
- Add `formatScheduleLabel(schedule)` — human-readable current setting
- Add `AUTOREPORT_MENU()` inline keyboard
- Add `/autoreport` command
- Add `set_appointment_date` case in pending_action switch
- Add `arpt_off / arpt_monthly / arpt_quarterly / arpt_appointment` callback handlers
- Import `setReportSchedule` from chatStore
