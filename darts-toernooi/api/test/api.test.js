'use strict';

// Test de API-functies zonder Azure: app.http wordt afgevangen en de opslag
// draait in het geheugen (geen STORAGE_CONNECTION_STRING).

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

delete process.env.STORAGE_CONNECTION_STRING;
const routes = {};
const origineel = Module._load;
Module._load = function (verzoek, ...rest) {
  if (verzoek === '@azure/functions') return { app: { http: (naam, o) => (routes[o.route] = o.handler) } };
  return origineel.call(this, verzoek, ...rest);
};
for (const f of ['stand', 'stem', 'uitslag']) require(path.join(__dirname, '../src/functions', f + '.js'));

const ctx = { log() {}, error() {}, warn() {} };
const beheerder = Buffer.from(JSON.stringify({ userDetails: 'test', userRoles: ['authenticated', 'beheerder'] })).toString('base64');

function verzoek({ body, query = {}, rol } = {}) {
  const headers = new Headers();
  if (rol) headers.set('x-ms-client-principal', rol);
  return { headers, query: new URLSearchParams(query), json: async () => body };
}

test('stemmen: één stem per naam, hoofdletterongevoelig, aanpasbaar', async () => {
  delete process.env.STEMCODE;
  delete process.env.STEMMEN_SLUIT_OP;
  let r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: 'Jan', speler: 'Speler 1' } }), ctx);
  assert.equal(r.status, 200);
  r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: 'Piet', speler: 'Speler 1' } }), ctx);
  r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: ' JAN ', speler: 'Speler 2' } }), ctx);
  assert.equal(r.status, 200);
  assert.deepEqual(r.jsonBody.tellingen, { 'Speler 1': 1, 'Speler 2': 1 });
  assert.equal(r.jsonBody.aantalStemmen, 2);
});

test('stemmen: validatie, stemcode en sluitingstijd', async () => {
  let r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: '', speler: 'X' } }), ctx);
  assert.equal(r.status, 400);
  r = await routes.stem(verzoek({ body: { editie: 'abc', kiezer: 'A', speler: 'X' } }), ctx);
  assert.equal(r.status, 400);
  r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: 'x'.repeat(41), speler: 'X' } }), ctx);
  assert.equal(r.status, 400);

  process.env.STEMCODE = 'bullseye';
  r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: 'Kees', speler: 'Speler 3', code: 'fout' } }), ctx);
  assert.equal(r.status, 403);
  r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: 'Kees', speler: 'Speler 3', code: 'bullseye' } }), ctx);
  assert.equal(r.status, 200);
  delete process.env.STEMCODE;

  process.env.STEMMEN_SLUIT_OP = '2000-01-01T00:00:00Z';
  r = await routes.stem(verzoek({ body: { editie: '2026', kiezer: 'Laat', speler: 'Speler 3' } }), ctx);
  assert.equal(r.status, 403);
  delete process.env.STEMMEN_SLUIT_OP;
});

test('uitslagen: alleen beheerder, geldige legs, wissen', async () => {
  const body = { editie: '2026', wedstrijd: 'P~speler-1~speler-2', spelerA: 'Speler 1', spelerB: 'Speler 2', legsA: 3, legsB: 1 };
  let r = await routes['beheer/uitslag'](verzoek({ body }), ctx);
  assert.equal(r.status, 403);
  r = await routes['beheer/uitslag'](verzoek({ body: { ...body, legsB: 3 }, rol: beheerder }), ctx);
  assert.equal(r.status, 400);
  r = await routes['beheer/uitslag'](verzoek({ body, rol: beheerder }), ctx);
  assert.equal(r.status, 200);
  assert.equal(r.jsonBody.uitslagen['P~speler-1~speler-2'].legsA, 3);

  r = await routes.stand(verzoek({ query: { editie: '2026' } }), ctx);
  assert.equal(Object.keys(r.jsonBody.uitslagen).length, 1);

  r = await routes['beheer/uitslag'](verzoek({ body: { editie: '2026', wedstrijd: 'P~speler-1~speler-2', verwijderen: true }, rol: beheerder }), ctx);
  assert.equal(Object.keys(r.jsonBody.uitslagen).length, 0);
});

test('anonieme stemmen verbergen wie op wie stemde', async () => {
  process.env.STEMMEN_ANONIEM = 'true';
  const r = await routes.stand(verzoek({ query: { editie: '2026' } }), ctx);
  assert.equal(r.jsonBody.stemmen, null);
  assert.ok(r.jsonBody.aantalStemmen > 0);
  delete process.env.STEMMEN_ANONIEM;
});

