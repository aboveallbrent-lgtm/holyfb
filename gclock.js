// server.js — group name locker, updated for current fca + event-driven
const fs = require('fs');
const express = require('express');
const login = require('@eryxenxdev/fca-v2');
const WebSocket = require('ws');

process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRASH HANDLER] Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[CRASH HANDLER] Uncaught Exception:', err.message);
});

const app = express();
const PORT = process.env.PORT || 20018;

let config = {
  running: false,
  api: null,
  pollTimer: null,
  lockedName: null,
  threadID: '',
  lastRenameAt: 0,
  renameCooldownMs: 15000,
};

let wss;

function serverLog(msg) {
  const d = new Date().toLocaleTimeString();
  console.log(`[${d}] [SERVER] ${msg}`);
}

function broadcast(obj) {
  if (!wss) return;
  wss.clients.forEach(c => {
    if (c.readyState === WebSocket.OPEN) {
      try { c.send(JSON.stringify(obj)); } catch (_) {}
    }
  });
}

function normalizeAuth(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;

  // try JSON first — appstate array or { appState: [...] }
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return { appState: parsed };
    if (parsed && Array.isArray(parsed.appState)) return { appState: parsed.appState };
    if (parsed && typeof parsed.Cookie === 'string') return { Cookie: parsed.Cookie };
    if (parsed && typeof parsed.cookie === 'string') return { Cookie: parsed.cookie };
    // object of name->value cookies
    if (parsed && typeof parsed === 'object') {
      const pairs = Object.entries(parsed)
        .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
        .map(([k, v]) => `${k}=${v}`);
      if (pairs.length) return { Cookie: pairs.join('; ') };
    }
  } catch (_) {}

  // raw cookie header string
  if (/c_user\s*=/.test(s) && /xs\s*=/.test(s)) return { Cookie: s };
  return null;
}

function setTitleSafe(api, threadID, name) {
  return new Promise((resolve) => {
    const now = Date.now();
    if (now - config.lastRenameAt < config.renameCooldownMs) {
      const wait = config.renameCooldownMs - (now - config.lastRenameAt);
      serverLog(`rename cooldown — waiting ${Math.ceil(wait / 1000)}s`);
      return setTimeout(() => setTitleSafe(api, threadID, name).then(resolve), wait);
    }
    api.setTitle(name, threadID, (err) => {
      if (err) {
        serverLog(`setTitle error: ${err.error || err}`);
        broadcast({ type: 'feedback', message: `❌ setTitle error: ${err.error || err}` });
        return resolve(false);
      }
      config.lastRenameAt = Date.now();
      serverLog(`locked back to "${name}"`);
      broadcast({ type: 'feedback', message: '✅ NAME LOCKED BACK' });
      resolve(true);
    });
  });
}

function startPolling(api, threadID) {
  if (config.pollTimer) clearInterval(config.pollTimer);
  const interval = 60000 + Math.floor(Math.random() * 15000); // 60–75s jitter
  config.pollTimer = setInterval(() => {
    if (!config.running || !config.lockedName) {
      clearInterval(config.pollTimer);
      config.pollTimer = null;
      return;
    }
    api.getThreadInfo(threadID, (err, info) => {
      if (err || !info) return;
      const current = info.threadName || info.name || '';
      if (current !== config.lockedName) {
        setTitleSafe(api, threadID, config.lockedName);
      }
    });
  }, interval);
  serverLog(`fallback poll every ~${Math.round(interval / 1000)}s`);
}

function startLocker(authRaw, threadID, lockedName) {
  if (config.running) {
    serverLog('already running');
    return;
  }
  const auth = normalizeAuth(authRaw);
  if (!auth) {
    broadcast({ type: 'feedback', message: '❌ invalid cookie/appstate format' });
    return;
  }

  config.running = true;
  config.threadID = String(threadID).trim();
  config.lockedName = String(lockedName).trim();
  broadcast({ type: 'status', running: true });

  login(auth, { listenEvents: true, autoReconnect: true }, async (err, api) => {
    if (err || !api) {
      config.running = false;
      broadcast({ type: 'status', running: false });
      broadcast({ type: 'feedback', message: `❌ LOGIN FAILED: ${err?.message || err}` });
      return;
    }

    config.api = api;
    serverLog('logged in');

    // set once
    await setTitleSafe(api, config.threadID, config.lockedName);

    // event-driven: catch name changes live
    api.listenMqtt((e, event) => {
      if (e) return;
      if (!event) return;
      if (event.type !== 'event') return;
      const logType = event.logMessageType || event.logMessageData?.logMessageType;
      if (logType !== 'log:thread-name') return;
      const tid = String(event.threadID || event.logMessageData?.threadKey?.threadFbId || '');
      if (tid !== config.threadID) return;
      const newName = event.logMessageData?.name || event.logMessageData?.threadName;
      if (newName && newName !== config.lockedName) {
        serverLog(`rename event → "${newName}", reverting`);
        setTitleSafe(api, config.threadID, config.lockedName);
      }
    });

    // slow fallback
    startPolling(api, config.threadID);
    broadcast({ type: 'feedback', message: '✅ LOCK ACTIVE — event listener + fallback poll' });
  });
}

