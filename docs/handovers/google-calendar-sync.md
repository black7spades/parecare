# Handover: Google Calendar, synced both ways

Written 1 December 2026 at the end of the session that shipped Get ready
(0.60.0) and What changed (0.61.0). This is the third of the three ideas the
owner picked. Build it in a fresh session at **high effort**; the owner
expects that.

Read `CLAUDE.md` first, all of it. "Who we build for, and the bar" settles
every judgement call below.

## What the owner agreed

These are decided. Do not reopen them.

1. **Both ways, always.** An appointment added, moved or cancelled in
   PareCare shows up in Google within a few minutes, and the same the other
   way. It runs by itself once connected. Changes from Pare, from outside
   assistants and from anyone in the care circle all sync, not only edits
   on the Appointments page.
2. **PareCare calendars only.** PareCare makes one calendar per person in
   your care inside your Google account ("PareCare: Mum", "PareCare:
   Biscuit"), each with its own colour. PareCare never reads your main
   calendar. Because each calendar belongs to one person, PareCare never
   has to guess who an appointment is for.
3. **Every plan.** In the paid version, calendar sync is not gated by tier.
4. **Narrowest Google permission.** Use the `calendar.app.created` scope:
   it can create secondary calendars and manage events in only those. Check
   Google's current docs for the exact scope string before you rely on it.
   If it cannot do what you need, stop and ask the owner. Do not quietly
   widen to `calendar` or `calendar.events`.

## What the person sees

- In Account settings, one **Connect Google Calendar** button. On return,
  one plain line: "Connected. Mum and Biscuit now have their own calendars
  in Google." No other settings.
- Each circle member connects their own Google account and gets calendars
  only for the people they can see. A person added to the circle later
  gets a calendar on the next sync. Someone removed from a circle: their
  calendar for that person stops updating. Delete the calendar on their
  side if the scope allows; otherwise leave it and stop syncing.
- **A delete in Google never deletes in PareCare.** The appointment goes to
  `cancelled`, the outcome and notes stay, and the person sees an undo.
  Use the existing undo machinery (`routes/actions.ts`, `undoActionBatch`)
  where it fits.
- **Viewers.** A viewer's edit in Google is put back on the next sync, and
  they get one plain line saying why: they can look but not change.
- **Broken connection.** A revoked or expired token shows on the dashboard
  as "Google Calendar stopped syncing. Reconnect", with a Reconnect button.
  Never fail silently. Add it as an attention item in
  `services/aiDashboardContext.ts` (`gatherAttentionItems`) so it appears
  where the other "needs you" items do.
- **Disconnect** sits in Account settings next to Connect, with undo
  rather than a confirmation dialog where possible. Disconnecting stops
  sync; it does not delete anything in PareCare.
- The read-only calendar feed (ICS) stays as it is for Apple and Outlook.

## What already exists to reuse

- **Google OAuth credentials.** `config/settings.ts` → `getOAuthConfig()`
  holds `googleClientId` and `googleClientSecret`, already used for sign-in
  (`routes/oauth.ts`) and Drive backups (`services/backupDrive.ts`).
  `backupDrive.ts` is the model to copy: consent URL with
  `access_type=offline&prompt=consent`, a callback route, refresh token
  exchange. The big difference: Drive backup is one connection for the
  whole install, stored in settings. Calendar is **one connection per
  account**, so it needs its own table.
- **Secrets at rest.** `services/secretsCrypto.ts` encrypts stored secrets.
  Store refresh tokens through it, never in plain text.
- **Appointment model.** `appointments` table; every write goes through
  `services/booking.ts` (`bookAppointment`, `updateAppointment`) in the
  happy path, but see the trap below. Statuses: `scheduled`, `completed`,
  `cancelled`, `missed`, `to_book`. Only `scheduled` and `completed` with a
  `starts_at` belong in Google. `to_book` has no date.
- **Address finder.** Google's `location` is one string. Inbound, run it
  through the same place parsing booking uses (`appointmentPlaceColumns` in
  `services/booking.ts`, and `services/addresses.ts`) so it lands in the
  separate address columns. Never store the whole string in one column as
  well as the parts. Outbound, joining the parts into Google's one
  location string is fine: that is display in someone else's app.
- **Repeating appointments.** `appointment_series` holds an `rrule`. Push
  each occurrence as its own Google event; do not map the series to a
  Google recurring event. Two recurrence models drifting apart is a bug
  factory.
- **Time zones.** `lib/timezone.ts`, and `ownerZone()` in
  `services/tasks.ts`. All-day appointments (`all_day`) map to Google
  all-day events.
- **Background work.** `services/scheduler.ts` (`startReminderScheduler`)
  is a self-rescheduling timeout loop. Add the sync job beside it the same
  way, not with a new dependency.
- **Audit trail.** Inbound changes write to `audit_log` with a `source`
  that says they came from Google, the way `source: 'assistant'` marks
  connector changes.

## The trap: `updated_at` is not reliable on appointments

The plan was to push any appointment whose `updated_at` is newer than its
last push. **That will miss changes.** About 13 code paths update
`appointments` without setting `updated_at` (grep
`appointments.*update(` in `services/` and `routes/`; only one sets it),
and there is no database trigger to cover them. Appointment writes live in
over twenty files, including `death.ts`, `providerMerge.ts`,
`questions.ts`, `journeyItems.ts` and `aiActions.ts`.

Fix this in the database, not in twenty files. Add a migration with a
`BEFORE UPDATE` trigger on `appointments` that sets `updated_at = now()`,
or better, bumps a `sync_version bigint` from a sequence, so two changes in
the same millisecond still order. Migration 120 (`120_journeys_that_act.ts`)
already uses a trigger, so the pattern is accepted here. Also cover
deletes: a hard delete leaves nothing to push. Either keep a small
`calendar_deletions` row from an `AFTER DELETE` trigger, or confirm that
appointment deletes are rare and catch them in a full re-check (see sync
loop).

## Suggested data model

One data point per column, per the house rules.

- `google_calendar_connections`: `id`, `account_id` (unique),
  `google_email`, `refresh_token_encrypted`, `status`
  (`active` | `needs_reconnect`), `last_error`, `last_synced_at`,
  `created_at`, `updated_at`.
- `google_calendars`: `id`, `connection_id`, `care_profile_id`,
  `google_calendar_id`, `sync_token` (Google's incremental token),
  `color_id`, `created_at`. Unique on `(connection_id, care_profile_id)`.
- `google_calendar_events`: `id`, `google_calendar_id` (fk to the row
  above), `appointment_id`, `google_event_id`, `google_etag`,
  `pushed_version` (the `sync_version` last sent), `pulled_etag`,
  `created_at`, `updated_at`. Unique on `(google_calendar_id,
  appointment_id)` and on `(google_calendar_id, google_event_id)`.

Several circle members means several Google copies of one appointment.
That is correct: each person's Google account has its own copy, linked by
its own row.

## Sync loop

Every few minutes, per active connection:

1. **Calendars.** Make sure each person the account can see has a
   calendar. Use `listReachableProfiles` in `services/aiActions.ts`; it
   already returns access level per person.
2. **Push.** For each appointment whose `sync_version` is newer than its
   row's `pushed_version`: insert, patch, or (for cancelled and deleted)
   delete the Google event. Store the new etag.
3. **Pull.** `events.list` with the stored `syncToken`. A `410 Gone` means
   the token expired: do one full list and rebuild the token. For each
   changed event:
   - Echo of our own push (etag matches what we stored): skip. This is
     the loop breaker; get it right first.
   - New event with no link: create an appointment on that calendar's
     person through `bookAppointment`, so contacts, questions and
     preparation tasks all behave as they do for a normal booking.
   - Changed event: apply through `updateAppointment`.
   - Cancelled event: set status `cancelled`, never delete.
   - Viewer's change: push PareCare's version back over it and notify.
4. **Clashes.** If both sides changed since the last sync, the newer
   change wins, the older one is kept in the audit trail, and undo can
   bring it back.
5. **Errors.** `invalid_grant` → set `needs_reconnect`, show the dashboard
   line. Rate limits → back off and try next round. Never drop a change
   on the floor: an unpushed change stays unpushed until it goes through.

Look at Google push notifications (`events.watch`) only after polling
works. They need a public HTTPS address, which self-hosted installs often
lack, so polling has to stand on its own anyway.

## Things that must also change in the same change

From `CLAUDE.md`, mandatory:

- **AI actions.** If any appointment column or status changes, update
  `services/aiActions.ts`, both system prompts in `services/ai.ts`, and
  `web/src/lib/assistantCommands.ts` if needed. If the data model does not
  change (only new tables), say so in the PR.
- **Release notes.** `CHANGELOG.md`, `web/src/lib/releaseNotes.ts`,
  `web/package.json` version, minor bump. Run `git fetch origin main` and
  read the top of `CHANGELOG.md` first; 0.61.0 may already be taken by the
  time you start.
- **Style guide.** Walk `web/STYLE_GUIDE.md`'s checklist. Account settings
  copy must not mention scopes, tokens, sync tokens or OAuth.
- **Verify.** Use the `/verify` skill before each commit. Google cannot be
  reached from the sandbox, so put the Google client behind a small
  interface (`services/googleCalendarClient.ts`) and drive the sync loop
  against an in-memory fake in a script. Cover: push new, push move, push
  cancel, pull new, pull move, pull delete becomes cancelled, echo
  skipped, viewer edit reverted, clash resolved newest-wins, expired sync
  token, revoked token shows the dashboard line.

## Copy to start from

- Button: "Connect Google Calendar"
- After connecting: "Connected. Mum and Biscuit now have their own
  calendars in Google. Changes on either side show up on the other within
  a few minutes."
- Broken: "Google Calendar stopped syncing. Reconnect to pick up where it
  left off. Nothing in PareCare was lost."
- Viewer edit put back: "That change to Mum's appointment was put back.
  Mum's calendar is look only for you."
- Delete in Google: "Dentist was deleted in Google, so it is cancelled
  here. Its notes are kept." with an Undo button.

Check every line against the UI copy rules before shipping: no "you can",
no em dashes, no parentheses in headings.

## Out of scope for this piece

- Reading the person's main Google calendar (decided against, see 2).
- Outlook or Apple two-way sync. The ICS feed covers them read-only.
- Google recurring events (see Repeating appointments).
