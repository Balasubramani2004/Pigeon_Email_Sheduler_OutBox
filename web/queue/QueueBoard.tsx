import { useState } from "react";
import { states, useQueue, type State } from "./useQueue";
import "./board.css";

const formatTime = (time?: number) =>
  time
    ? new Date(time).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
const descriptions: Record<State, string> = {
  delayed: "Scheduled for a later time or waiting for a sending slot.",
  waiting: "Ready for a worker to pick up.",
  active: "Currently being processed by a worker.",
  completed: "Processed jobs. Check Email activity for SMTP delivery results.",
  failed: "Jobs that exhausted their processing attempts.",
};

export function QueueBoard() {
  const [state, setState] = useState<State>("delayed");
  const [page, setPage] = useState(1);
  const [live, setLive] = useState(true);
  const { snapshot, current, error, reload } = useQueue(state, page, live);
  const counts = snapshot?.counts;
  const total = states.reduce((sum, key) => sum + (counts?.[key] ?? 0), 0);
  const pages = Math.max(1, Math.ceil((counts?.[state] ?? 0) / 12));
  return (
    <div className="queue-board">
      <section className="queue-banner">
        <div>
          <small>Shared BullMQ queue</small>
          <h2>Delivery pipeline</h2>
          <p role="status">
            {error
              ? "Connection interrupted"
              : !snapshot
                ? "Connecting…"
                : snapshot.paused
                  ? "Queue paused"
                  : live
                    ? "Live · Refreshes every 4 seconds"
                    : "Auto-refresh off"}
          </p>
        </div>
        <div className="queue-actions">
          <button onClick={() => setLive(!live)}>
            {live ? "Stop auto-refresh" : "Start auto-refresh"}
          </button>
          <button onClick={reload}>Refresh</button>
          <a href="/queues/diagnostics/">Diagnostics ↗</a>
        </div>
      </section>
      {error && (
        <p role="alert">
          {error} {snapshot && "Showing the last available snapshot."}
        </p>
      )}
      <div className="queue-counts" aria-label="Filter by job state">
        {states.map((key) => (
          <button
            key={key}
            data-state={key}
            aria-pressed={state === key}
            onClick={() => {
              setPage(1);
              setState(key);
            }}
          >
            <span>{key}</span>
            <strong>{counts?.[key]?.toLocaleString() ?? "—"}</strong>
            <div className="meter">
              <i
                style={{
                  width:
                    total && counts ? (counts[key] / total) * 100 + "%" : "0%",
                }}
              />
            </div>
          </button>
        ))}
      </div>
      <section className="panel">
        <div className="toolbar">
          <div>
            <h2>{state} jobs</h2>
            <small>{descriptions[state]}</small>
          </div>
          {snapshot && <small>Updated {formatTime(snapshot.updated)}</small>}
        </div>
        {!current ? (
          <p className="empty">
            {error ? "Refresh to reconnect." : "Loading jobs…"}
          </p>
        ) : !snapshot?.jobs.length ? (
          <div className="empty">
            <h2>No {state} jobs on this page</h2>
            {page > 1 && (
              <button onClick={() => setPage(1)}>Return to first page</button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Job ID</th>
                  <th>Queued</th>
                  <th>{state === "delayed" ? "Due" : "Started"}</th>
                  <th>Finished</th>
                  <th>Attempts made</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.jobs.map((job) => (
                  <tr key={job.id}>
                    <td>
                      <code>{job.id}</code>
                    </td>
                    <td>{formatTime(job.created)}</td>
                    <td>
                      {formatTime(state === "delayed" ? job.due : job.started)}
                    </td>
                    <td>{formatTime(job.finished)}</td>
                    <td>{job.attempts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <footer>
          <small>
            Page {page} of {Math.max(page, pages)}
          </small>
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <button
            disabled={!current || page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </footer>
      </section>
    </div>
  );
}