for (const f of ['beheer', 'voorspel']) require(path.join(__dirname, '../src/functions', f + '.js'));

test('live-stand, uitslag wist live, acties en instellingen', async () => {
  const id = 'P~speler-3~speler-4';
  const basis = { editie: '2026', wedstrijd: id, spelerA: 'Speler 3', spelerB: 'Speler 4' };
  let r = await routes['beheer/live'](verzoek({ body: { ...basis, legsA: 1, legsB: 0 } }), ctx);
  assert.equal(r.status, 403);
  r = await routes['beheer/live'](verzoek({ body: { ...basis, legsA: 1, legsB: 0 }, rol: beheerder }), ctx);
  assert.equal(r.jsonBody.live[id].legsA, 1);

  r = await routes.voorspel(verzoek({ body: { editie: '2026', kiezer: 'Jan', wedstrijd: id, speler: 'Speler 3' } }), ctx);
  assert.equal(r.status, 403, 'voorspellen dicht zodra live');

  r = await routes['beheer/uitslag'](verzoek({ body: { ...basis, legsA: 3, legsB: 1 }, rol: beheerder }), ctx);
  assert.equal(r.jsonBody.live[id], undefined);
  r = await routes['beheer/live'](verzoek({ body: { ...basis, legsA: 1, legsB: 1 }, rol: beheerder }), ctx);
  assert.equal(r.status, 409);

  r = await routes['beheer/actie'](verzoek({ body: { editie: '2026', soort: '180', speler: 'Speler 3' }, rol: beheerder }), ctx);
  assert.equal(r.jsonBody.acties.length, 1);
  r = await routes['beheer/actie'](verzoek({ body: { editie: '2026', soort: 'finish', speler: 'Speler 3', waarde: 169 }, rol: beheerder }), ctx);
  assert.equal(r.status, 400);
  r = await routes['beheer/actie'](verzoek({ body: { editie: '2026', soort: 'finish', speler: 'Speler 3', waarde: 121 }, rol: beheerder }), ctx);
  assert.equal(r.jsonBody.acties.length, 2);
  const eerste = r.jsonBody.acties[0].id;
  r = await routes['beheer/actie'](verzoek({ body: { editie: '2026', id: eerste, verwijderen: true }, rol: beheerder }), ctx);
  assert.equal(r.jsonBody.acties.length, 1);

  r = await routes['beheer/instellingen'](verzoek({ body: { editie: '2026', afgemeld: ['Speler 4'], borden: { [id]: 2 } }, rol: beheerder }), ctx);
  assert.deepEqual(r.jsonBody.instellingen, { afgemeld: ['Speler 4'], borden: { [id]: 2 } });
  r = await routes['beheer/instellingen'](verzoek({ body: { editie: '2026', afgemeld: [], borden: { [id]: 99 } }, rol: beheerder }), ctx);
  assert.equal(r.status, 400);
});

test('voorspellen en reset', async () => {
  const id = 'P~speler-5~speler-6';
  let r = await routes.voorspel(verzoek({ body: { editie: '2026', kiezer: 'Jan', wedstrijd: id, speler: 'Speler 5' } }), ctx);
  assert.equal(r.status, 200);
  r = await routes.voorspel(verzoek({ body: { editie: '2026', kiezer: 'jan', wedstrijd: id, speler: 'Speler 6' } }), ctx);
  assert.equal(r.jsonBody.voorspellingen.filter((v) => v.wedstrijd === id).length, 1);
  assert.equal(r.jsonBody.voorspellingen.find((v) => v.wedstrijd === id).speler, 'Speler 6');

  r = await routes['beheer/reset'](verzoek({ body: { editie: '2026', wat: ['iets'] }, rol: beheerder }), ctx);
  assert.equal(r.status, 400);
  r = await routes['beheer/reset'](verzoek({ body: { editie: '2026', wat: ['uitslagen', 'live', 'acties', 'instellingen', 'voorspellingen'] }, rol: beheerder }), ctx);
  assert.equal(Object.keys(r.jsonBody.uitslagen).length, 0);
  assert.equal(r.jsonBody.voorspellingen.length, 0);
  assert.equal(r.jsonBody.acties.length, 0);
  assert.ok(r.jsonBody.aantalStemmen > 0, 'stemmen blijven staan');
});
