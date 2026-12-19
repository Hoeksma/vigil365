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

// Huidige stand van een editie: stemmen en uitslagen.
async function stand(ed) {
  const anoniem = String(process.env.STEMMEN_ANONIEM || '').toLowerCase() === 'true';
  const [stemmen, uitslagen] = await Promise.all([
    opslag.lijst(opslag.TABELLEN.stemmen, ed),
    opslag.lijst(opslag.TABELLEN.uitslagen, ed),
  ]);

  const tellingen = {};
  for (const s of stemmen) tellingen[s.speler] = (tellingen[s.speler] || 0) + 1;

  const uit = {};
  for (const u of uitslagen) {
    uit[u.rowKey] = {
      spelerA: u.spelerA,
      spelerB: u.spelerB,
      legsA: u.legsA,
      legsB: u.legsB,
      bijgewerkt: u.bijgewerkt,
    };
  }

  return {
    editie: ed,
    opslag: opslag.soort(),
    stemmenSluitOp: process.env.STEMMEN_SLUIT_OP || null,
    stemcodeNodig: Boolean(process.env.STEMCODE),
    tellingen,
    aantalStemmen: stemmen.length,
    stemmen: anoniem
      ? null
      : stemmen
          .map((s) => ({ kiezer: s.kiezer, speler: s.speler, tijd: s.tijd }))
          .sort((a, b) => String(a.tijd).localeCompare(String(b.tijd))),
    uitslagen: uit,
  };
}

module.exports = { json, fout, editie, naam, sleutel, gelijk, gebruiker, isBeheerder, leesJson, stand };
