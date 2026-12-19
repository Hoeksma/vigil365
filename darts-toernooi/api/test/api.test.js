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

require(path.join(__dirname, '../src/functions/scheids.js'));
const { speelWedstrijd } = require('../src/lib/darts');

test('501-logica: bust, uitgooi, legwissel en winnaar', () => {
  const B = (s, p) => ({ s, p });
  // Leg 1: A begint, gooit 180, 180, 141 uit (9-darter).
  let r = speelWedstrijd([B('A', 180), B('B', 60), B('A', 180), B('B', 60), B('A', 141)], 'A', 2);
  assert.deepEqual(r.legs, { A: 1, B: 0 });
  assert.equal(r.aan, 'B', 'B begint leg 2');
  assert.deepEqual(r.rest, { A: 501, B: 501 });
  assert.equal(r.acties.filter((a) => a.soort === '180').length, 2);
  assert.deepEqual(r.acties.find((a) => a.soort === 'finish'), { i: 4, soort: 'finish', s: 'A', waarde: 141 });

  // Bust: rest 40, gooit 41 → blijft 40; rest 1 overhouden is ook bust.
  r = speelWedstrijd([B('A', 180), B('B', 0), B('A', 180), B('B', 0), B('A', 101), B('B', 0), B('A', 41), B('B', 0), B('A', 39)], 'A', 1);
  assert.equal(r.rest.A, 40);
  // 169 is geen geldige uitgooi en 179 kan niet met drie pijlen.
  assert.throws(() => speelWedstrijd([B('A', 179)], 'A', 1));
  assert.throws(() => speelWedstrijd([B('B', 60)], 'A', 1), /verkeerde speler/);

  // Winnaar bij het bereiken van het doel; daarna geen beurten meer.
  const leg = [B('A', 180), B('B', 0), B('A', 180), B('B', 0), B('A', 141)];
  r = speelWedstrijd(leg, 'A', 1);
  assert.equal(r.winnaar, 'A');
  assert.throws(() => speelWedstrijd([...leg, B('B', 60)], 'A', 1));
});

test('scheidsrechter: code, live, uitslag, 180-sync en terugdraaien', async () => {
  const id = 'P~michel~speler-8';
  const basis = { editie: '2027', wedstrijd: id, spelerA: 'Michel', spelerB: 'Speler 8', doel: 1, starter: 'A' };
  const leg = [{ s: 'A', p: 180 }, { s: 'B', p: 60 }, { s: 'A', p: 180 }, { s: 'B', p: 60 }, { s: 'A', p: 141 }];

  delete process.env.SCHEIDSRECHTERCODE;
  let r = await routes.scheids(verzoek({ body: { ...basis, beurten: [], vorige: 0 } }), ctx);
  assert.equal(r.status, 403, 'zonder code alleen beheerder');
  process.env.SCHEIDSRECHTERCODE = 'dubbel20';
  r = await routes.scheids(verzoek({ body: { ...basis, beurten: [], vorige: 0, code: 'fout' } }), ctx);
  assert.equal(r.status, 403);

  const code = 'dubbel20';
  r = await routes.scheids(verzoek({ body: { ...basis, beurten: leg.slice(0, 2), vorige: 0, code } }), ctx);
  assert.equal(r.status, 200);
  assert.equal(r.jsonBody.live[id].beurten.length, 2);
  assert.equal(r.jsonBody.acties.filter((a) => a.soort === '180').length, 1);

  r = await routes.scheids(verzoek({ body: { ...basis, beurten: leg.slice(0, 3), vorige: 1, code } }), ctx);
  assert.equal(r.status, 409, 'verouderde stand');

  r = await routes.scheids(verzoek({ body: { ...basis, beurten: leg, vorige: 2, code } }), ctx);
  assert.equal(r.jsonBody.uitslagen[id].legsA, 1, 'uitslag automatisch opgeslagen');
  assert.equal(r.jsonBody.acties.filter((a) => a.wedstrijd === id).length, 3, '2× 180 + finish');

  // Laatste beurt terugdraaien haalt uitslag en finish weg.
  r = await routes.scheids(verzoek({ body: { ...basis, beurten: leg.slice(0, 4), vorige: 5, code } }), ctx);
  assert.equal(r.status, 200);
  assert.equal(r.jsonBody.uitslagen[id], undefined);
  assert.equal(r.jsonBody.acties.filter((a) => a.wedstrijd === id).length, 2);
  delete process.env.SCHEIDSRECHTERCODE;
});
