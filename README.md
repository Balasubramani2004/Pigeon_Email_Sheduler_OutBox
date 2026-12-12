# Pigeon · Campaign scheduler

**Review campaign** estimates the first and last send times and the number of hourly windows using the sender's current allowance. The preview reserves no slots. Another campaign, a pause or worker downtime can shift the actual schedule.

For a reproducible demo, use three distinct addresses, a fresh sender and a limit of two. Start at least a minute before the next UTC hour boundary. Compare the preview with Scheduled emails, restart the API and worker before the first send, then show both Ethereal previews, the remaining scheduled row and the live Slack alert. The automated integration test uses two worker processes after restart, a local webhook receiver and captured mail. It verifies the alert count independently of Slack account access.

Use **New campaign** to import a CSV with email and optional name columns. Review the personalized preview before scheduling. The template token `{{name}}` uses “there” when a name is blank. The first unique address wins. Review invalid and duplicate counts before submitting.

- **Overview** streams campaign counts every two seconds when they change. Open History on a message for recorded delivery events. Events begin with this schema upgrade.
- **Campaigns** lets you pause, resume or cancel remaining sends. In-flight SMTP requests may finish. Changing the generation invalidates older BullMQ jobs, which can remain visible until their due time. Retry is available for explicit rejections and failures before SMTP handoff. Ambiguous outcomes need manual review.
- **Analytics** shows seven UTC dates and a lifetime completion ratio. **Queue monitor** shows your own pending and failed records. Bull Board exposes shared queue activity to signed-in users.
- **Integrations** includes Slack preferences, configured Ethereal accounts, service health and Swagger UI at `/api/docs/`.
- Restart both API and worker together after upgrading. Local Compose maps Redis to host port 6380. Match REDIS_PORT to your existing Redis instance.
- To run the app containers alongside the data services, configure the local environment and run `docker compose -f compose.yaml -f compose.app.yaml up -d --build`. Use port 3001 behind your HTTPS proxy. Stop any separate host API and worker first. The container setup uses the bundled database and Redis service names.


Schedule outreach batches against test mailboxes, watch the queue, and inspect delivery history. The React dashboard and Express API share one origin. A separate BullMQ worker handles delivery through Ethereal SMTP.

## Run locally

Use Node.js 22 LTS, npm, and Docker Compose. Run all commands from the repository root.

