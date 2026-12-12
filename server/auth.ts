import { createHash, randomBytes } from "node:crypto";
import express from "express";
import { db, env, senders, cap, gap } from "./core";
import { encrypt } from "./secrets";
import { HttpError, route } from "./http";

export const origin = new URL(env.APP_URL || "http://localhost:5173").origin;
const cookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: origin.startsWith("https:"),
  path: "/",
};
const cookie = (r: express.Request, k: string) =>
  r.headers.cookie
    ?.split(/;\s*/)
    .find((v) => v.startsWith(k + "="))
    ?.slice(k.length + 1) || "";
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export async function session(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  try {
    const token = cookie(req, "session");
    if (token) {
      const {
        rows: [user],
      } = await db.query(
        "SELECT u.id,u.name,u.email,u.avatar,u.alerts_enabled,u.slack_hook IS NOT NULL AS slack FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=$1 AND s.expires>now()",
        [hash(token)],
      );
      res.locals.user = user;
    }
    next();
  } catch (e) {
    next(e);
  }
}
export const account = express.Router();
const providers = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
  },
  slack: {
    authorize: "https://slack.com/oauth/v2/authorize",
    token: "https://slack.com/api/oauth.v2.access",
    scope: "incoming-webhook",
  },
};
for (const [name, p] of Object.entries(providers)) {
  const callback = origin + "/auth/" + name + "/callback";
  account.get(
    "/auth/" + name,
    route(async (req, res) => {
      if (name === "slack" && !res.locals.user)
        throw new HttpError(401, "Sign in first");
      const id = env[name.toUpperCase() + "_CLIENT_ID"];
      if (!id || !env[name.toUpperCase() + "_CLIENT_SECRET"])
        throw new HttpError(503, name + " OAuth needs configuration");
      const state = randomBytes(32).toString("hex");
      res.cookie("state_" + name, state, { ...cookieOptions, maxAge: 600000 });
      const params = new URLSearchParams({
        client_id: id,
        redirect_uri: callback,
        response_type: "code",
        scope: p.scope,
        state,
      });
      res.redirect(p.authorize + "?" + params);
    }),
  );
  account.get(
    "/auth/" + name + "/callback",
    route(async (req, res) => {
      const state = cookie(req, "state_" + name);
      res.clearCookie("state_" + name, cookieOptions);
      if (
        !state ||
        req.query.state !== state ||
        typeof req.query.code !== "string"
      )
        throw new HttpError(
          400,
          "Authorization cancelled or expired. Return to the dashboard and try again.",
        );
      if (name === "slack" && !res.locals.user)
        throw new HttpError(401, "Sign in first");
      const response = await fetch(p.token, {
        method: "POST",
        body: new URLSearchParams({
          code: req.query.code,
          grant_type: "authorization_code",
          client_id: env[name.toUpperCase() + "_CLIENT_ID"]!,
          client_secret: env[name.toUpperCase() + "_CLIENT_SECRET"]!,
          redirect_uri: callback,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const token = await response.json();
      if (!response.ok || token.error)
        throw new HttpError(502, "Provider declined authorization");
      if (name === "google") {
        const profile = await fetch(
          "https://openidconnect.googleapis.com/v1/userinfo",
          {
            headers: { Authorization: "Bearer " + token.access_token },
            signal: AbortSignal.timeout(10000),
          },
        );
        const u = await profile.json();
        if (!profile.ok || !u.email_verified || !u.sub)
          throw new HttpError(403, "A verified Google email is required");
        await db.query(
          "INSERT INTO users(id,name,email,avatar) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,avatar=excluded.avatar",
          [u.sub, u.name || u.email, u.email, u.picture],
        );
        const sid = randomBytes(32).toString("hex");
        await db.query(
          "INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",
          [hash(sid), u.sub],
        );
        res.cookie("session", sid, { ...cookieOptions, maxAge: 7 * 86400000 });
      } else {
        const hook = token.incoming_webhook?.url;
        if (
          !token.ok ||
          typeof hook !== "string" ||
          !hook.startsWith("https://hooks.slack.com/services/")
        )
          throw new HttpError(502, "Slack did not grant a channel webhook");
        await db.query("UPDATE users SET slack_hook=$2 WHERE id=$1", [
          res.locals.user.id,
          encrypt(hook),
        ]);
      }
      res.redirect("/");
    }),
  );
}
account.post(
  "/api/logout",
  route(async (req, res) => {
    await db.query("DELETE FROM sessions WHERE digest=$1", [
      hash(cookie(req, "session")),
    ]);
    res.clearCookie("session", cookieOptions).sendStatus(204);
  }),
);
account.get(
  "/api/me",
  route(async (req, res) => {
    res.json({
      authOrigin: origin,
      user: res.locals.user || null,
      senders: res.locals.user
        ? senders.map(({ name, user }) => ({ name, user }))
        : [],
      cap,
      gap,
      admin:
        !!res.locals.user && res.locals.user.email === env.QUEUE_ADMIN_EMAIL,
    });
  }),
);
account.delete(
  "/api/slack",
  route(async (req, res) => {
    if (!res.locals.user) throw new HttpError(401, "Sign in first");
    await db.query("UPDATE users SET slack_hook=NULL WHERE id=$1", [
      res.locals.user.id,
    ]);
    res.sendStatus(204);
  }),
);
