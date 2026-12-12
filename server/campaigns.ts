import { Router } from "express";
import { z } from "zod";
import { db, queue, search, transaction } from "./core";
import { route, HttpError } from "./http";
import swagger from "swagger-ui-express";

export const campaigns = Router();
const transitions = {
  pause: { from: ["scheduled"], to: "paused" },
  resume: { from: ["paused"], to: "scheduled" },
  cancel: { from: ["scheduled", "paused"], to: "cancelled" },
  retry: { from: ["failed"], to: "scheduled" },
};
campaigns.post(
  "/campaigns/:id/:action",
  route(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const action = z
      .enum(["pause", "resume", "cancel", "retry"])
      .parse(req.params.action);
    const { from, to } = transitions[action];
    const count = await transaction(async (c) => {
      const batch = await c.query(
        "SELECT id FROM batches WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [id, res.locals.user.id],
      );
      if (!batch.rowCount) throw new HttpError(404, "Unknown campaign");
      const result = await c.query(
        `UPDATE emails SET status=$2,revision=revision+1,generation=generation+1,queued=false,
 finished=NULL,detail=NULL,retryable=false WHERE batch_id=$1 AND status=ANY($3) AND ($4 OR retryable)`,
        [id, to, from, action !== "retry"],
      );
      return result.rowCount;
    });
    res.json({ count });
  }),
);
campaigns.patch(
  "/notifications",
  route(async (req, res) => {
    const enabled = z.boolean().parse(req.body.enabled);
    await db.query("UPDATE users SET alerts_enabled=$2 WHERE id=$1", [
      res.locals.user.id,
      enabled,
    ]);
    res.sendStatus(204);
  }),
);
campaigns.get(
  "/timeline/:id",
  route(async (req, res) => {
    const { rows } = await db.query(
      `SELECT d.status,d.logged,d.due FROM delivery_events d JOIN emails e ON e.id=d.email_id
 JOIN batches b ON b.id=e.batch_id WHERE e.id=$1 AND b.user_id=$2 ORDER BY d.id`,
      [z.string().regex(/^\d+$/).parse(req.params.id), res.locals.user.id],
    );
    res.json(rows);
  }),
);
campaigns.get(
  "/stream",
  route(async (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    let previous = "";
    // Periodic reconnect revalidates the session and bounds connection lifetime.
    const deadline = Date.now() + 60000;
    async function refresh() {
      if (res.destroyed || Date.now() > deadline) {
        res.end();
        return;
      }
      try {
        const { rows } = await db.query(
          `SELECT b.id,coalesce(b.title,b.subject) AS title,b.sender,
 count(*)::int AS total,count(*) FILTER(WHERE status='scheduled')::int AS scheduled,
 count(*) FILTER(WHERE status='sending')::int AS sending,count(*) FILTER(WHERE status='paused')::int AS paused,
 count(*) FILTER(WHERE status='sent')::int AS sent,count(*) FILTER(WHERE status='failed')::int AS failed,
 count(*) FILTER(WHERE status='cancelled')::int AS cancelled,count(*) FILTER(WHERE retryable)::int AS retryable,
 sum(e.revision) AS revision FROM batches b JOIN emails e ON b.id=e.batch_id WHERE user_id=$1 GROUP BY b.id ORDER BY b.created DESC,b.id`,
          [res.locals.user.id],
        );
        const payload = JSON.stringify(rows);
        res.write(
          payload === previous
            ? ": heartbeat\n\n"
            : "data: " + payload + "\n\n",
        );
        previous = payload;
        setTimeout(refresh, 2000);
      } catch {
        res.end();
      }
    }
    await refresh();
  }),
);
campaigns.get(
  "/jobs",
  route(async (req, res) => {
    const { rows } = await db.query(
      `SELECT e.id,e.generation,e.status,e.recipient,e.due,e.detail FROM emails e JOIN batches b ON e.batch_id=b.id WHERE b.user_id=$1 AND e.status IN ('scheduled','sending','failed') ORDER BY e.due,e.id LIMIT 50`,
      [res.locals.user.id],
    );
    res.json(
      await Promise.all(
        rows.map(async (r) => {
          const id = "email-" + r.id + (r.generation ? "-" + r.generation : "");
          const job = await queue.getJob(id);
          return {
            ...r,
            queueState: job ? await job.getState() : "Awaiting enqueue",
          };
        }),
      ),
    );
  }),
);
campaigns.get(
  "/trend",
  route(async (req, res) => {
    const { rows } = await db.query(
      `SELECT (finished AT TIME ZONE 'UTC')::date::text AS day,
 count(*) FILTER(WHERE status='sent')::int AS sent,count(*) FILTER(WHERE status='failed')::int AS failed
 FROM emails e JOIN batches b ON b.id=e.batch_id WHERE user_id=$1 AND finished>=now()-interval '7 days' GROUP BY 1 ORDER BY 1`,
      [res.locals.user.id],
    );
    res.json(rows);
  }),
);
campaigns.get(
  "/health",
  route(async (req, res) => {
    const results = await Promise.allSettled([
      db.query("SELECT 1"),
      Promise.race([
        queue.getJobCounts("waiting"),
        new Promise((_, reject) => setTimeout(reject, 3000)),
      ]),
      search.ping(),
    ]);
    res.json(
      Object.fromEntries(
        ["PostgreSQL", "Redis", "Elasticsearch"].map((key, i) => [
          key,
          results[i].status === "fulfilled",
        ]),
      ),
    );
  }),
);
const paths: Record<string, unknown> = {};
for (const [path, summary] of Object.entries({
  emails: "List messages by tab, page and search query",
  stream: "Live campaign totals over SSE",
  health: "Service connectivity",
  trend: "Delivery counts by UTC date",
  me: "Current session",
})) {
  paths["/api/" + path] = {
    get: { summary, responses: { 200: { description: "Success" } } },
  };
}
paths["/api/campaigns/{id}/{action}"] = {
  post: {
    summary: "Control unsent messages or retry confirmed failures",
    parameters: ["id", "action"].map((name) => ({
      name,
      in: "path",
      required: true,
      schema:
        name === "id"
          ? { type: "string", format: "uuid" }
          : { type: "string", enum: Object.keys(transitions) },
    })),
    responses: { 200: { description: "Number of updated messages" } },
  },
};
Object.assign(paths["/api/emails"] as object, {
  post: {
    summary: "Schedule emails",
    parameters: [
      {
        name: "Idempotency-Key",
        in: "header",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
    ],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: { type: "object" },
          example: {
            title: "Welcome",
            subject: "Hello",
            body: "Welcome!",
            sender: "sender@ethereal.email",
            recipients: ["alex@example.com"],
            start: "2030-01-01T00:00:00Z",
            delayMs: 2000,
            hourly: 2,
          },
        },
      },
    },
    responses: {
      201: { description: "Scheduled" },
      200: { description: "Replay" },
    },
  },
});
campaigns.use(
  "/docs",
  swagger.serve,
  swagger.setup({
    openapi: "3.0.3",
    info: { title: "Pigeon", version: "2.0" },
    paths,
  }),
);
