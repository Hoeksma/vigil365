'use strict';

// Lokale ontwikkelserver: serveert app/ en voert de API-functies uit api/ uit,
// zonder Azure Functions Core Tools of de SWA CLI.
//
//   cd darts-toernooi/api && npm install && cd ..
//   node dev-server.js                 → http://localhost:4280
//   DEV_BEHEERDER=1 node dev-server.js → ingelogd als beheerder (uitslagen invoeren)
//
// Zonder STORAGE_CONNECTION_STRING worden gegevens in het geheugen bewaard.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const POORT = Number(process.env.PORT) || 4280;
const APP = path.join(__dirname, 'app');
const routes = [];

// Vang app.http(...) uit @azure/functions af en onthoud de routes.
const nep = {
  app: {
    http(naam, opties) {
      routes.push({ naam, ...opties });
    },
  },
};
const origineel = Module._load;
Module._load = function (verzoek, ...rest) {
  if (verzoek === '@azure/functions') return nep;
  return origineel.call(this, verzoek, ...rest);
};
for (const f of fs.readdirSync(path.join(__dirname, 'api/src/functions'))) {
  if (f.endsWith('.js')) require(path.join(__dirname, 'api/src/functions', f));
}

const principal = process.env.DEV_BEHEERDER
  ? { identityProvider: 'dev', userId: 'dev', userDetails: 'beheerder@lokaal', userRoles: ['anonymous', 'authenticated', 'beheerder'] }
  : null;

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };

async function api(req, res, url, body) {
  const pad = url.pathname.replace(/^\/api\//, '');
  const route = routes.find((r) => r.route === pad && r.methods.includes(req.method));
  if (!route) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ fout: 'Onbekende route' }));
  }
  const headers = new Headers();
  if (principal) headers.set('x-ms-client-principal', Buffer.from(JSON.stringify(principal)).toString('base64'));
  const request = {
    method: req.method,
    headers,
    query: url.searchParams,
    json: async () => JSON.parse(body || 'null'),
  };
  const context = { log: console.log, error: console.error, warn: console.warn };
  const out = await route.handler(request, context);
  res.writeHead(out.status || 200, { 'Content-Type': 'application/json', ...(out.headers || {}) });
  res.end(JSON.stringify(out.jsonBody ?? null));
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        if (url.pathname.startsWith('/api/')) return await api(req, res, url, body);
        if (url.pathname === '/.auth/me') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ clientPrincipal: principal }));
        }
        const bestand = path.normalize(path.join(APP, url.pathname === '/' ? 'index.html' : url.pathname));
        if (!bestand.startsWith(APP) || !fs.existsSync(bestand) || fs.statSync(bestand).isDirectory()) {
          res.writeHead(404);
          return res.end('Niet gevonden');
        }
        res.writeHead(200, { 'Content-Type': types[path.extname(bestand)] || 'application/octet-stream' });
        fs.createReadStream(bestand).pipe(res);
      } catch (err) {
        console.error(err);
        res.writeHead(500);
        res.end('Serverfout');
      }
    });
  })
  .listen(POORT, () => console.log(`Dartstoernooi draait op http://localhost:${POORT}${principal ? ' (als beheerder)' : ''}`));
