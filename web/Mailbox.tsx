import { useEffect, useState } from "react";
import { api, type Email } from "./client";
import { Timeline } from "./Workspace";
type Tab = "scheduled" | "sent";
export function Mailbox({
  compose,
  version,
}: {
  compose: () => void;
  version: number;
}) {
  const [tab, setTab] = useState<Tab>("scheduled"),
    [q, setQ] = useState(""),
    [page, setPage] = useState(1);
  const [rows, setRows] = useState<Email[]>([]),
    [more, setMore] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError("");
    setMore(false);
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api<{ items: Email[]; more: boolean }>(
          "/api/emails?" + new URLSearchParams({ tab, q, page: String(page) }),
          { signal: ctrl.signal },
        );
        if (!ctrl.signal.aborted) {
          setRows(result.items);
          setMore(result.more);
          setError("");
        }
      } catch (e) {
        if (!ctrl.signal.aborted) setError((e as Error).message);
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, 5000);
        }
      }
    }
    timer = setTimeout(load, q ? 200 : 0);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [tab, q, page, version]);
  return (
    <section className="panel">
      <div className="toolbar">
        <nav aria-label="Email views">
          {(["scheduled", "sent"] as const).map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                setPage(1);
              }}
            >
              {t === "sent" ? "Sent emails" : "Scheduled emails"}
            </button>
          ))}
        </nav>
        <input
          className="search"
          type="search"
          value={q}
          aria-label="Search emails"
          placeholder="Search emails…"
          onChange={(e) => {
            setPage(1);
            setQ(e.target.value);
          }}
        />
      </div>
      {loading ? (
        <p className="empty" role="status">
          Loading emails…
        </p>
      ) : error ? (
        <p className="empty" role="alert">
          {error}
        </p>
      ) : rows.length ? (
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Recipient</th>
                <th>Subject</th>
                <th>{tab === "sent" ? "Finished" : "Scheduled"} time</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.recipient}</td>
                  <td>
                    {r.preview ? (
                      <a href={r.preview} target="_blank" rel="noreferrer">
                        {r.subject}
                      </a>
                    ) : (
                      r.subject
                    )}
                  </td>
                  <td>{new Date(r.finished || r.due).toLocaleString()}</td>
                  <td>
                    <span className={"pill " + r.status}>{r.status}</span>
                    <Timeline id={r.id} />
                    {r.detail && <small>{r.detail}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">
          <span className="envelope" aria-hidden="true">
            ✉
          </span>
          <h2>{q ? "No matching emails" : "No " + tab + " emails yet"}</h2>
          {!q && tab === "scheduled" && (
            <button onClick={compose}>Compose your first email</button>
          )}
        </div>
      )}
      <footer>
        <small>Page {page}</small>
        <button
          disabled={page === 1 || loading}
          onClick={() => setPage((p) => p - 1)}
        >
          Previous
        </button>
        <button
          disabled={!more || loading}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </button>
      </footer>
    </section>
  );
}
