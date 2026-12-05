# ClipBridge

Clipboard bridge between Dustin's Pixel 10a phone and this VM. Fixes the
long-press-paste block: the cloud browser blocks Ctrl+V and the phone's
in-app browser can't long-press-paste, so a large file (e.g. a 60KB Code.gs)
couldn't get into a phone editor.

## How it works

1. VM pushes text to the relay: `clipbridge push <file>` prints a short URL.
2. Open that URL in **Chrome on the phone** (not the in-app browser) and tap
   **COPY TO CLIPBOARD**. The token rides in the URL once (`?t=`) and the
   page stores it in localStorage.
3. Switch to the target app (e.g. the Apps Script editor) and long-press paste.
4. Reverse direction: open the relay's `/send` page on the phone, paste text,
   tap SEND TO VM; on the VM run `clipbridge pull` to fetch it into
   `~/workspace/clipboard/inbox/`.

## Files

- `server/index.js` — the relay (Node stdlib only, no dependencies).
  Endpoints: `POST /api/clips`, `GET /c/:id` (copy page), `GET /c/:id/raw`,
  `GET /` (list), `POST /api/inbox`, `GET /api/inbox?since=`,
  `DELETE /api/clips/:id`, `GET /health`.
- `server/package.json` — `start: node index.js`, Node >= 20.
- `render.yaml` — Render blueprint: one free Node web service.
- `config` — VM config (`RELAY_URL`, `TOKEN`), chmod 600. Never share the token.
- `../bin/clipbridge` — VM CLI: `push <file> [--title]`, `pull`, `list`.

## Rules

- Max payload 500KB. Clips and inbox items expire after 24h (server-side).
- Auth: `Authorization: Bearer <token>`, `?t=<token>`, or JSON body `token`.
  No token → 401.
- The server reads the token from env var `CLIPBRIDGE_TOKEN`. The CLI reads
  it from `config` (or `CLIPBRIDGE_TOKEN` env). Never print it.

## Run locally

```bash
export CLIPBRIDGE_TOKEN="$(grep '^TOKEN=' ~/workspace/clipbridge/config | cut -d= -f2)"
node ~/workspace/clipbridge/server/index.js   # listens on :8472
CLIPBRIDGE_RELAY_URL=http://127.0.0.1:8472 ~/workspace/bin/clipbridge list
```

See DEPLOY.md for the Render deploy steps.
