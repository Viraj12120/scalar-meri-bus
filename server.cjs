const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { createBoarding } = require('./boarding.cjs');
const { createTransit, loadTransit } = require('./transit.cjs');
const fs = require('node:fs');
const { extname, join, resolve, sep } = require('node:path');

const files = {
  '/': ['text/html; charset=utf-8', 'dist/index.html'],
  '/microphone.js': ['text/javascript; charset=utf-8', 'public/microphone.js']
};
const assetTypes = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
};
function voiceWorker() {
  const { spawn } = require('node:child_process');
  const { createInterface } = require('node:readline');
  let port;
  // Start from a local model directory so runtime never contacts a model registry.
  const python = process.env.MERI_VOICE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const child = spawn(python, ['-u', join(__dirname, 'voice_service.py'), '--models',
    process.env.MERI_VOICE_MODELS || join(__dirname, 'models')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit']
  });
  createInterface({ input: child.stdout }).on('line', line => {
    const ready = /^VOICE_PORT=(\d+)$/.exec(line);
    if (ready) {
      port = Number(ready[1]);
      console.log('Local Whisper and Kokoro models ready');
    } else {
      console.warn(line);
    }
  });
  child.on('error', error => console.warn('Local voice unavailable:', error.message));
  child.on('exit', code => {
    port = undefined;
    if (code) console.warn('Local voice stopped. Keyboard controls are available.');
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      child.kill();
      process.exit(0);
    });
  }
  process.once('exit', () => child.kill());
  return () => port;
}

async function handleVoice(req, res, url, getVoicePort) {
  const port = getVoicePort();
  const json = (status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  };
  if (req.method === 'GET' && url.pathname === '/voice/status') return json(200, { ready: Boolean(port) });
  if (req.method !== 'POST' || !['/voice/transcribe', '/voice/speak'].includes(url.pathname)) {
    return json(404, { error: 'Voice action not found.' });
  }
  if (!port) return json(503, { error: 'Local voice is still loading or unavailable.' });
  if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) {
    return json(403, { error: 'Use the Meri Bus page to access its local voice service.' });
  }

  const limit = url.pathname === '/voice/transcribe' ? 260000 : 4096;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return json(413, { error: 'Voice input is too large.' });
    chunks.push(chunk);
  }
  try {
    const reply = await fetch('http://127.0.0.1:' + port + url.pathname + url.search, {
      method: 'POST', headers: { 'Content-Type': req.headers['content-type'] || 'application/octet-stream' },
      body: Buffer.concat(chunks), signal: AbortSignal.timeout(25000)
    });
    const bytes = Buffer.from(await reply.arrayBuffer());
    res.writeHead(reply.status, { 'Content-Type': reply.headers.get('Content-Type') });
    res.end(bytes);
  } catch {
    json(503, { error: 'Local voice service could not finish. Use the keyboard controls or try again.' });
  }
}

function createServer(getVoicePort = () => undefined, transit = createTransit(), crewCode = randomBytes(4).toString('hex')) {
  const handleTransit = createBoarding(transit, crewCode);
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };

    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (path.startsWith('/voice/')) return await handleVoice(req, res, url, getVoicePort);
      if (req.method === 'GET' && Object.hasOwn(files, path)) {
        const [contentType, file] = files[path];
        const content = await fs.promises.readFile(join(__dirname, file));
        res.writeHead(200, { 'Content-Type': contentType });
        return res.end(content);
      }
      if (req.method === 'GET' && path.startsWith('/assets/')) {
        const assetRoot = resolve(__dirname, 'dist', 'assets');
        const file = resolve(assetRoot, decodeURIComponent(path.slice('/assets/'.length)));
        if (file !== assetRoot && !file.startsWith(assetRoot + sep)) return json(404, { error: 'Asset not found.' });
        const content = await fs.promises.readFile(file);
        res.writeHead(200, { 'Content-Type': assetTypes[extname(file)] || 'application/octet-stream' });
        return res.end(content);
      }

      let action = {};
      if (req.method === 'POST') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 4096) return json(413, { error: 'Request is too large.' });
        }
        if (body) action = JSON.parse(body);
        if (!action || Array.isArray(action) || typeof action !== 'object') {
          return json(400, { error: 'Expected an action object.' });
        }
      }
      return handleTransit(req, url, action, json);
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      if (error instanceof SyntaxError) return json(400, { error: 'Invalid JSON.' });
      console.error(error);
      json(500, { error: 'Meri Bus could not complete that action.' });
    }
  });
}

// A separate loopback-only listener keeps the active code off the LAN-facing app.
function createCrewCodeServer(code, appPort, codePort) {
  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  const appOrigins = localHosts.map(host => 'http://' + host + ':' + appPort);
  const codeHosts = localHosts.map(host => host + ':' + codePort);
  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET' || req.url !== '/crew-code' ||
        !codeHosts.includes(req.headers.host) || !appOrigins.includes(origin)) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
    res.end(JSON.stringify({ code }));
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8788);
  const transit = loadTransit(process.env.MERI_TRANSIT_FILE || join(__dirname, 'data', 'transit.json'));
  const code = process.env.MERI_CREW_CODE || randomBytes(4).toString('hex').toUpperCase();
  createServer(voiceWorker(), transit, code).listen(port, '0.0.0.0', () => {
    console.log('Meri Bus is running on port ' + port);
    if (transit.metrics.ready) console.log('Bus routes loaded: ' + transit.metrics.routes + ' routes, ' + transit.metrics.stops + ' stop groups.');
    if (!process.env.MERI_CREW_CODE) console.log('Crew access code: ' + code);
  });

  const codePort = 8789;
  const codeServer = createCrewCodeServer(code, Number(process.env.MERI_PUBLIC_PORT || port), codePort);
  codeServer.on('error', error => console.warn('Local crew-code display unavailable:', error.message));
  // In Docker this listener is published only to the host loopback interface by Compose.
  codeServer.listen(codePort, process.env.MERI_CODE_BIND || '127.0.0.1');
}

module.exports = { createServer, createCrewCodeServer };
