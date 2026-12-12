import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { createServer } from "node:http";
import { encrypt } from "../server/secrets.ts";

if (!process.env.TEST_DATABASE_URL)
  throw Error("Set TEST_DATABASE_URL to an isolated integration database");
const dir = await mkdtemp(join(tmpdir(), "scheduler-test-"));
const capture = join(dir, "messages");
process.env.TOKEN_KEY =
  randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
const alerts = [];
const webhook = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  alerts.push(JSON.parse(body).text);
  res.end("ok");
});
await new Promise((resolve) => webhook.listen(0, "127.0.0.1", resolve));
const sender = "test@ethereal.email";
const env = {
  ...process.env,
  QUEUE_NAME: "test-" + randomUUID(),
  SEARCH_INDEX: "test-" + randomUUID(),
  DATABASE_URL: process.env.TEST_DATABASE_URL,
  SENDERS: JSON.stringify([{ name: "Test", user: sender, pass: "test" }]),
  MIN_DELAY_MS: "150",
  MAX_EMAILS_PER_HOUR: "2",
  PORT: "3101",
  TEST_MAIL_CAPTURE: capture,
};
const db = new pg.Pool({ connectionString: env.DATABASE_URL });
const children = new Set();
function start(file, worker = false) {
  const child = spawn(
    process.execPath,
    [
      ...(worker ? ["--import", "./tests/mail-transport.mjs"] : []),
      "--import",
      "tsx",
      file,
    ],
    { env, stdio: "inherit" },
  );
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}
async function stop(child) {
  if (!children.has(child)) return;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGTERM");
  });
}
async function until(fn) {
  let last;
  for (let n = 0; n < 180; n++) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await sleep(300);
  }
  throw Error("Condition timed out", { cause: last });
}
const base = "http://127.0.0.1:3101";
const owner = randomUUID(),
  sid = randomUUID();
const headers = {
  Cookie: "session=" + sid,
  "Content-Type": "application/json",
  "Idempotency-Key": randomUUID(),
};
try {
  let api = start("server/api.ts");
  await until(async () => (await fetch(base + "/api/me")).ok);
  await db.query("INSERT INTO users(id,name,email) VALUES($1,$2,$3)", [
    owner,
    "Test",
    "test@example.org",
  ]);
  await db.query("INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour')", [
    createHash("sha256").update(sid).digest("hex"),
    owner,
  ]);
  const payload = {
    sender,
    subject: "Integration " + owner,
    body: "Hello {{name}}",
    names: {
      "a@example.org": "Alex",
      "b@example.org": "Bob",
      "c@example.org": "Chris",
    },
    recipients: ["a@example.org", "b@example.org", "c@example.org"],
    start: new Date(Date.now() + 5000).toISOString(),
    delayMs: 150,
    hourly: 2,
  };
  const post = (data, key = headers["Idempotency-Key"]) =>
    fetch(base + "/api/emails", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": key },
      body: JSON.stringify(data),
    });
  const results = await Promise.all([post(payload), post(payload)]);
  const estimate = await fetch(base + "/api/forecast", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...payload, start: "2090-10-01T10:15:00.000Z" }),
  });
  const schedule = await estimate.json();
  assert.equal(schedule.first.count, 2);
  assert.equal(schedule.last, Date.parse("2090-10-01T11:00:00.000Z"));
  await db.query("UPDATE users SET slack_hook=$1 WHERE id=$2", [
    encrypt("http://127.0.0.1:" + webhook.address().port),
    owner,
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
  const { id } = await results[0].json();
  assert.equal((await post({ ...payload, subject: "changed" })).status, 409);
  const large = await post(
    {
      ...payload,
      recipients: Array.from(
        { length: 1001 },
        (_, i) => "lead" + i + "@example.org",
      ),
      start: new Date(Date.now() + 86400000).toISOString(),
    },
    randomUUID(),
  );
  assert.equal(large.status, 201);
  const largeId = (await large.json()).id;
  async function control(action, expected) {
    const response = await fetch(
      base + "/api/campaigns/" + largeId + "/" + action,
      { method: "POST", headers },
    );
    assert.equal((await response.json()).count, expected);
  }
  await control("pause", 1001);
  await control("resume", 1001);
  await control("cancel", 1001);
  await control("resume", 0);
  let worker = start("server/worker.ts", true);
  await until(
    async () =>
      (
        await db.query(
          "SELECT count(*) FROM emails WHERE batch_id=$1 AND queued",
          [id],
        )
      ).rows[0].count === "3",
  );
  await stop(worker);
  await stop(api);
  api = start("server/api.ts");
  worker = start("server/worker.ts", true);
  start("server/worker.ts", true);
  await until(
    async () =>
      (
        await db.query(
          "SELECT count(*) FROM emails WHERE batch_id=$1 AND status='sent'",
          [id],
        )
      ).rows[0].count === "2",
  );
  await until(
    async () =>
      (
        await db.query(
          "SELECT count(*) FROM emails WHERE batch_id=$1 AND due>=date_trunc('hour',now())+interval '1 hour' AND status='scheduled'",
          [id],
        )
      ).rows[0].count === "1",
  );
  await until(async () => {
    const r = await fetch(base + "/api/emails?tab=sent&q=" + owner, {
      headers,
    });
    return r.ok && (await r.json()).items.length === 2;
  });
  const boardUrl = base + "/api/queue-board?state=delayed&page=1";
  assert.equal((await fetch(boardUrl)).status, 401);
  await until(async () => {
    const board = await (await fetch(boardUrl, { headers })).json();
    return (
      board.counts.completed === 2 &&
      board.counts.delayed === 1 &&
      board.jobs.length === 1 &&
      board.jobs[0].due > Date.now() &&
      !("recipient" in board.jobs[0])
    );
  });
  assert.equal(
    (
      await fetch(boardUrl.replace("page=1", "page=2"), { headers }).then((r) =>
        r.json(),
      )
    ).jobs.length,
    0,
  );
  assert.equal(
    (
      await fetch(base + "/queues/", { headers, redirect: "manual" })
    ).headers.get("location"),
    "/#bull-board",
  );
  assert.equal(
    (await fetch(base + "/queues/diagnostics/", { headers })).status,
    200,
  );
  for (const path of ["jobs", "health", "trend", "docs/"]) {
    const response = await fetch(base + "/api/" + path, { headers });
    assert.equal(response.status, 200, path);
    if (path === "health")
      assert.deepEqual(await response.json(), {
        PostgreSQL: true,
        Redis: true,
        Elasticsearch: true,
      });
  }
  const stream = await fetch(base + "/api/stream", { headers });
  const reader = stream.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /"cancelled":1001/);
  await reader.cancel();
  const messages = (await readFile(capture, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(messages.length, 2);
  await until(() => alerts.length > 0);
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].includes(sender));
  for (const message of messages) {
    assert.equal(message.text, "Hello " + payload.names[message.to]);
  }
  assert.equal(new Set(messages.map((m) => m.messageId)).size, 2);
  console.log(
    "Passed concurrent replay, 1001-recipient batch, restart, hourly deferral, search and unique delivery checks.",
  );
} finally {
  webhook.close();
  await Promise.all([...children].map(stop));
  await db.end();
  await rm(dir, { recursive: true, force: true });
}