/* ---------- minimal panel (same structure, updated copy) ---------- */
const htmlControlPanel = `
<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GROUP NAME LOCK</title>
<style>
*{box-sizing:border-box;font-family:Inter,system-ui,Arial,sans-serif}
html,body{height:100%;margin:0;background:#008000;color:#cfcfcf;display:flex;justify-content:center;align-items:center;padding:20px 0}
.container{max-width:460px;width:92%}
.panel{background:rgba(0,0,0,.85);border:3px solid #39ff14;padding:20px;border-radius:12px;box-shadow:0 0 20px #000,0 0 30px #39ff14}
h2{text-align:center;color:#ff9900;text-shadow:0 0 10px rgba(255,153,0,.6);margin:0 0 18px;font-size:23px;border-bottom:1px solid #222;padding-bottom:10px}
label{font-size:13px;color:#9ad8ff}
input,textarea{width:100%;padding:10px;border-radius:8px;border:2px solid #006400;background:rgba(6,20,40,.6);color:#dfefff;outline:none;resize:none}
input{height:42px}textarea{height:80px;line-height:1.2}
#start-btn{padding:12px;border-radius:8px;border:0;cursor:pointer;background:#0b7dda;color:white;font-weight:700;width:100%;font-size:16px;margin:12px 0 6px}
#start-btn:disabled{opacity:.5;cursor:not-allowed}
#feedback-message{text-align:center;padding:12px;border-radius:8px;font-weight:bold;display:none;font-size:14px}
.success{background:rgba(57,255,20,.2);color:#39ff14;border:1px solid #39ff14}
.error{background:rgba(255,0,0,.2);color:#ff3333;border:1px solid #ff3333}
</style></head><body>
<div class="container"><div class="panel">
<h2>🧡 GROUP NAME LOCKER 🧡</h2>
<div><label>1. appstate JSON or raw cookie</label><textarea id="cookie-paste" placeholder='[{"key":"c_user","value":"..."}] or c_user=...; xs=...'></textarea></div>
<div style="margin-top:10px"><label>2. Thread / Group ID</label><input id="thread-id" type="text" placeholder="threadID"></div>
<div style="margin-top:10px"><label>3. Locked name</label><input id="lock-name" type="text" placeholder="desired name"></div>
<button id="start-btn">Activate lock</button>
<div id="feedback-message"></div>
</div></div>
<script>
const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const socket = new WebSocket(proto + '//' + location.host);
const startBtn = document.getElementById('start-btn');
const fb = document.getElementById('feedback-message');
const cookiePaste = document.getElementById('cookie-paste');
const threadIdInput = document.getElementById('thread-id');
const lockNameInput = document.getElementById('lock-name');

function show(msg, type){ fb.textContent = msg; fb.className = type; fb.style.display='block'; }
function resetUI(){ startBtn.disabled=false; fb.style.display='none'; fb.className=''; }

socket.onopen = resetUI;
socket.onmessage = (ev) => {
  try { const d = JSON.parse(ev.data);
    if (d.type === 'feedback') show(d.message, d.message.includes('✅') ? 'success' : 'error');
    if (d.type === 'status') { startBtn.disabled = d.running; if (!d.running) resetUI(); }
  } catch(_) {}
};
socket.onclose = () => { show('🔴 disconnected', 'error'); startBtn.disabled = true; };

startBtn.addEventListener('click', () => {
  fb.style.display='none';
  if (!cookiePaste.value.trim()) return alert('paste cookies/appstate');
  if (!threadIdInput.value.trim()) return alert('thread id required');
  if (!lockNameInput.value.trim()) return alert('locked name required');
  startBtn.disabled = true;
  socket.send(JSON.stringify({
    type: 'start',
    cookieContent: cookiePaste.value.trim(),
    threadID: threadIdInput.value.trim(),
    lockedName: lockNameInput.value.trim()
  }));
});
</script></body></html>`;

app.get('/', (req, res) => res.send(htmlControlPanel));

const server = app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
wss = new WebSocket.Server({ server });

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'status', running: config.running }));
  ws.on('message', (raw) => {
    try {
      const d = JSON.parse(raw);
      if (d.type === 'start') startLocker(d.cookieContent, d.threadID, d.lockedName);
    } catch (e) { serverLog(`ws message error: ${e.message}`); }
  });
});