1. Run `npm ci` and `docker compose up -d`. The compose file starts PostgreSQL 16, Redis 7 with append-only persistence, and Elasticsearch 8.17.4. Allow Elasticsearch time to start. Check service logs with `docker compose logs search`.
2. Copy `.env.example` to `.env` (`Copy-Item .env.example .env` in PowerShell). The example database credentials are for local development. Keep the file private.
3. Generate the encryption key using `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and set `TOKEN_KEY` to the output. All API and worker processes need the same key.
4. Configure the provider accounts below.
5. Start `npm run api`, `npm run worker`, and `npm run web` in separate terminals. Both backend processes apply the schema under a PostgreSQL advisory lock at startup.
6. Open [the dashboard](http://localhost:5173). Sign in with Google, connect Slack, then compose an email. Upload a CSV or text file and select a sender, local start time, delay, and hourly cap. Any signed-in user can open [the read-only BullMQ dashboard](http://localhost:5173/queues/).

For a single-origin production build, run `npm run build`, set `APP_URL` to the public HTTPS origin, and serve the API behind an HTTPS reverse proxy. Express serves `dist/` on `PORT` (default 3001). Run the worker separately. Use private service endpoints and configure service authentication and TLS for the deployment. The bundled Compose configuration targets loopback development.

## Provider setup

- **Google.** Create a Web application client in Google Cloud, configure the consent screen and any test users, and register `http://localhost:5173/auth/google/callback` as an authorized redirect URI. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The API exchanges the authorization code, checks the verified user profile, and creates a seven-day HTTP-only session backed by PostgreSQL.
- **Slack.** Create a Slack app, enable Incoming Webhooks, and add the `incoming-webhook` bot scope. Register `APP_URL/auth/slack/callback` in OAuth & Permissions, replacing APP_URL with the actual origin. Slack requires an HTTPS redirect URL. For the local demo expose the frontend through an HTTPS development proxy and set `APP_URL` to that origin. Register the Google callback on the same origin, and use that origin for the entire demo. Configure `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. **Connect Slack** opens real Slack authorization and channel selection. Only the encrypted channel webhook is stored. Disconnect removes it. Reconnect authorizes a new channel without restarting the app.
- **Ethereal.** Create accounts at [Ethereal Email](https://ethereal.email/create). Put their SMTP usernames and passwords in the `SENDERS` JSON array, for example `[{"name":"Primary","user":"first@ethereal.email","pass":"replace"},{"name":"Secondary","user":"second@ethereal.email","pass":"replace"}]`. Use the exact usernames Ethereal issues. The worker connects to `smtp.ethereal.email:587` with STARTTLS. Ethereal captures messages in its test inbox. A linked subject in the Sent tab opens the returned message preview.

## Scheduling and recovery

1. The browser deduplicates addresses and sends a UUID in the `Idempotency-Key` header. PostgreSQL atomically inserts the batch and one row per unique recipient. A duplicate key and identical payload return the original batch ID. Changing the payload with the same key returns HTTP 409.
2. A worker loop claims up to 200 unqueued rows using `FOR UPDATE SKIP LOCKED` and adds delayed jobs with stable BullMQ IDs. It marks those rows queued after Redis accepts the jobs. A crash between these steps can replay the add with the same ID. Redis, PostgreSQL, and Elasticsearch have dedicated volumes. On worker startup, scheduled rows are reconciled with Redis. Keep the volumes when restarting Compose.
3. On claim, a transaction locks the email and both its sender and batch counters. It uses the database clock to check the next permitted start and the UTC hour window. Defaults are **five concurrent jobs per worker**, **two seconds between admissions per sender**, and **200 admissions per sender per UTC hour**. Set `WORKER_CONCURRENCY`, `MIN_DELAY_MS`, and `MAX_EMAILS_PER_HOUR` to change them. The compose form may impose a longer delay or smaller cap for its batch. Separate senders can operate in parallel.
4. An ineligible job moves back into BullMQ's delayed set and its displayed due time advances. At the hourly cap it waits for the next UTC hour. For 1,000+ recipients, initial due times are staggered in input order. When multiple batches compete for a sender, admission follows worker and database lock availability. Strict FIFO across batches is not guaranteed.
5. When the last allowed slot is reserved, the same transaction creates a Slack notification intent for the connected owner. An independent loop checks intents every half second, posts to Slack, and retries network failures with a bounded delay. A crash after Slack accepts a post but before acknowledgement can repeat a notification.
6. SMTP has no atomic commit with PostgreSQL. The worker records a durable `sending` claim before handing mail to the provider and will attempt SMTP at most once for that row. A crash in that interval can leave delivery unconfirmed. On stalled-job recovery the email appears as failed with an explanation. An SMTP failure consumes its reserved slot. This favors duplicate prevention at the cost of possible missed deliveries.
7. Each status change advances a revision. A separate loop indexes changed documents in Elasticsearch and acknowledges successful bulk writes in PostgreSQL. Search filters by account and status, and the API verifies ownership again when retrieving result rows. Search is eventually consistent. The queue and plain dashboard lists work during a search outage. The polling loops process persisted work and BullMQ handles delivery timing.

## Dashboard and API

| Feature | Entry point |
| --- | --- |
| Google profile, sender choices and effective limits | `GET /api/me` |
| Compose a batch of 1–10,000 recipients | `POST /api/emails` with a signed-in session and UUID idempotency header |
| Scheduled and sending rows, searchable and paginated | `GET /api/emails?tab=scheduled&q=welcome&page=1` |
| Sent and failed rows, completion times and Ethereal previews | `GET /api/emails?tab=sent` |
| Connect, disconnect or reconnect Slack | `GET /auth/slack`, `DELETE /api/slack` |
| Read-only Bull Board for signed-in users | `GET /queues/` |
| Invalidate the current session | `POST /api/logout` |

The scheduling JSON takes `sender`, `subject`, `body`, `recipients` (an array), `start` (UTC ISO timestamp), `delayMs`, and `hourly`. The response contains the batch ID, distinct recipient count, and replay flag. A past start becomes eligible immediately, subject to the limits. The dashboard refreshes every five seconds and includes loading, empty, and error states. The brief contained a Figma heading without a design URL, so the layout follows the written specification.

## Verification and demo

Run `npm test` for admission boundary, lead parsing, and webhook-encryption checks. Run `npm run build` for strict TypeScript checks and the production frontend bundle. The GitHub Actions workflow also boots the three services and exercises concurrent duplicate requests, a 1,001-recipient batch, API/worker restart, duplicate prevention, Elasticsearch and hourly deferral. It uses a test-only mail capture. To repeat that check locally, use **isolated, fresh** PostgreSQL, Redis and Elasticsearch instances, set `TEST_DATABASE_URL`, and run `node tests/integration.mjs`.
