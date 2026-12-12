import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type Account } from "./client";
import { Compose } from "./Compose";
import { Mailbox } from "./Mailbox";
import { Workspace, Services, Monitor } from "./Workspace";
import "./style.css";
import { QueueBoard } from "./queue/QueueBoard";
function Brand() {
  return (
    <div className="brand">
      <b aria-hidden="true">P</b> Pigeon
    </div>
  );
}
const destinations = [
  ["Overview", "◫", "Delivery report"],
  ["Campaigns", "▤", "Campaigns"],
  ["Messages", "✉", "Email activity"],
  ["Queue monitor", "≋", "My deliveries"],
  ["Queue board", "▥", "Bull Board"],
  ["Integrations", "⚙", "Connections"],
];
function App() {
  const [compact, setCompact] = useState(false);
  const [page, setPage] = useState(
    location.hash === "#bull-board" ? "Queue board" : "Overview",
  );
  useEffect(() => {
    function navigate() {
      setPage(location.hash === "#bull-board" ? "Queue board" : "Overview");
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    history.replaceState(
      null,
      "",
      page === "Queue board"
        ? "#bull-board"
        : location.pathname + location.search,
    );
  }, [page]);
  const [dark, setDark] = useState(localStorage.getItem("theme") === "dark");
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [dark]);
  const [account, setAccount] = useState<Account>(),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [compose, setCompose] = useState(false),
    [version, setVersion] = useState(0);
  async function refresh() {
    try {
      setAccount(await api<Account>("/api/me"));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function action(url: string, method: string) {
    try {
      await api(url, { method });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (!account)
    return (
      <main>
        <Brand />
        <p role="status">{error || "Opening workspace…"}</p>
        {error && <button onClick={refresh}>Retry</button>}
      </main>
    );
  if (!account.user)
    return (
      <main className="login">
        <div className="welcome">
          <Brand />
          <h1>Plan your next send.</h1>
          <p>
            Preview each delivery window and follow every email from queue to
            inbox.
          </p>
        </div>
        <section>
          <h2>Sign in to Pigeon</h2>
          <p>Use your Google account to open your workspace.</p>
          <a className="primary" href={account.authOrigin + "/auth/google"}>
            Continue with Google
          </a>
        </section>
      </main>
    );
  const user = account.user;
  return (
    <>
      <header className={compact ? "compact" : ""}>
        <Brand />
        <button
          className="collapse"
          aria-label="Toggle sidebar"
          aria-expanded={!compact}
          onClick={() => setCompact(!compact)}
        >
          {compact ? "»" : "«"}
        </button>
        <nav className="desk-links" aria-label="Workspace">
          {destinations.map(([item, icon, label]) => (
            <button
              title={label}
              aria-label={label}
              key={item}
              aria-current={page === item ? "page" : undefined}
              onClick={() => {
                setPage(item);
                setNotice("");
              }}
            >
              <span aria-hidden="true">{icon}</span>
              <span>{label}</span>
            </button>
          ))}
          <button
            aria-label="Switch color theme"
            onClick={() => setDark(!dark)}
          >
            <span>◐</span>
            <span>{dark ? "Light mode" : "Dark mode"}</span>
          </button>
        </nav>
        <div className="profile">
          {user.avatar && <img src={user.avatar} alt="" />}
          <div>
            <strong>{user.name}</strong>
            <small>{user.email}</small>
          </div>
          <button onClick={() => action("/api/logout", "POST")}>Log out</button>
        </div>
      </header>
      <main>
        <div className="heading">
          <div>
            <h1>{destinations.find(([id]) => id === page)?.[2]}</h1>
          </div>
          <button className="primary" onClick={() => setCompose(true)}>
            ＋ Compose email
          </button>
        </div>
        {(notice || error) && (
          <p role={error ? "alert" : "status"}>{error || notice}</p>
        )}
        {page === "Queue board" && <QueueBoard />}
        {page !== "Integrations" && page !== "Queue board" && (
          <Workspace page={page} change={() => setVersion((v) => v + 1)} />
        )}
        {page === "Queue monitor" && <Monitor />}
        {page === "Messages" && (
          <Mailbox version={version} compose={() => setCompose(true)} />
        )}
        {page === "Integrations" && (
          <>
            <Services user={user} refresh={refresh} />
            <aside>
              <div>
                <strong>Slack notifications</strong>
                <small>
                  {user.slack
                    ? user.alerts_enabled
                      ? "Connected · Hourly alerts enabled"
                      : "Connected · Alerts muted"
                    : "Get notified when an hourly sending limit is reached."}
                </small>
              </div>
              {user.slack ? (
                <button onClick={() => action("/api/slack", "DELETE")}>
                  Disconnect Slack
                </button>
              ) : (
                <a className="button" href={account.authOrigin + "/auth/slack"}>
                  Connect Slack
                </a>
              )}
            </aside>
            <aside>
              <strong>Ethereal senders</strong>
              <div>
                {account.senders.map((s) => (
                  <small key={s.user}>
                    {s.name} · {s.user}
                  </small>
                ))}
              </div>
            </aside>
          </>
        )}
      </main>
      {compose && (
        <Compose
          account={account}
          close={() => setCompose(false)}
          done={(n) => {
            setCompose(false);
            setPage("Messages");
            setNotice(n + " emails scheduled.");
            setVersion((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
