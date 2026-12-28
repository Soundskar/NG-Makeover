# NG Studio

The private management app for Namita Garg Makeover: academy students, fees,
installments, attendance and progress, plus the salon's daily service log.
Internal only. Nobody can sign up; every login is created by the owner.

The plan this is built from is in [PLAN.md](PLAN.md).

## How it fits together

- **App:** React + TypeScript (Vite), installable on phones as a home-screen
  app. Lives in this folder and deploys as its own Vercel project, separate
  from the public website in the repo root.
- **Data:** Supabase (Postgres). The database enforces who can see what:
  `supabase/migrations/*_security.sql`. Salon logging, admissions, receipt
  numbers and day closing are database functions, so the rules hold no matter
  what the app sends.
- **Logins:** username + 6-digit PIN. Under the hood each username is an
  email on the reserved `ngstudio.invalid` domain. The owner creates logins,
  resets PINs and switches people off from **More → Team & logins**, through
  the `manage-staff` Edge Function.

## Notebook check

At the end of the day staff photograph the notebook page (My day or Salon →
Notebook check). `read-notebook` keeps the photo in the private `notebook` bucket,
asks Gemini to read it, and `compare.ts` (plain rules, no AI) finds where it differs
from the day's bills. Nothing ever changes a bill. Staff can check today and
yesterday and see only their own work; only an owner can leave a photo out, and it
is kept. If Gemini is busy or the free limit is used up, the photo waits and can be
read again. Client names go to Gemini on the free plan (the owner's decision), so
don't write phone numbers in the notebook. The photos are not in the Excel backup.

Deploy with `npx supabase functions deploy read-notebook`; it uses `GEMINI_API_KEY`.

## The old open entry

Until 29 Dec 2026 the app opened without a login, as a shared "Guest" owner. That
is closed: `open-login` only switches Guest off, and the app shows the login screen.

## Run it locally

Needs Node.js 20 or later.

```bash
npm install
```

Copy `.env.example` to `.env.local` and fill in the project's URL and
publishable key (Supabase → Project Settings → API). Then:

```bash
npm run dev
```

There is only one Supabase project, so the dev server works on the **live
data** with the real login screen. Anything saved there is real: money,
receipts and all. The old test logins (devowner, devtrainer, devstaff) were
deleted on 9 Oct 2026, along with the test data, before Mom started.

## Tests

```bash
npm test
```

This runs the money/date/schedule logic tests and the database tests.
The database tests apply every migration to an in-memory Postgres (PGlite) and
check every access rule (owner, trainer, salon staff, switched-off logins,
anonymous visitors). No Supabase project or network needed.

## Database changes

Add a new file in `supabase/migrations/` (never edit one that has already
been pushed), run `npm test`, then push it:

```bash
npx supabase db push
```

Deploy the staff function after changing it:

```bash
npx supabase functions deploy manage-staff
```

## Voice assistant (practice)

**More → Voice assistant** lets the owner hear messages in Hindi and answer by
speaking. For now it uses made-up messages (`src/features/voice/practice.ts`)
and sends nothing. The phone talks to Gemini directly, using a ten-minute pass
from the `voice-token` Edge Function; the real key is a Supabase secret:

```bash
npx supabase secrets set GEMINI_API_KEY=<key from Google AI Studio>
npx supabase functions deploy voice-token
```

What it says and its rules are in `supabase/functions/voice-token/setup.ts`
(deploy again after a change). The app sends only after it hears a clear yes
itself (`src/features/voice/gate.ts`). Use a paid Gemini key before putting in
real client messages: Google may use free-tier data to improve its products.

`/voice` needs an owner login, like the rest of the app.

## Login list

Each employee's username and PIN is kept in `staff_logins`, so the owner can look
it up on **More → Team & logins**. Owners' own PINs are never kept. The private
"NG Studio logins" sheet reads the same list with `tab=logins` and a key of its
own, `LOGIN_SHEET_KEY`. Anyone who can open that sheet can log in as any employee.

## Google Sheet of records

The Google Sheet "NG Studio records" has tabs for Students, Daily log, Monthly
log, Clients and Employees. Cell A1 of each tab is
`=IMPORTDATA("https://<project>.supabase.co/functions/v1/sheet-feed?tab=<tab>&key=<key>")`,
so the sheet refreshes itself from the database (the tabs are `students`,
`daily`, `monthly`, `clients`, `employees`, and for the "NG Studio business" sheet `client_data`, `birthdays`, `prices`,
`card_types`, `members`, `offer_list`, `offers`, `work`, `turnover`; the data comes from the
`sheet_feed()`, `sheet_business()` and `sheet_work()` database functions, which only the server can run).

The key is a long random value kept as a Supabase secret, and in the sheet's
formulas. It is not in this repository. Anyone who can open the sheet can see
it, so share the sheet carefully. To lock old copies out, set a new key and
update the five formulas:

```bash
npx supabase secrets set SHEET_FEED_KEY=<new 64-character random value>
npx supabase functions deploy sheet-feed --no-verify-jwt
```

## First-time setup of a Supabase project

1. Create the project (region: South Asia, Mumbai).
2. Authentication → Sign In / Providers: turn **off** "Allow new users to sign up".
3. Link and push: `npx supabase link --project-ref <ref>`, then
   `npx supabase db push` and `npx supabase functions deploy manage-staff`.
4. Create the owner login once in the dashboard (Authentication → Add user,
   email `namita@ngstudio.invalid`, a password, "Auto confirm" on), then run in
   the SQL editor:
   ```sql
   insert into profiles (id, display_name, username, is_owner, is_trainer, language)
   select id, 'Namita', 'namita', true, true, 'hi' from auth.users where email = 'namita@ngstudio.invalid';
   ```
   Everyone else is added from inside the app.

## Deploying

Vercel project with **Root Directory = `studio`**, framework Vite, and the
two env vars from `.env.example`. `vercel.json` adds the security headers,
keeps search engines out, and runs `/api/keepalive` daily so the free
Supabase project never pauses.

## Backups

The free Supabase plan has no downloadable backups, so the app has its own:
**More → Backup** saves every table to one Excel file. The home screen
reminds the owner when the last backup is more than a week old.

## App icons

Edit `public/favicon.svg`, then rebuild the PNGs:

```bash
node scripts/make-icons.mjs
```

## Help requests, problems and the daily copy

- `help_requests` holds what the owner asks for (More → Ask for help, or by voice) and problems the app notices itself, with numbers removed. `help-feed` hands them to the owner's private dashboard, only with `DASHBOARD_KEY` in the `x-dashboard-key` header.
- `save-backup` keeps a zipped copy of every table except PINs in the private `backups` bucket, one a day for 30 days. The app asks for it the first time it is opened each day.
- Deploy: `npx supabase functions deploy save-backup` and `npx supabase functions deploy help-feed --no-verify-jwt`.
- Bills, fees, advances, udhaar payments and bookings carry an id from the phone, so a retry after a lost connection never saves twice (`saved_once`).
