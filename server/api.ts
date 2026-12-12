import express from "express";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import { z } from "zod";
import { account, hash, origin, session } from "./auth";
import {
  cap,
  db,
  env,
  gap,
  index,
  migrate,
  queue,
  search,
  senders,
  transaction,
} from "./core";
import { route, HttpError } from "./http";

import { campaigns } from "./campaigns";
import { personalize } from "../shared/message";
import { forecast } from "./policy";
await migrate();
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  const requestId = randomUUID();
  res.setHeader("X-Request-ID", requestId);
  res.on("finish", () =>
    console.log(
      JSON.stringify({
        requestId,
        path: req.path,
        method: req.method,
        status: res.statusCode,
      }),
    ),
  );
  next();
});
app.use((req, res, next) => {
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.origin &&
    req.headers.origin !== origin
  )
    return res.sendStatus(403);
  next();
});
app.use(express.json({ limit: "2mb" }), session, account);
app.use(["/api", "/queues"], (req, res, next) =>
  res.locals.user
    ? next()
    : res.status(401).json({ error: "Sign in required" }),
);
app.get("/queues", (_req, res) => res.redirect("/#bull-board"));
app.get(
  "/api/queue-board",
  route(async (req, res) => {
    const state = z
      .enum(["waiting", "active", "delayed", "completed", "failed"])
      .parse(req.query.state);
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(1000000)
      .parse(req.query.page);
    const offset = (page - 1) * 12;
    const [counts, jobs, paused] = await Promise.all([
      queue.getJobCounts("waiting", "active", "delayed", "completed", "failed"),
      queue.getJobs([state], offset, offset + 11, state === "delayed"),
      queue.isPaused(),
    ]);
    // BullMQ stores a delayed timestamp with 12 low bits reserved for ordering.
    // Read the current score because throttling can move a job after creation.
    const redis = await queue.client;
    const dueTimes =
      state === "delayed"
        ? await Promise.all(
            jobs.map(async (job) => {
              if (!job?.id) return null;
              const score = await redis.zscore(queue.toKey("delayed"), job.id);
              return score == null ? null : Math.floor(Number(score) / 4096);
            }),
          )
        : [];
    res.set("Cache-Control", "no-store").json({
      counts,
      paused,
      updated: Date.now(),
      jobs: jobs
        .map(
          (job, i) =>
            job && {
              id: job.id,
              created: job.timestamp,
              started: job.processedOn,
              finished: job.finishedOn,
              due: dueTimes[i],
              attempts: job.attemptsMade,
            },
        )
        .filter(Boolean),
    });
  }),
);
const board = new ExpressAdapter();
board.setBasePath("/queues/diagnostics");
createBullBoard({
  queues: [new BullMQAdapter(queue, { readOnlyMode: true })],
  serverAdapter: board,
  options: {
    uiConfig: {
      boardTitle: "Pigeon · Shared queue",
      miscLinks: [{ text: "Return to Pigeon", url: "/" }],
    },
  },
});
app.use("/queues/diagnostics", board.getRouter());
app.use("/api", campaigns);
const input = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  names: z
    .record(
      z.string(),
      z
        .string()
        .max(120)
        .regex(/^[^\r\n]*$/),
    )
    .optional(),
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(50000),
  sender: z
    .string()
    .refine((v) => senders.some((s) => s.user === v), "Unknown sender"),
  recipients: z.array(z.string().trim().email().max(254)).min(1).max(10000),
  start: z.string().datetime(),
  delayMs: z.number().int().min(gap).max(86400000),
  hourly: z.number().int().min(1).max(cap),
});
app.post(
  "/api/forecast",
  route(async (req, res) => {
    const p = input.parse(req.body);
    const {
      rows: [gate],
    } = await db.query(
      "SELECT hour,used,extract(epoch FROM next_send)*1000 AS next FROM gates WHERE key=$1",
      ["sender/" + p.sender],
    );
    const count = new Set(p.recipients.map((address) => address.toLowerCase()))
      .size;
    const windows = forecast(
      Math.max(Date.now(), Date.parse(p.start)),
      count,
      p.delayMs,
      p.hourly,
      {
        hour: Number(gate?.hour ?? -1),
        used: gate?.used ?? 0,
        next: Number(gate?.next ?? 0),
        limit: cap,
      },
    );
    res.json({
      windows: windows.length,
      first: windows[0],
      last: windows.at(-1)!.last,
    });
  }),
);
app.post(
  "/api/emails",
  route(async (req, res) => {
    const key = z.string().uuid().parse(req.header("Idempotency-Key"));
    const p = input.parse(req.body);
    const recipients = [...new Set(p.recipients.map((s) => s.toLowerCase()))];
    const digest = hash(JSON.stringify({ ...p, recipients }));
    const result = await transaction(async (c) => {
      const {
        rows: [batch],
      } = await c.query(
        "INSERT INTO batches(id,user_id,request_key,payload_hash,subject,body,sender,gap_ms,hourly,title) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING id",
        [
          randomUUID(),
          res.locals.user.id,
          key,
          digest,
          p.subject,
          p.body,
          p.sender,
          p.delayMs,
          p.hourly,
          p.title,
        ],
      );
      if (!batch) {
        const {
          rows: [prev],
        } = await c.query(
          "SELECT id,payload_hash FROM batches WHERE user_id=$1 AND request_key=$2",
          [res.locals.user.id, key],
        );
        if (prev.payload_hash !== digest)
          throw new HttpError(
            409,
            "This request key already belongs to another batch",
          );
        return { id: prev.id, replay: true };
      }
      await c.query(
        "INSERT INTO emails(batch_id,recipient,lead_name,due) SELECT $1,address,$5::jsonb->>address,$2::timestamptz+(n-1)*$3::double precision*interval '1 millisecond' FROM unnest($4::text[]) WITH ORDINALITY AS leads(address,n)",
        [batch.id, p.start, p.delayMs, recipients, p.names || {}],
      );
      return { id: batch.id, replay: false };
    });
    res
      .status(result.replay ? 200 : 201)
      .json({ ...result, count: recipients.length });
  }),
);
app.get(
  "/api/emails",
  route(async (req, res) => {
    const { tab, q, page } = z
      .object({
        tab: z.enum(["scheduled", "sent"]).default("scheduled"),
        q: z.string().trim().max(200).default(""),
        page: z.coerce.number().int().min(1).max(1000000).default(1),
      })
      .parse(req.query);
    const statuses =
      tab === "scheduled"
        ? ["scheduled", "sending", "paused"]
        : ["sent", "failed"];
    const params: unknown[] = [res.locals.user.id, statuses];
    let filter = "";
    if (q) {
      if (page > 399)
        throw new HttpError(400, "Refine your search to see more results");
      const found = await search.search({
        index,
        ignore_unavailable: true,
        from: (page - 1) * 25,
        size: 26,
        query: {
          bool: {
            filter: [
              { term: { owner: res.locals.user.id } },
              { terms: { status: statuses } },
            ],
            must: [
              {
                multi_match: {
                  query: q,
                  fields: ["subject", "recipient", "body"],
                  type: "phrase_prefix",
                },
              },
            ],
          },
        },
        sort: [
          {
            [tab === "sent" ? "finished" : "due"]:
              tab === "sent" ? "desc" : "asc",
          },
        ],
      });
      params.push(found.hits.hits.map((h) => h._id));
      filter = " AND e.id=ANY($3::bigint[])";
    }
    params.push(q ? 0 : (page - 1) * 25);
    const order = tab === "scheduled" ? "e.due ASC" : "e.finished DESC";
    const { rows } = await db.query(
      "SELECT e.id,e.recipient,e.lead_name,b.subject,e.due,e.status,e.finished,e.detail,e.preview FROM emails e JOIN batches b ON e.batch_id=b.id WHERE b.user_id=$1 AND e.status=ANY($2)" +
        filter +
        " ORDER BY " +
        order +
        ",e.id LIMIT 26 OFFSET $" +
        params.length,
      params,
    );
    res.json({
      items: rows
        .slice(0, 25)
        .map((r) => ({ ...r, subject: personalize(r.subject, r.lead_name) })),
      more: rows.length > 25,
    });
  }),
);
app.use("/api", (req, res) => res.sendStatus(404));
app.use(express.static(resolve("dist")));
app.get("/", (req, res) => res.sendFile(resolve("dist/index.html")));
app.use(
  (
    err: any,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    const status =
      err instanceof z.ZodError
        ? 400
        : err instanceof HttpError
          ? err.status
          : err.status === 413
            ? 413
            : 500;
    if (status === 500) console.error("Request failed:", err.name);
    res.status(status).json({
      error:
        err instanceof z.ZodError
          ? err.issues
              .map((i) => i.path.join(".") + " " + i.message)
              .join(", ")
              .slice(0, 500)
          : err instanceof HttpError
            ? err.message
            : "Request could not be completed",
    });
  },
);
app.listen(Number(env.PORT || 3001), () =>
  console.log("Scheduler API listening"),
);
