import { useEffect, useRef, useState } from "react";
import { api, type Account } from "./client";
import { readLeads } from "./leads";
import { personalize } from "../shared/message";
export function Compose({
  account,
  close,
  done,
}: {
  account: Account;
  close: () => void;
  done: (n: number) => void;
}) {
  const [report, setReport] = useState(() => readLeads(""));
  const [step, setStep] = useState(0);
  const stages = [
    "Write message",
    "Import recipients",
    "Set timing",
    "Confirm",
  ];
  const [estimate, setEstimate] = useState<{
    windows: number;
    first: { first: number; count: number };
    last: number;
  }>();
  const [preview, setPreview] = useState<{
    subject: string;
    body: string;
    start: string;
    sender: string;
    delayMs: number;
    hourly: number;
  }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const current = preview ? 3 : step;
  const [leads, setLeads] = useState<string[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [reading, setReading] = useState(false);
  const last = useRef({ payload: "", key: "" });
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || reading) return;
    if (step === 0) {
      setStep(1);
      return;
    }
    if (!leads.length) {
      setError("Upload at least one valid email address.");
      return;
    }
    if (step === 1) {
      setStep(2);
      return;
    }
    const fields = new FormData(event.currentTarget);
    const data = {
      title: fields.get("title"),
      names: report.names,
      sender: fields.get("sender"),
      subject: fields.get("subject"),
      body: fields.get("body"),
      recipients: leads,
      start: new Date(String(fields.get("start"))).toISOString(),
      delayMs: Math.round(Number(fields.get("delay")) * 1000),
      hourly: Number(fields.get("hourly")),
    };
    const payload = JSON.stringify(data);
    if (!preview) {
      setBusy(true);
      try {
        setEstimate(
          await api("/api/forecast", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
          }),
        );
      } catch (e) {
        setError((e as Error).message);
        return;
      } finally {
        setBusy(false);
      }
      setError("");
      setPreview({
        ...data,
        sender: String(data.sender),
        subject: String(data.subject),
        body: String(data.body),
      });
      return;
    }
    if (payload !== last.current.payload)
      last.current = { payload, key: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      const result = await api<{ count: number }>("/api/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": last.current.key,
        },
        body: payload,
      });
      done(result.count);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      aria-labelledby="compose-title"
    >
      <form onSubmit={submit}>
        <div className="flex items-center justify-between">
          <h2 id="compose-title">{stages[current]}</h2>
          <button
            type="button"
            disabled={busy}
            onClick={close}
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <ol className="stages" aria-label="Campaign setup">
          {stages.map((label, i) => (
            <li key={label} aria-current={i === current ? "step" : undefined}>
              {i + 1}. {label}
            </li>
          ))}
        </ol>
        <fieldset hidden={current !== 0} disabled={busy}>
          <label>
            Campaign name
            <input autoFocus required maxLength={120} name="title" />
          </label>
          <label>
            Sender
            <select name="sender">
              {account.senders.map((s) => (
                <option key={s.user} value={s.user}>
                  {s.name} · {s.user}
                </option>
              ))}
            </select>
          </label>
          <label>
            Subject
            <input name="subject" required maxLength={300} />
          </label>
          <label>
            Message
            <small>
              Use {"{{name}}"} with a name,email CSV. Missing names use “there”.
            </small>
            <textarea name="body" rows={4} required maxLength={50000} />
          </label>
        </fieldset>
        <fieldset hidden={current !== 1} disabled={busy}>
          <label>
            Upload CSV or text file
            <input
              type="file"
              disabled={reading}
              accept=".csv,.txt,text/plain,text/csv"
              required={step === 1}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                setLeads([]);
                setReport(readLeads(""));
                setError("");
                if (!file) return;
                if (file.size > 2_000_000) {
                  setError("Choose a CSV or text file under 2 MB.");
                  return;
                }
                setReading(true);
                try {
                  const result = readLeads(await file.text());
                  setReport(result);
                  setLeads(Object.keys(result.names));
                } catch {
                  setError("Could not read that file.");
                } finally {
                  setReading(false);
                }
              }}
            />
          </label>
          <small>
            {reading
              ? "Reading file…"
              : leads.length +
                " unique · " +
                report.duplicates +
                " duplicates · " +
                report.invalid +
                " invalid"}
          </small>
          {leads.slice(0, 4).map((address) => (
            <p key={address}>{address}</p>
          ))}
        </fieldset>
        <fieldset hidden={current !== 2} disabled={busy}>
          <label>
            Start time (local)
            <input type="datetime-local" name="start" required={step === 2} />
          </label>
          <div className="pair">
            <label>
              Delay (seconds)
              <input
                type="number"
                name="delay"
                step=".001"
                min={account.gap / 1000}
                max={86400}
                defaultValue={account.gap / 1000}
                required
              />
            </label>
            <label>
              Emails per hour
              <input
                type="number"
                name="hourly"
                min={1}
                max={account.cap}
                defaultValue={account.cap}
                required
              />
            </label>
          </div>
        </fieldset>
        {preview && (
          <article className="report">
            <small>From {preview.sender}</small>
            <p>
              {leads.length} recipients ·{" "}
              {new Date(preview.start).toLocaleString()}
            </p>
            <p>
              {preview.delayMs / 1000}s apart · {preview.hourly} per hour
            </p>
            <hr />
            {estimate && (
              <section className="forecast">
                <strong>Estimated send schedule</strong>
                <p>
                  {estimate.first.count} of {leads.length} in the first hourly
                  window · {estimate.windows} windows total
                </p>
                <small>
                  First send · {new Date(estimate.first.first).toLocaleString()}
                </small>
                <small>
                  Last send · {new Date(estimate.last).toLocaleString()}
                </small>
                <small>
                  Other campaigns may use available slots before delivery.
                </small>
              </section>
            )}
            <small>Preview for {leads[0]}</small>
            <strong>
              {personalize(preview.subject, report.names[leads[0]])}
            </strong>
            <p className="whitespace-pre-wrap">
              {personalize(preview.body, report.names[leads[0]])}
            </p>
          </article>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError("");
              if (preview) setPreview(undefined);
              else if (step) setStep(step - 1);
              else close();
            }}
          >
            {current ? "Back" : "Cancel"}
          </button>
          <button className="primary" disabled={busy || reading}>
            {busy
              ? preview
                ? "Scheduling…"
                : "Checking schedule…"
              : preview
                ? "Schedule emails"
                : step === 2
                  ? "Preview schedule"
                  : "Continue"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
