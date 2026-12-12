import { Worker, DelayedError } from "bullmq";
import nodemailer from "nodemailer";
import { setTimeout as sleep } from "node:timers/promises";
import {
  cap,
  connection,
  db,
  ensureIndex,
  env,
  gap,
  index,
  migrate,
  positive,
  queue,
  search,
  senders,
  transaction,
} from "./core";
import { decrypt } from "./secrets";
import { availableAt, hourMs } from "./policy";

import { personalize } from "../shared/message";
await migrate();
const transports = new Map(
  senders.map((s) => [
    s.user,
    nodemailer.createTransport({
      host: "smtp.ethereal.email",
      port: 587,
      requireTLS: true,
      auth: { user: s.user, pass: s.pass },
      socketTimeout: 30000,
    }),
  ]),
);
// Replay durable intents on startup. Existing BullMQ job IDs coalesce repeated adds.
await db.query("UPDATE emails SET queued=false WHERE status='scheduled'");
async function dispatch() {
  return transaction(async (c) => {
    const { rows } = await c.query(
      "SELECT id,due,generation FROM emails WHERE NOT queued AND status='scheduled' ORDER BY due,id LIMIT 200 FOR UPDATE SKIP LOCKED",
    );
    if (!rows.length) return false;
    await queue.addBulk(
      rows.map((r) => ({
        name: "deliver",
        data: { id: r.id, generation: r.generation },
        opts: {
          jobId: "email-" + r.id + (r.generation ? "-" + r.generation : ""),
          delay: Math.max(0, +r.due - Date.now()),
          attempts: 8,
          backoff: { type: "exponential", delay: 1000 },
          removeOnComplete: 5000,
          removeOnFail: 5000,
        },
      })),
    );
    await c.query("UPDATE emails SET queued=true WHERE id=ANY($1::bigint[])", [
      rows.map((r) => r.id),
    ]);
    return true;
  });
}
async function claim(id: string, generation: number) {
  return transaction(async (c) => {
    const {
      rows: [r],
    } = await c.query(
      "SELECT e.*, b.sender,b.subject,b.body,b.hourly,b.gap_ms,b.user_id FROM emails e JOIN batches b ON b.id=e.batch_id WHERE e.id=$1 FOR UPDATE OF e",
      [id],
    );
    if (r && r.generation !== generation) return { obsolete: true };
    if (!r || r.status !== "scheduled") return {};
    const keys = ["sender/" + r.sender, "batch/" + r.batch_id];
    await c.query(
      "INSERT INTO gates(key) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING",
      [keys],
    );
    const { rows } = await c.query(
      "SELECT *, extract(epoch from next_send)*1000 AS next FROM gates WHERE key=ANY($1) ORDER BY key FOR UPDATE",
      [keys],
    );
    const {
      rows: [clock],
    } = await c.query(
      "SELECT floor(extract(epoch from clock_timestamp())*1000) AS ms",
    );
    const now = Number(clock.ms),
      hour = Math.floor(now / hourMs);
    const gates = rows.map((g) => ({
      key: g.key,
      hour: Number(g.hour),
      used: g.used,
      next: Number(g.next),
      limit: g.key === keys[0] ? cap : r.hourly,
    }));
    const due = availableAt(now, gates);
    if (due > now) {
      await c.query(
        "UPDATE emails SET due=$2,revision=revision+1 WHERE id=$1",
        [id, new Date(due)],
      );
      return { due };
    }
    for (const gate of gates) {
      const used = gate.hour === hour ? gate.used + 1 : 1;
      const delay = gate.key === keys[0] ? gap : r.gap_ms;
      await c.query(
        "UPDATE gates SET hour=$2,used=$3,next_send=$4 WHERE key=$1",
        [gate.key, hour, used, new Date(now + delay)],
      );
      if (used === gate.limit && (gate.key === keys[0] || r.hourly < cap))
        await c.query(
          "INSERT INTO alerts(user_id,sender,hour_window,scope) SELECT id,$2,$3,$4 FROM users WHERE id=$1 AND alerts_enabled AND slack_hook IS NOT NULL ON CONFLICT DO NOTHING",
          [r.user_id, r.sender, hour, gate.key],
        );
    }
    await c.query(
      "UPDATE emails SET status='sending',revision=revision+1 WHERE id=$1",
      [id],
    );
    return { email: r };
  });
}
const worker = new Worker(
  queue.name,
  async (job, token) => {
    const { email, due, obsolete } = await claim(
      job.data.id,
      job.data.generation ?? 0,
    );
    if (obsolete) return;
    if (due) {
      await job.moveToDelayed(due, token);
      throw new DelayedError();
    }
    if (!email) {
      // A stalled SMTP attempt has an ambiguous outcome. Never hand it to SMTP again.
      await db.query(
        "UPDATE emails SET status='failed',detail='Delivery unconfirmed after interruption',finished=now(),revision=revision+1 WHERE id=$1 AND status='sending'",
        [job.data.id],
      );
      return;
    }
    let retryable = false;
    let status = "sent",
      detail: string | null = null,
      preview: string | null = null;
    try {
      const transport = transports.get(email.sender);
      if (!transport) {
        retryable = true;
        throw Error("Sender unavailable");
      }
      const info = await transport.sendMail({
        from: email.sender,
        to: email.recipient,
        subject: personalize(email.subject, email.lead_name),
        text: personalize(email.body, email.lead_name),
        messageId: "<delivery-" + email.id + "@scheduler.local>",
      });
      preview = nodemailer.getTestMessageUrl(info) || null;
    } catch (err) {
      const smtp = err as { responseCode?: number; code?: string };
      retryable =
        retryable || (smtp.responseCode ?? 0) >= 400 || smtp.code === "EAUTH";
      status = "failed";
      detail = retryable
        ? "SMTP rejected before acceptance"
        : "Delivery unconfirmed. Check Ethereal before resending.";
    }
    await db.query(
      "UPDATE emails SET status=$2,detail=$3,preview=$4,retryable=$5,finished=now(),revision=revision+1 WHERE id=$1",
      [email.id, status, detail, preview, retryable],
    );
  },
  { connection, concurrency: positive(env.WORKER_CONCURRENCY, 5) },
);
// Exhausted jobs remain in BullMQ's failed set. Reconcile them after outages.
let failureOffset = 0;
async function reconcileFailures() {
  const failed = await queue.getFailed(failureOffset, failureOffset + 99);
  failureOffset = failed.length < 100 ? 0 : failureOffset + 100;
  for (const job of failed) {
    await db.query(
      `UPDATE emails SET retryable=status='scheduled',status='failed',finished=now(),
 detail=CASE WHEN status='scheduled' THEN 'Processing attempts exhausted' ELSE 'Delivery unconfirmed after interruption' END,
 revision=revision+1 WHERE id=$1 AND generation=$2 AND status IN ('scheduled','sending')`,
      [job.data.id, job.data.generation ?? 0],
    );
  }
  await sleep(5000);
  return false;
}
worker.on("error", (e) => console.error("Delivery worker:", e.message));
async function syncSearch() {
  await ensureIndex();
  return transaction(async (c) => {
    const { rows } = await c.query(
      "SELECT e.*, b.user_id AS owner,b.subject,b.body FROM emails e JOIN batches b ON e.batch_id=b.id WHERE e.indexed<e.revision ORDER BY e.id LIMIT 100 FOR UPDATE OF e SKIP LOCKED",
    );
    if (!rows.length) return false;
    const result = await search.bulk({
      operations: rows.flatMap((r) => [
        { index: { _index: index, _id: r.id } },
        {
          owner: r.owner,
          subject: personalize(r.subject, r.lead_name),
          body: personalize(r.body, r.lead_name),
          recipient: r.recipient,
          status: r.status,
          due: r.due,
          finished: r.finished,
        },
      ]),
    });
    if (result.errors) throw Error("Email indexing failed");
    await c.query(
      "UPDATE emails SET indexed=revision WHERE id=ANY($1::bigint[])",
      [rows.map((r) => r.id)],
    );
    return true;
  });
}
async function notifySlack() {
  return transaction(async (c) => {
    const {
      rows: [a],
    } = await c.query(
      "SELECT a.*,CASE WHEN u.alerts_enabled THEN u.slack_hook END AS slack_hook FROM alerts a JOIN users u ON u.id=a.user_id WHERE retry_at<=now() ORDER BY a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED",
    );
    if (!a) return false;
    try {
      if (a.slack_hook) {
        const response = await fetch(decrypt(a.slack_hook), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text:
              "Hourly sending limit reached for " +
              a.sender +
              ". Remaining emails will be scheduled in the next available window.",
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw Error("Slack unavailable");
      }
      await c.query("DELETE FROM alerts WHERE id=$1", [a.id]);
    } catch {
      await c.query(
        "UPDATE alerts SET attempts=attempts+1,retry_at=now()+least(300,5*(attempts+1))*interval '1 second' WHERE id=$1",
        [a.id],
      );
    }
    return true;
  });
}
let stopping = false;
async function pump(fn: () => Promise<boolean>) {
  while (!stopping) {
    try {
      if (await fn()) continue;
    } catch (e) {
      console.error(fn.name, e instanceof Error ? e.name : "error");
    }
    await sleep(500);
  }
}
const pumps = [dispatch, syncSearch, notifySlack, reconcileFailures].map(pump);
async function stop() {
  if (stopping) return;
  stopping = true;
  await Promise.all([worker.close(), ...pumps]);
  await queue.close();
  await search.close();
  await db.end();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
