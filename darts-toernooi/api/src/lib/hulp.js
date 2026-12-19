'use strict';

const crypto = require('node:crypto');
const opslag = require('./opslag');

const MAX_NAAM = 40;

function json(status, body) {
  return {
    status,
    jsonBody: body,
    headers: { 'Cache-Control': 'no-store' },
  };
}

function fout(status, melding) {
  return json(status, { fout: melding });
}

// Editie = jaartal, wordt als PartitionKey gebruikt.
function editie(waarde) {
  const s = String(waarde ?? '').trim();
  return /^\d{4}$/.test(s) ? s : null;
}

// Naam opschonen: geen stuurtekens, enkele spaties, maximale lengte.
function naam(waarde) {
  if (typeof waarde !== 'string') return null;
  const s = waarde
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length > MAX_NAAM) return null;
  return s;
}

// Een naam als RowKey: hoofdletterongevoelig en zonder tekens die Table
// Storage weigert (/ \ # ?). base64url bevat die tekens niet.
function sleutel(n) {
  return Buffer.from(n.toLocaleLowerCase('nl-NL'), 'utf8').toString('base64url');
}

function gelijk(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Azure Static Web Apps zet de ingelogde gebruiker in deze header.
function gebruiker(request) {
  const header = request.headers.get('x-ms-client-principal');
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function isBeheerder(request) {
  const g = gebruiker(request);
  return Boolean(g && Array.isArray(g.userRoles) && g.userRoles.includes('beheerder'));
}

async function leesJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

const WEDSTRIJD_ID = /^[A-Za-z0-9~_-]{1,200}$/;

function wedstrijdId(waarde) {
  return typeof waarde === 'string' && WEDSTRIJD_ID.test(waarde) ? waarde : null;
}

function legs(waarde) {
  const n = Number(waarde);
  return Number.isInteger(n) && n >= 0 && n <= 50 ? n : null;
}

function nieuwId() {
  return Date.now().toString(36).padStart(9, '0') + crypto.randomBytes(4).toString('hex');
}

function leesJsonVeld(tekst, standaard) {
  try {
    return tekst ? JSON.parse(tekst) : standaard;
  } catch {
    return standaard;
  }
}

// Huidige stand van een editie: alles wat de site nodig heeft in één keer.
async function stand(ed) {
  const anoniem = String(process.env.STEMMEN_ANONIEM || '').toLowerCase() === 'true';
  const T = opslag.TABELLEN;
  const [stemmen, uitslagen, live, acties, instellingen, voorspellingen] = await Promise.all([
    opslag.lijst(T.stemmen, ed),
    opslag.lijst(T.uitslagen, ed),
    opslag.lijst(T.live, ed),
    opslag.lijst(T.acties, ed),
    opslag.haal(T.instellingen, ed, 'toernooi'),
    opslag.lijst(T.voorspellingen, ed),
  ]);

  const tellingen = {};
  for (const s of stemmen) tellingen[s.speler] = (tellingen[s.speler] || 0) + 1;

  const uit = {};
  for (const u of uitslagen) {
    uit[u.rowKey] = { spelerA: u.spelerA, spelerB: u.spelerB, legsA: u.legsA, legsB: u.legsB, bijgewerkt: u.bijgewerkt };
  }
  const liveUit = {};
  for (const l of live) {
    liveUit[l.rowKey] = {
      spelerA: l.spelerA,
      spelerB: l.spelerB,
      legsA: l.legsA,
      legsB: l.legsB,
      bijgewerkt: l.bijgewerkt,
      ...(l.beurten ? { beurten: leesJsonVeld(l.beurten, []), starter: l.starter, doel: l.doel } : {}),
    };
  }

  return {
    editie: ed,
    opslag: opslag.soort(),
    stemmenSluitOp: process.env.STEMMEN_SLUIT_OP || null,
    stemcodeNodig: Boolean(process.env.STEMCODE),
    scheidscodeNodig: Boolean(process.env.SCHEIDSRECHTERCODE),
    tellingen,
    aantalStemmen: stemmen.length,
    stemmen: anoniem
      ? null
      : stemmen
          .map((s) => ({ kiezer: s.kiezer, speler: s.speler, tijd: s.tijd }))
          .sort((a, b) => String(a.tijd).localeCompare(String(b.tijd))),
    uitslagen: uit,
    live: liveUit,
    acties: acties
      .map((a) => ({ id: a.rowKey, soort: a.soort, speler: a.speler, waarde: a.waarde ?? null, wedstrijd: a.wedstrijd || null, tijd: a.tijd }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    instellingen: {
      afgemeld: leesJsonVeld(instellingen?.afgemeld, []),
      borden: leesJsonVeld(instellingen?.borden, {}),
    },
    voorspellingen: voorspellingen.map((v) => ({ kiezer: v.kiezer, wedstrijd: v.wedstrijd, speler: v.speler })),
  };
}

module.exports = {
  json, fout, editie, naam, sleutel, gelijk, gebruiker, isBeheerder, leesJson, stand,
  wedstrijdId, legs, nieuwId,
};
