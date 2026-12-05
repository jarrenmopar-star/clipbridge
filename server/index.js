// ClipBridge relay — clipboard bridge between Dustin's phone and the VM.
// Node stdlib only (no dependencies): nothing to install on Render or locally.
// Env: PORT (Render sets it), CLIPBRIDGE_TOKEN (required), CLIPBRIDGE_TTL_MS (default 24h).
'use strict';
const http = require('http');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8472', 10);
const TOKEN = process.env.CLIPBRIDGE_TOKEN || '';
const TTL_MS = parseInt(process.env.CLIPBRIDGE_TTL_MS || String(24 * 60 * 60 * 1000), 10);
const MAX_BYTES = 500 * 1024; // 500KB max payload
const MAX_TITLE = 200;

if (!TOKEN) {
  console.error('CLIPBRIDGE_TOKEN is required');
  process.exit(1);
}

// In-memory stores. Clips and inbox items both expire after TTL_MS.
const clips = new Map(); // id -> { id, title, text, createdAt }
const inbox = [];        // { id, text, createdAt }

function newId() {
  return crypto.randomBytes(8).toString('base64url').slice(0, 10);
}

function isExpired(item) {
  return Date.now() - item.createdAt > TTL_MS;
}

function sweep() {
  const now = Date.now();
  for (const [id, c] of clips) {
    if (now - c.createdAt > TTL_MS) clips.delete(id);
  }
  for (let i = inbox.length - 1; i >= 0; i--) {
    if (now - inbox[i].createdAt > TTL_MS) inbox.splice(i, 1);
  }
}
setInterval(sweep, 60 * 1000).unref();

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function relAge(ts) {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return s + 's ago';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// Token from: Authorization Bearer, ?t= query, or JSON body field `token`.
function requestToken(req, url, body) {
  const auth = req.headers['authorization'] || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  const q = url.searchParams.get('t');
  if (q) return q;
  if (body && typeof body.token === 'string') return body.token;
  return '';
}

function authorized(req, url, body) {
  const t = requestToken(req, url, body);
  return t !== '' && timingSafeEqual(t, TOKEN);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BYTES + 4096) {
        tooBig = true;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) {
        const err = new Error('payload too large');
        err.status = 413;
        reject(err);
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

function pageShell(title, bodyHtml) {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + escapeHtml(title) + ' — ClipBridge</title>' +
    '<style>body{font-family:system-ui,-apple-system,sans-serif;margin:0;padding:16px;background:#111;color:#eee;max-width:720px}' +
    'a{color:#7db4ff}button{font-size:18px;padding:12px 18px;border:0;border-radius:10px;background:#2563eb;color:#fff;cursor:pointer}' +
    'button.big{font-size:22px;padding:18px 28px;width:100%;margin:12px 0}' +
    'textarea{width:100%;min-height:220px;font-size:15px;background:#1c1c1c;color:#eee;border:1px solid #444;border-radius:8px;padding:10px;box-sizing:border-box}' +
    '.meta{color:#aaa;font-size:14px;margin:8px 0}.ok{color:#4ade80;font-weight:700}' +
    '.clip{border:1px solid #333;border-radius:10px;padding:12px;margin:10px 0;background:#1a1a1a}' +
    '.clip b{font-size:16px}.small{font-size:14px}</style></head><body>' + bodyHtml +
    '<script>' +
    // Remember ?t= once so later pages (raw link, delete) can reuse it.
    '(function(){var p=new URLSearchParams(location.search);var t=p.get("t");' +
    'if(t){try{localStorage.setItem("cb_token",t)}catch(e){}}' +
    'var stored=null;try{stored=localStorage.getItem("cb_token")}catch(e){}' +
    'var raw=document.getElementById("rawlink");' +
    'if(raw&&(t||stored)){raw.href=raw.getAttribute("data-href")+"?t="+encodeURIComponent(t||stored);}' +
    'window.cbToken=function(){return t||stored||"";};})();' +
    '</script></body></html>';
}

function copyPage(clip) {
  const body =
    '<h1>' + escapeHtml(clip.title) + '</h1>' +
    '<div class="meta">' + clip.text.length.toLocaleString() + ' characters &middot; ' +
    relAge(clip.createdAt) + '</div>' +
    '<button class="big" id="copybtn">COPY TO CLIPBOARD</button>' +
    '<div id="status" class="meta"></div>' +
    '<textarea id="t" readonly>' + escapeHtml(clip.text) + '</textarea>' +
    '<p class="small"><a id="rawlink" data-href="/c/' + clip.id + '/raw" href="/c/' +
    clip.id + '/raw">Raw text view</a> &middot; <a href="/">All clips</a></p>' +
    '<script>' +
    'document.getElementById("copybtn").addEventListener("click",async function(){' +
    'var ta=document.getElementById("t");var st=document.getElementById("status");' +
    'try{await navigator.clipboard.writeText(ta.value);st.innerHTML="<span class=\\"ok\\">Copied. Now switch apps and long-press paste.</span>";return;}' +
    'catch(e){}' +
    'try{ta.focus();ta.select();document.execCommand("copy");' +
    'st.innerHTML="<span class=\\"ok\\">Copied. Now switch apps and long-press paste.</span>";}' +
    'catch(e2){st.textContent="Copy failed — long-press the text below and choose Copy.";}' +
    '});</script>';
  return pageShell(clip.title, body);
}

function listPage() {
  const items = [...clips.values()]
    .filter((c) => !isExpired(c))
    .sort((a, b) => b.createdAt - a.createdAt);
  let rows = '';
  if (items.length === 0) {
    rows = '<p>No clips yet. Push one from the VM with <code>clipbridge push &lt;file&gt;</code>.</p>';
  } else {
    for (const c of items) {
      rows += '<div class="clip"><b>' + escapeHtml(c.title) + '</b>' +
        '<div class="meta">' + c.text.length.toLocaleString() + ' chars &middot; ' +
        relAge(c.createdAt) + '</div>' +
        '<p><a href="/c/' + c.id + '">Open &amp; copy</a> &middot; ' +
        '<a href="#" onclick="return delClip(\'' + c.id + '\')">Delete</a></p></div>';
    }
  }
  const body =
    '<h1>ClipBridge</h1>' +
    '<p><a href="/send">Send text from this phone to the VM</a></p>' +
    rows +
    '<script>async function delClip(id){' +
    'var t=window.cbToken();' +
    'var r=await fetch("/api/clips/"+id,{method:"DELETE",headers:t?{"Authorization":"Bearer "+t}:{}});' +
    'if(r.ok){location.reload();}else{alert("Delete failed: "+r.status);}return false;}</script>';
  return pageShell('ClipBridge', body);
}

function sendPage() {
  const body =
    '<h1>Send to the VM</h1>' +
    '<p class="meta">Paste text here and it lands in the VM inbox. Pull it with <code>clipbridge pull</code>.</p>' +
    '<textarea id="t" placeholder="Paste text here..."></textarea>' +
    '<button class="big" id="sendbtn">SEND TO VM</button>' +
    '<div id="status" class="meta"></div>' +
    '<p class="small"><a href="/">All clips</a></p>' +
    '<script>document.getElementById("sendbtn").addEventListener("click",async function(){' +
    'var ta=document.getElementById("t");var st=document.getElementById("status");' +
    'var t=window.cbToken();' +
    'var r=await fetch("/api/inbox",{method:"POST",headers:{"Content-Type":"application/json",' +
    '"Authorization":"Bearer "+t},body:JSON.stringify({text:ta.value})});' +
    'if(r.ok){st.innerHTML="<span class=\\"ok\\">Sent to the VM.</span>";ta.value="";}' +
    'else{st.textContent="Send failed: "+r.status;}' +
    '});</script>';
  return pageShell('Send to VM', body);
}

function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers.host || ('127.0.0.1:' + PORT);
  return proto + '://' + host;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;

    // Health — no auth.
    if (req.method === 'GET' && path === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    // Parse JSON body for POST routes.
    let body = null;
    if (req.method === 'POST') {
      const raw = await readBody(req);
      if (raw.trim() !== '') {
        try {
          body = JSON.parse(raw);
        } catch (e) {
          sendJson(res, 400, { error: 'invalid JSON' });
          return;
        }
      } else {
        body = {};
      }
    }

    // Create a clip (VM -> phone).
    if (req.method === 'POST' && path === '/api/clips') {
      if (!authorized(req, url, body)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const text = typeof body.text === 'string' ? body.text : '';
      if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
        sendJson(res, 413, { error: 'payload exceeds 500KB' });
        return;
      }
      if (text.length === 0) {
        sendJson(res, 400, { error: 'text is required' });
        return;
      }
      const title = typeof body.title === 'string' && body.title.trim() !== ''
        ? body.title.trim().slice(0, MAX_TITLE)
        : 'Untitled clip';
      const id = newId();
      clips.set(id, { id, title, text, createdAt: Date.now() });
      const t = requestToken(req, url, body);
      sendJson(res, 200, { id, url: baseUrl(req) + '/c/' + id + '?t=' + encodeURIComponent(t) });
      return;
    }

    // List clips (JSON, for the VM CLI).
    if (req.method === 'GET' && path === '/api/clips') {
      if (!authorized(req, url, null)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const list = [...clips.values()]
        .filter((c) => !isExpired(c))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((c) => ({ id: c.id, title: c.title, size: c.text.length, createdAt: c.createdAt }));
      sendJson(res, 200, { clips: list });
      return;
    }

    // Delete a clip.
    if (req.method === 'DELETE' && path.startsWith('/api/clips/')) {
      if (!authorized(req, url, null)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const id = path.slice('/api/clips/'.length);
      if (!clips.has(id)) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      clips.delete(id);
      sendJson(res, 200, { ok: true });
      return;
    }

    // Phone -> VM inbox: send.
    if (req.method === 'POST' && path === '/api/inbox') {
      if (!authorized(req, url, body)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const text = typeof body.text === 'string' ? body.text : '';
      if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
        sendJson(res, 413, { error: 'payload exceeds 500KB' });
        return;
      }
      if (text.length === 0) {
        sendJson(res, 400, { error: 'text is required' });
        return;
      }
      const item = { id: newId(), text, createdAt: Date.now() };
      inbox.push(item);
      sendJson(res, 200, { id: item.id });
      return;
    }

    // VM pulls inbox items.
    if (req.method === 'GET' && path === '/api/inbox') {
      if (!authorized(req, url, null)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const sinceRaw = url.searchParams.get('since') || '0';
      let since = parseInt(sinceRaw, 10);
      if (Number.isNaN(since)) {
        const d = Date.parse(sinceRaw);
        since = Number.isNaN(d) ? 0 : d;
      }
      const items = inbox
        .filter((i) => !isExpired(i) && i.createdAt > since)
        .map((i) => ({ id: i.id, text: i.text, createdAt: i.createdAt }));
      sendJson(res, 200, { items });
      return;
    }

    // Copy page for one clip.
    if (req.method === 'GET' && path.startsWith('/c/') && path.endsWith('/raw')) {
      if (!authorized(req, url, null)) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized');
        return;
      }
      const id = path.slice(3, -4);
      const clip = clips.get(id);
      if (!clip || isExpired(clip)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Clip not found or expired');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(clip.text);
      return;
    }

    if (req.method === 'GET' && path.startsWith('/c/')) {
      if (!authorized(req, url, null)) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized — open the clip link with its token, or add ?t=<token>.');
        return;
      }
      const id = path.slice(3).split('/')[0];
      const clip = clips.get(id);
      if (!clip || isExpired(clip)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Clip not found or expired');
        return;
      }
      sendHtml(res, 200, copyPage(clip));
      return;
    }

    // Send-to-VM page.
    if (req.method === 'GET' && path === '/send') {
      if (!authorized(req, url, null)) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized — open with ?t=<token>.');
        return;
      }
      sendHtml(res, 200, sendPage());
      return;
    }

    // List page.
    if (req.method === 'GET' && path === '/') {
      if (!authorized(req, url, null)) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized — open with ?t=<token>.');
        return;
      }
      sendHtml(res, 200, listPage());
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    if (err && err.status === 413) {
      sendJson(res, 413, { error: 'payload too large' });
      return;
    }
    console.error(err);
    try {
      sendJson(res, 500, { error: 'internal error' });
    } catch (e) { /* socket already closed */ }
  }
});

server.listen(PORT, () => {
  console.log('ClipBridge listening on :' + PORT + ' (TTL ' + Math.round(TTL_MS / 3600000) + 'h)');
});
