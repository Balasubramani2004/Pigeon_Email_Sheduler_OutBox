import { useState, useEffect } from "react";
import { api, type Account } from "./client";
type Campaign = {
  id: string;
  title: string;
  sender: string;
  total: number;
  scheduled: number;
  sending: number;
  sent: number;
  paused: number;
  failed: number;
  retryable: number;
  cancelled: number;
};
type Day = { day: string; sent: number; failed: number };
export function Workspace({
  page,
  change,
}: {
  page: string;
  change: () => void;
}) {
  const [rows, setRows] = useState<Campaign[]>(),
    [live, setLive] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [trend, setTrend] = useState<Day[]>([]);
  useEffect(() => {
    const stream = new EventSource("/api/stream");
    stream.onmessage = (e) => {
      setLive(true);
      setRows(JSON.parse(e.data));
    };
    stream.onerror = () => setLive(false);
    return () => stream.close();
  }, []);
  useEffect(() => {
    if (page !== "Overview") return;
    const ctrl = new AbortController();
    api<Day[]>("/api/trend", { signal: ctrl.signal })
      .then(setTrend)
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      });
    return () => ctrl.abort();
  }, [page, rows]);
  async function update(row: Campaign, action: string) {
    if (
      action === "cancel" &&
      !confirm("Cancel all remaining deliveries in " + row.title + "?")
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api("/api/campaigns/" + row.id + "/" + action, { method: "POST" });
      change();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!rows) return <p role="status">Connecting to campaign updates…</p>;
  const total = (key: "scheduled" | "sent" | "failed" | "paused" | "sending") =>
    rows.reduce((sum, row) => sum + row[key], 0);
  const sent = total("sent"),
    failed = total("failed");
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(Date.now() - (6 - i) * 86400000)
      .toISOString()
      .slice(0, 10);
    return trend.find((d) => d.day === day) ?? { day, sent: 0, failed: 0 };
  });
  const peak = Math.max(1, ...days.map((d) => d.sent + d.failed));
  return (
    <>
      <div className="summary">
        {Object.entries({
          Scheduled: total("scheduled"),
          Sending: total("sending"),
          Sent: sent,
          Failed: failed,
          Paused: total("paused"),
        }).map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{value.toLocaleString()}</strong>
          </div>
        ))}
      </div>
      <div className="sync">{live ? "● Live updates" : "Reconnecting…"}</div>
      {error && <p role="alert">{error}</p>}
      {page === "Overview" && (
        <section className="panel report">
          <h2>Delivery volume · Last 7 days (UTC)</h2>
          <p>
            All-time success rate ·{" "}
            {sent + failed
              ? ((100 * sent) / (sent + failed)).toFixed(1) + "%"
              : "No completed attempts yet"}
          </p>
          {days.map((d) => (
            <details key={d.day}>
              <summary className="bar">
                <span>{d.day.slice(5)}</span>
                <div>
                  <i style={{ width: (d.sent / peak) * 100 + "%" }} />
                  <i style={{ width: (d.failed / peak) * 100 + "%" }} />
                </div>
                <small>
                  {d.sent} sent · {d.failed} failed
                </small>
              </summary>
              <p>
                {d.day} · {d.sent + d.failed} completed ·{" "}
                {d.sent + d.failed
                  ? Math.round((100 * d.sent) / (d.sent + d.failed)) +
                    "% successful"
                  : "No deliveries"}
              </p>
            </details>
          ))}
        </section>
      )}
      {page === "Campaigns" && (
        <section className="panel report">
          {!rows.length && (
            <p>Create your first campaign to track its progress here.</p>
          )}
          {rows.map((r) => (
            <article key={r.id}>
              <div>
                <h2>{r.title}</h2>
                <small>{r.sender}</small>
              </div>
              <progress
                value={r.sent + r.failed + r.cancelled}
                max={r.total}
                aria-label="Processed recipients"
              />
              <p>
                {r.total} recipients · {r.sent} sent · {r.failed} failed ·{" "}
                {r.scheduled} scheduled · {r.paused} paused · {r.cancelled}{" "}
                cancelled · {r.sending} sending
              </p>
              <div className="controls">
                {Object.entries({
                  pause: r.scheduled,
                  resume: r.paused,
                  cancel: r.scheduled + r.paused,
                  retry: r.retryable,
                }).map(
                  ([action, count]) =>
                    count > 0 && (
                      <button
                        key={action}
                        disabled={busy}
                        onClick={() => update(r, action)}
                      >
                        {action === "retry"
                          ? "Retry rejected (" + count + ")"
                          : action}
                      </button>
                    ),
                )}
              </div>
            </article>
          ))}
        </section>
      )}
    </>
  );
}
export function Services({
  user,
  refresh,
}: {
  user: NonNullable<Account["user"]>;
  refresh: () => void;
}) {
  const [health, setHealth] = useState<Record<string, boolean>>({}),
    [error, setError] = useState("");
  useEffect(() => {
    api<Record<string, boolean>>("/api/health")
      .then(setHealth)
      .catch((e) => setError(e.message));
  }, []);
  return (
    <section className="panel report">
      <h2>Service status</h2>
      {Object.entries(health).map(([key, value]) => (
        <p key={key}>
          {key} · {value ? "Online" : "Unavailable"}
        </p>
      ))}
      <p>Google · {user.email}</p>
      {user.slack && (
        <button
          onClick={async () => {
            try {
              await api("/api/notifications", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ enabled: !user.alerts_enabled }),
              });
              refresh();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          {user.alerts_enabled ? "Mute Slack alerts" : "Enable Slack alerts"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <p>
        <a href="/api/docs/">API reference ↗</a>
      </p>
    </section>
  );
}
export function Timeline({ id }: { id: string }) {
  const [events, setEvents] = useState<
      { logged: string; status: string; due: string }[]
    >([]),
    [error, setError] = useState("");
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open)
          api<typeof events>("/api/timeline/" + id)
            .then(setEvents)
            .catch((e) => setError(e.message));
      }}
    >
      <summary>History</summary>
      {error ||
        (!events.length
          ? "No recorded events yet"
          : events.map((e, i) => (
              <small key={i}>
                {new Date(e.logged).toLocaleString()} · {e.status}
                {e.status === "scheduled"
                  ? " for " + new Date(e.due).toLocaleString()
                  : ""}
              </small>
            )))}
    </details>
  );
}

