# ClipBridge — Render deploy steps

Host: Render free tier ($0, no card). The deploy itself goes through browser
tasks (this doc is the runbook for that step).

## 1. Create the repo

- GitHub repo name: `clipbridge` (public).
- Contents of the repo = everything in `~/workspace/clipbridge/`:
  `server/`, `render.yaml`, `.gitignore`, `README.md`, `DEPLOY.md`.
- Do NOT include `config` (it holds the token) or `.last-pull` in the repo.

## 2. Create the Render service

- Render dashboard → New → Web Service → connect the `clipbridge` repo.
- Render detects `render.yaml` (blueprint) — or create manually with:
  - Runtime: Node
  - Plan: Free
  - Build command: `npm install`
  - Start command: `node index.js`
  - Root directory: `server`
  - Health check path: `/health`
- Environment variable: `CLIPBRIDGE_TOKEN` = the 43-char token from
  `~/workspace/clipbridge/config` (the value after `TOKEN=`). Set it in the
  Render dashboard, never in code or in the repo.

## 3. Wire the VM CLI

Once the service is live, its public URL looks like:

```
https://clipbridge.onrender.com
```

Set it in the VM config (leave the token line untouched):

```bash
# in ~/workspace/clipbridge/config
RELAY_URL=https://clipbridge.onrender.com
```

## 4. Verify the live relay

```bash
curl -s https://clipbridge.onrender.com/health
# expect: {"ok":true}
~/workspace/bin/clipbridge push ~/workspace/clipboard/test-60k.gs
# expect: a https://clipbridge.onrender.com/c/<id>?t=... URL
```

Then open that URL in Chrome on the phone, tap COPY TO CLIPBOARD, and
long-press paste in the target app.

## Notes

- Render free web services sleep after inactivity; the first request after a
  sleep takes ~30–60s to wake. That is fine for on-demand paste jobs.
- If the service is ever rebuilt from a fresh repo push, `CLIPBRIDGE_TOKEN`
  must be set again in the dashboard (it is not stored in the repo).
- To rotate the token: generate a new one, set it in the Render dashboard,
  restart the service, and update `~/workspace/clipbridge/config`.
