# MEC ONE handover

Admissions CRM for a school: enquiries, family records, pipeline, follow-ups, visits, application form, email and dashboards. Next.js 15, PostgreSQL 16, Drizzle. Node 22.

## Run it on your computer

1. Install Node 22 and PostgreSQL 16, and create an empty database called `mec_one`.
2. `npm ci`
3. Copy `.env.example` to `.env` and set:
   - `DATABASE_URL` for your database
   - `FILE_ENCRYPTION_KEY` and `ALTCHA_HMAC_KEY`, each a new value from `openssl rand -hex 32`
   - `UPLOADS_DIR=./uploads`
4. `npm run db:setup`
5. `npm run dev`, then open <http://localhost:3000>

Local setup creates made-up staff accounts. Their emails and shared password are in `src/db/seed.ts`. Super Admin and Head of Admissions must set up two-factor sign-in the first time. `npm run db:seed-demo` adds made-up families.

## Tests

The tests need a second database that has been set up once. With `postgres` / `postgres` on localhost, create `mec_one_test`, then:

```bash
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/mec_one_test npm run db:setup
npm test
```

For other credentials, set `TEST_DATABASE_URL` for `npm test`. All 192 tests passed this way on 29 December 2026. They take about 6 minutes. Start from an empty test database each time: a few older tests can fail on a second run.

## Put it on a server

Follow `deploy/STAGING_SETUP.md` with your own server, domain and secrets. It uses Docker, with Caddy for HTTPS. If your server already runs Nginx, use `deploy/docker-compose.staging-nginx.yml`.

Three jobs must run on a timer:

- `npm run jobs:offers` every 15 minutes (reminders, sending, the Monday digest). Example units: `deploy/mec-one-offers.*`.
- `npm run jobs:inbound` every 5 minutes (incoming email), in the `tools-inbound` container. There is no example unit for it.
- `npm run jobs:social` every 5 minutes (comments and messages from the school's social media pages). Example units: `deploy/mec-one-social.*`.

To release: back up the database and uploads, build, run `npm run db:migrate` (and `npm run db:triggers` if it changed), restart, then check `/api/health`.

## Changing the database

Write each migration by hand as `drizzle/NNNN_name.sql` and add it to `drizzle/meta/_journal.json`.

- Its `when` must be larger than every earlier one, or it is **skipped without an error**.
- Do not rely on `npm run db:generate`. The snapshots stop at migration 0006.
- Do not use `drizzle-kit push` to set up a database. Later migrations then fail.

## Make it your own

- School name, logo, phone numbers and wording: `public/brand/`, `src/config/enquire-content.ts`, and search for "Moi Educational".
- Grades, intakes, holidays and templates: `src/db/seed.ts`.
- `docs/` holds the original specification and screens from 26 December 2026. The app has grown since. The in-app guide (`src/content/guide.ts`) describes what it does now.

## Social media feed

- Pages are connected in Settings, Social media (Super Admin). Tokens are encrypted with `FILE_ENCRYPTION_KEY`.
- `src/lib/social-evaluation.ts` holds the words and points that decide what is a lead. Add new phrases there, with an example in `tests/social-evaluation.test.ts`.
- `src/server/services/social-feed-service.ts` sends each item to the pipeline, to a known family, to To review, or to Not leads.
- `src/server/adapters/social-providers.ts` reads each platform. It never posts. Meta retires old API versions, so raise the version number there about once a year.

## Not finished

- Real email from a production server is locked in code (`PRODUCTION_LIVE_LOCKED_IN_CODE` in `src/server/adapters/email-adapter.ts`). On staging it goes only to tester addresses.
- Old enquiries are not deleted automatically, although the public forms say they will be.
- Closing a data deletion request deletes nothing.
- WhatsApp, school system integration, calendar sync, parent self-booking and virus scanning of uploads are not built.
- Google and Microsoft mailboxes have not been tried against real accounts.
- The Facebook, Instagram, TikTok and YouTube connections have not been tried against real accounts either. Each run checks the 50 newest posts, so comments on older ones are missed (YouTube covers every video).

## Known faults

- The six follow-up sequence email templates cannot be approved, because `{{grade_name}}` and `{{intake_name}}` are not accepted (`src/server/services/template-service.ts`). The error shows only at the top of the page.
- Releasing a follow-up that was cancelled because an older email awaits a reply can wrongly say "The parent has just replied".
- A bulk email whose last messages were all refused shows as finished while retries are still due.
- Bulk email preview can say "Test outbox" when the mailbox was connected in Settings.
