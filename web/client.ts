export interface Account {
  authOrigin: string;
  user: {
    name: string;
    email: string;
    avatar?: string;
    alerts_enabled: boolean;
    slack: boolean;
  } | null;
  senders: { name: string; user: string }[];
  cap: number;
  gap: number;
  admin: boolean;
}
export interface Email {
  id: string;
  recipient: string;
  subject: string;
  due: string;
  finished: string | null;
  status: "paused" | "scheduled" | "sending" | "sent" | "failed";
  detail: string | null;
  preview: string | null;
}
export async function api<T>(url: string, opts?: RequestInit): Promise<T> {
  const response = await fetch(url, opts);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(error.error || "Request failed. Please try again.");
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
export function parseLeads(text: string) {
  return [
    ...new Set(
      text
        .split(/[,;"\s]+/)
        .map((v) => v.toLowerCase())
        .filter((v) => /^[^\s@,<>]+@[^\s@,<>]+\.[a-z]{2,}$/i.test(v)),
    ),
  ];
}
