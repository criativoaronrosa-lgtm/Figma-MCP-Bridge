import http from 'http';
import { randomUUID } from 'crypto';

const PORT = parseInt(process.env.BRIDGE_PORT || '4567', 10);
const MAX_BODY_SIZE = 512 * 1024; // 512 KB
const MAX_CODE_LENGTH = 100_000;  // 100k chars
const pendingCommands = [];
const resultResolvers = new Map();

// The polling waiter holds the current long-poll /command response
let pollRes = null;
let pollTimer = null;

const httpServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  let body = '';
  let bodySize = 0;
  req.on('data', chunk => {
    bodySize += chunk.length;
    if (bodySize > MAX_BODY_SIZE) {
      res.writeHead(413);
      res.end('Payload too large');
      req.destroy();
      return;
    }
    body += chunk;
  });
  req.on('end', () => handleRoute(req, res, body));
});

function handleRoute(req, res, body) {
  const { method, url } = req;

  // POST /run — CLI submits command and waits for result
  if (url === '/run' && method === 'POST') {
    handleRun(res, body);
    return;
  }

  // POST /register
  if (url === '/register' && method === 'POST') {
    console.error('[server] Plugin registered');
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // GET /command — Figma polls for commands (long-poll)
  if (url === '/command' && method === 'GET') {
    handleCommandPoll(res);
    return;
  }

  // POST /result — Figma posts results
  if (url === '/result' && method === 'POST') {
    handleResult(res, body);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
}

function handleRun(res, body) {
  try {
    const parsed = JSON.parse(body);
    const code = parsed.command;

    if (typeof code !== 'string') {
      res.writeHead(400);
      res.end('Invalid request: "command" must be a string');
      return;
    }
    if (code.length > MAX_CODE_LENGTH) {
      res.writeHead(400);
      res.end(`Invalid request: "command" exceeds ${MAX_CODE_LENGTH} characters`);
      return;
    }

    const id = randomUUID();

    // Register resolver FIRST
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        resultResolvers.delete(id);
        reject(new Error('Timed out after 60s'));
      }, 60000);
      resultResolvers.set(id, { resolve, reject, timer });
    });

    // Push command, deliver if there's a waiting poll
    pendingCommands.push({ type: 'request', id, command: code });
    flushCommandQueue();

    // Wait for result
    promise.then(
      response => {
        const text = typeof response === 'string' ? response :
          (response !== undefined && response !== null) ? JSON.stringify(response, null, 2) : '(no return value)';
        res.end(text);
      },
      err => {
        res.end(`error: ${err.message}`);
      }
    );
  } catch (e) {
    res.writeHead(400);
    res.end(e.message);
  }
}

function handleCommandPoll(res) {
  // If there are pending commands, send immediately
  if (pendingCommands.length > 0) {
    const cmd = pendingCommands.shift();
    console.error(`[server] Command ${cmd.id.substring(0,8)} -> Figma`);
    res.end(JSON.stringify(cmd));
    return;
  }

  // Otherwise, set up long-poll (30s)
  if (pollRes) {
    // Shouldn't happen, but guard
    pollRes.end(JSON.stringify({}));
    clearTimeout(pollTimer);
  }
  pollRes = res;
  pollTimer = setTimeout(() => {
    pollRes = null;
    pollTimer = null;
    res.end(JSON.stringify({}));
  }, 30000);
}

// Wake up any waiting long-poll to deliver commands
function flushCommandQueue() {
  if (pollRes && pendingCommands.length > 0) {
    const cmd = pendingCommands.shift();
    console.error(`[server] Command ${cmd.id.substring(0,8)} -> Figma (flushed)`);
    pollRes.end(JSON.stringify(cmd));
    pollRes = null;
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function handleResult(res, body) {
  try {
    const msg = JSON.parse(body);
    if (msg.id) {
      const label = msg.success ? 'OK' : 'ERR: ' + (msg.error || '');
      console.error(`[server] Result ${msg.id.substring(0,8)}... [${label}]`);
      const entry = resultResolvers.get(msg.id);
      if (entry) {
        resultResolvers.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.success) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'Unknown error'));
      } else {
        console.error(`[server] No resolver for ${msg.id.substring(0,8)}... (expired)`);
      }
    }
    res.end(JSON.stringify({ ok: true }));
  } catch (e) {
    console.error('[server] Parse error:', e.message);
    res.writeHead(400);
    res.end(e.message);
  }
}

httpServer.listen(PORT, '127.0.0.1', () => {
  console.error(`[server] Listening on http://127.0.0.1:${PORT}`);
  console.error('[server] Waiting for Figma plugin...');
});

function shutdown() {
  console.error('[server] Shutting down...');
  // Reject all pending resolvers
  for (const [id, entry] of resultResolvers) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Server shutting down'));
    resultResolvers.delete(id);
  }
  if (pollRes) {
    pollRes.end(JSON.stringify({}));
    pollRes = null;
    clearTimeout(pollTimer);
  }
  httpServer.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