export function Monitor() {
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<
    {
      id: string;
      recipient: string;
      due: string;
      status: string;
      queueState: string;
      detail: string;
    }[]
  >([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        setJobs(await api<typeof jobs>("/api/jobs", { signal: ctrl.signal }));
        setError("");
      } catch (e) {
        if (!ctrl.signal.aborted) setError((e as Error).message);
      } finally {
        if (!ctrl.signal.aborted) timer = setTimeout(load, 5000);
      }
    }
    void load();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, []);
  const matches = jobs.filter(
    (job) =>
      (filter === "All" || job.status === filter) &&
      job.recipient.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="panel report">
      <div className="toolbar">
        <h2>Delivery jobs</h2>
        <a href="/queues/">Open shared Bull Board ↗</a>
      </div>
      <small>First 50 pending and failed deliveries by due time</small>
      <div className="toolbar">
        <select
          aria-label="Job status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {["All", "scheduled", "sending", "failed"].map((status) => (
            <option key={status} value={status}>
              {status} (
              {
                jobs.filter((j) => status === "All" || j.status === status)
                  .length
              }
              )
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Filter jobs by recipient"
          placeholder="Find a recipient"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      {!jobs.length && !error && <p>No pending or failed deliveries.</p>}
      {!!jobs.length && !matches.length && <p>No jobs match these filters.</p>}
      {matches.map((job) => (
        <article key={job.id}>
          <strong>{job.recipient}</strong>
          <p>
            {new Date(job.due).toLocaleString()} · {job.status} · BullMQ{" "}
            {job.queueState}
          </p>
          <small>{job.detail}</small>
          <Timeline id={job.id} />
        </article>
      ))}
    </section>
  );
}
