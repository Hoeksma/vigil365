'use strict';

/*
 * Dartstoernooi – frontend.
 * Het speelschema wordt berekend uit data/toernooi.json (round robin + knock-out).
 * Stemmen en uitslagen komen uit de API (/api/stand). Werkt de API niet
 * (bijv. lokaal zonder Functions), dan worden stemmen alleen in deze browser bewaard.
 */

const VERVERS_MS = 30000;
const DUEL_VERVERS_MS = 3000;
const LS_KIEZER = 'darts.kiezer';
const LS_DEMO = 'darts.demo.';
const LS_DEMO_VOORSPEL = 'darts.demo.voorspel.';
const TOON_VOORSPELLINGEN = 6;
const LS_SCHEIDS_CODE = 'darts.scheids.code';
const LS_SCHEIDS_BORD = 'darts.scheids.bord';
const SNELSCORES = [26, 41, 45, 60, 81, 85, 100, 140, 180];

const state = {
  config: null,
  stand: { tellingen: {}, stemmen: [], uitslagen: {}, aantalStemmen: 0 },
  apiOk: true,
  beheerder: false,
  gebruiker: null,
  filter: '',
  bezig: false,
};

/* ---------- Hulpjes ---------- */

function h(tag, attrs, ...kinderen) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, w] of Object.entries(v)) {
        if (p.startsWith('--')) el.style.setProperty(p, String(w));
        else el.style[p] = w;
      }
    }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kind of kinderen.flat()) {
    if (kind === null || kind === undefined || kind === false) continue;
    el.append(kind instanceof Node ? kind : document.createTextNode(String(kind)));
  }
  return el;
}

const $ = (sel) => document.querySelector(sel);

function slug(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'x';
}

function toast(tekst, isFout = false) {
  document.querySelectorAll('.toast').forEach((oud) => oud.remove());
  const t = h('div', { class: 'toast' + (isFout ? ' fout' : ''), role: 'status' }, tekst);
  document.body.append(t);
  setTimeout(() => t.remove(), 3200);
}

// Tijden altijd in de tijdzone van het toernooi tonen, ongeacht waar de bezoeker is.
let tijdFmt;
let datumFmt;
function maakFormats(tijdzone) {
  const tz = tijdzone || 'Europe/Amsterdam';
  tijdFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: tz });
  datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz });
}

function kleur(naam) {
  let x = 0;
  for (const c of naam) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  const kleuren = ['#e3292e', '#1b8a4c', '#2563eb', '#b45309', '#7c3aed', '#0f766e', '#be185d', '#4d7c0f'];
  return kleuren[x % kleuren.length];
}

function initialen(naam) {
  return naam.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

function bijnaam(naam) {
  return state.config.spelers.find((s) => s.naam === naam)?.bijnaam || '';
}

function spelerVan(naam) {
  return state.config.spelers.find((s) => s.naam === naam) || null;
}

function roepnaam(naam) {
  return bijnaam(naam) || naam;
}

function afgemeld() {
  return new Set(state.stand.instellingen?.afgemeld || []);
}

// Avatar: foto als die er is (bijv. "img/michel.jpg"), anders initialen.
function avatarInhoud(naam) {
  const foto = spelerVan(naam)?.foto;
  if (typeof foto === 'string' && /^[\w./-]+$/.test(foto) && !foto.includes('..') && !foto.startsWith('/')) {
    return h('img', { src: foto, alt: '', loading: 'lazy' });
  }
  return initialen(naam);
}

/* ---------- Schema ---------- */

// Round robin volgens de cirkelmethode. Bij een oneven aantal heeft elke ronde één speler rust.
function roundRobin(namen) {
  const lijst = [...namen];
  if (lijst.length % 2) lijst.push(null);
  const n = lijst.length;
  const rondes = [];
  let arr = lijst.slice();
  for (let r = 0; r < n - 1; r++) {
    const paren = [];
    let rust = null;
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i];
      const b = arr[n - 1 - i];
      if (a === null || b === null) {
        rust = a ?? b;
        continue;
      }
      // Wissel thuis/uit af zodat speler 1 niet altijd links staat.
      paren.push(i === 0 && r % 2 ? [b, a] : [a, b]);
    }
    rondes.push({ nummer: r + 1, paren, rust });
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  return rondes;
}

function pouleId(a, b) {
  return 'P~' + [slug(a), slug(b)].sort().join('~');
}

// Zet de wedstrijden in tijdsloten over de borden. Een speler staat nooit
// twee keer in hetzelfde slot. We kijken hooguit één ronde vooruit.
function planSloten(wedstrijden, borden) {
  const wachtrij = wedstrijden.slice();
  let slot = 0;
  while (wachtrij.length) {
    const minRonde = Math.min(...wachtrij.map((w) => w.ronde));
    const bezet = new Set();
    let bord = 0;
    for (let i = 0; i < wachtrij.length && bord < borden; ) {
      const w = wachtrij[i];
      if (w.ronde <= minRonde + 1 && !bezet.has(w.a) && !bezet.has(w.b)) {
        w.slot = slot;
        w.bord = ++bord;
        bezet.add(w.a);
        bezet.add(w.b);
        wachtrij.splice(i, 1);
      } else {
        i++;
      }
    }
    slot++;
  }
  return slot;
}

function bouwSchema() {
  const c = state.config;
  const namen = c.spelers.map((s) => s.naam);
  const rondes = roundRobin(namen);
  const start = new Date(c.start);
  const minuten = Number(c.minutenPerWedstrijd) || 20;
  const borden = Math.max(1, Number(c.borden) || 1);

  const poule = [];
  for (const r of rondes) {
    for (const [a, b] of r.paren) {
      poule.push({ id: pouleId(a, b), soort: 'poule', ronde: r.nummer, a, b, doel: c.legsOmTeWinnen });
    }
  }
  const aantalSloten = planSloten(poule, borden);
  for (const w of poule) w.tijd = new Date(start.getTime() + w.slot * minuten * 60000);

  // Knock-out
  const ko = [];
  const weg = afgemeld();
  for (const w of poule) w.vervallen = weg.has(w.a) || weg.has(w.b);
  const actief = namen.filter((n) => !weg.has(n)).length;
  const kSize = [2, 4].includes(Number(c.knockout)) && actief >= Number(c.knockout) ? Number(c.knockout) : 0;
  if (kSize) {
    const koStart = start.getTime() + (aantalSloten * minuten + (Number(c.pauzeVoorKnockoutMinuten) || 0)) * 60000;
    const doel = c.legsOmTeWinnenKnockout || c.legsOmTeWinnen;
    if (kSize === 4) {
      ko.push({ id: 'HF1', soort: 'ko', titel: 'Halve finale 1', bronA: 'P1', bronB: 'P4', doel });
      ko.push({ id: 'HF2', soort: 'ko', titel: 'Halve finale 2', bronA: 'P2', bronB: 'P3', doel });
      ko.push({ id: 'F', soort: 'ko', titel: 'Finale', bronA: 'W:HF1', bronB: 'W:HF2', doel });
      const halveSloten = borden >= 2 ? 1 : 2;
      ko[0].tijd = new Date(koStart);
      ko[0].bord = 1;
      ko[1].tijd = new Date(koStart + (halveSloten - 1) * minuten * 60000);
      ko[1].bord = borden >= 2 ? 2 : 1;
      ko[2].tijd = new Date(koStart + halveSloten * minuten * 60000);
      ko[2].bord = 1;
    } else {
      ko.push({ id: 'F', soort: 'ko', titel: 'Finale', bronA: 'P1', bronB: 'P2', doel, tijd: new Date(koStart), bord: 1 });
    }
  }
  // Door de beheerder verplaatste wedstrijden.
  const wissels = state.stand.instellingen?.borden || {};
  for (const w of [...poule, ...ko]) {
    w.bordGepland = w.bord;
    if (wissels[w.id]) w.bord = Number(wissels[w.id]);
  }
  return { rondes, poule, ko, kSize };
}

/* ---------- Uitslagen en stand ---------- */

// Geeft { legs: {naam: n}, winnaar, verliezer } als de opgeslagen uitslag bij deze spelers hoort.
function uitslag(id, a, b) {
  const u = state.stand.uitslagen[id];
  if (!u || !a || !b) return null;
  const set = new Set([u.spelerA, u.spelerB]);
  if (!set.has(a) || !set.has(b)) return null;
  const legs = { [u.spelerA]: u.legsA, [u.spelerB]: u.legsB };
  const winnaar = u.legsA > u.legsB ? u.spelerA : u.spelerB;
  return { legs, winnaar, verliezer: winnaar === a ? b : a };
}

function berekenStand(schema) {
  const weg = afgemeld();
  const rij = new Map(
    state.config.spelers.filter((s) => !weg.has(s.naam)).map((s) => [s.naam, { naam: s.naam, g: 0, w: 0, v: 0, lv: 0, lt: 0, pnt: 0 }])
  );
  const onderling = new Map();
  for (const w of schema.poule) {
    if (w.vervallen) continue;
    const u = uitslag(w.id, w.a, w.b);
    if (!u) continue;
    for (const [mij, ander] of [[w.a, w.b], [w.b, w.a]]) {
      const r = rij.get(mij);
      r.g++;
      r.lv += u.legs[mij];
      r.lt += u.legs[ander];
      if (u.winnaar === mij) { r.w++; r.pnt += 2; } else r.v++;
    }
    onderling.set(w.a + '|' + w.b, u.winnaar);
    onderling.set(w.b + '|' + w.a, u.winnaar);
  }
  const lijst = [...rij.values()];
  lijst.sort((x, y) =>
    y.pnt - x.pnt ||
    (y.lv - y.lt) - (x.lv - x.lt) ||
    y.lv - x.lv ||
    (onderling.get(x.naam + '|' + y.naam) === x.naam ? -1 : onderling.get(x.naam + '|' + y.naam) === y.naam ? 1 : 0) ||
    x.naam.localeCompare(y.naam, 'nl')
  );
  const telt = schema.poule.filter((w) => !w.vervallen);
  const klaar = telt.length > 0 && telt.every((w) => uitslag(w.id, w.a, w.b));
  return { lijst, klaar };
}

// Vult de spelers van de knock-out in zodra die bekend zijn.
function vulKnockout(schema, stand) {
  const op = (bron) => {
    if (bron.startsWith('P')) return stand.klaar ? stand.lijst[Number(bron.slice(1)) - 1]?.naam || null : null;
    if (bron.startsWith('W:')) {
      const w = schema.ko.find((k) => k.id === bron.slice(2));
      return w ? uitslag(w.id, w.a, w.b)?.winnaar || null : null;
    }
    return null;
  };
  for (const w of schema.ko) {
    w.a = op(w.bronA);
    w.b = op(w.bronB);
  }
}

function bronLabel(bron) {
  if (bron.startsWith('P')) return `Nr. ${bron.slice(1)} poule`;
  if (bron.startsWith('W:')) return `Winnaar ${bron.slice(2) === 'HF1' ? 'halve finale 1' : 'halve finale 2'}`;
  return '?';
}

function kampioen(schema, stand) {
  if (schema.kSize) {
    const f = schema.ko.find((k) => k.id === 'F');
    return f ? uitslag(f.id, f.a, f.b)?.winnaar || null : null;
  }
  return stand.klaar ? stand.lijst[0]?.naam || null : null;
}

// Live-stand van een wedstrijd die bezig is: { naam: legs } of null.
function liveStand(w) {
  const l = state.stand.live?.[w.id];
  if (!l || !w.a || !w.b || uitslag(w.id, w.a, w.b)) return null;
  const set = new Set([l.spelerA, l.spelerB]);
  if (!set.has(w.a) || !set.has(w.b)) return null;
  return { [l.spelerA]: l.legsA, [l.spelerB]: l.legsB };
}

// 180's en hoogste finish per speler, plus de records van de avond.
function statistieken() {
  const per = new Map();
  for (const a of state.stand.acties || []) {
    const s = per.get(a.speler) || { n180: 0, hf: 0 };
    if (a.soort === '180') s.n180++;
    if (a.soort === 'finish' && a.waarde > s.hf) s.hf = a.waarde;
    per.set(a.speler, s);
  }
  let meeste = null;
  let hoogste = null;
  for (const [naam, s] of per) {
    if (s.n180 && (!meeste || s.n180 > meeste.n)) meeste = { naam, n: s.n180 };
    if (s.hf && (!hoogste || s.hf > hoogste.waarde)) hoogste = { naam, waarde: s.hf };
  }
  return { per, meeste, hoogste };
}

/* ---------- 501 (zelfde regels als api/src/lib/darts.js) ---------- */

const START_SCORE = 501;
const ONMOGELIJKE_SCORE = new Set([163, 166, 169, 172, 173, 175, 176, 178, 179]);
const GEEN_UITGOOI = new Set([159, 162, 163, 165, 166, 168, 169]);
const geldigeUitgooi = (p) => p >= 2 && p <= 170 && !GEEN_UITGOOI.has(p);
const geldigeScore = (p) => Number.isInteger(p) && p >= 0 && p <= 180 && !ONMOGELIJKE_SCORE.has(p);
const andereKant = (s) => (s === 'A' ? 'B' : 'A');

function speelWedstrijd(beurten, starter, doel) {
  const legs = { A: 0, B: 0 };
  let rest = { A: START_SCORE, B: START_SCORE };
  const punten = { A: 0, B: 0 };
  const aantal = { A: 0, B: 0 };
  let legStarter = starter;
  let aan = starter;
  let winnaar = null;
  let laatste = null;
  beurten.forEach((b, i) => {
    if (winnaar) throw new Error('De wedstrijd is al afgelopen.');
    if (!geldigeScore(b.p)) throw new Error(`${b.p} kan niet met drie pijlen.`);
    if (b.s !== aan) throw new Error('Verkeerde speler aan de beurt.');
    const over = rest[b.s] - b.p;
    const bust = over < 0 || over === 1 || (over === 0 && !geldigeUitgooi(b.p));
    aantal[b.s]++;
    if (!bust) punten[b.s] += b.p;
    laatste = { i, s: b.s, p: b.p, bust, uit: !bust && over === 0 };
    if (!bust && over === 0) {
      legs[b.s]++;
      if (legs[b.s] >= doel) {
        winnaar = b.s;
        rest = { ...rest, [b.s]: 0 };
        return;
      }
      legStarter = andereKant(legStarter);
      rest = { A: START_SCORE, B: START_SCORE };
      aan = legStarter;
      return;
    }
    if (!bust) rest[b.s] = over;
    aan = andereKant(aan);
  });
  const gem = (s) => (aantal[s] ? Math.round((punten[s] / aantal[s]) * 10) / 10 : null);
  return { legs, rest, aan: winnaar ? null : aan, winnaar, laatste, gemiddelde: { A: gem('A'), B: gem('B') } };
}

// Uitgooi-suggesties voor 2 t/m 170: zo min mogelijk pijlen, eindigen op een favoriete dubbel.
const UITGOOI = (() => {
  const eerste = [];
  for (let i = 20; i >= 1; i--) eerste.push([`T${i}`, 3 * i]);
  eerste.push(['Bull', 50], ['25', 25]);
  for (let i = 20; i >= 1; i--) eerste.push([String(i), i]);
  for (let i = 20; i >= 1; i--) eerste.push([`D${i}`, 2 * i]);
  const dubbels = [20, 16, 18, 12, 10, 8, 19, 17, 15, 14, 13, 11, 9, 7, 6, 5, 4, 3, 2, 1].map((i) => [`D${i}`, 2 * i]);
  dubbels.push(['Bull', 50]);
  const zoek = (r) => {
    for (const d of dubbels) if (d[1] === r) return [d[0]];
    for (const d of dubbels) for (const x of eerste) if (x[1] + d[1] === r) return [x[0], d[0]];
    for (const x of eerste) for (const d of dubbels) for (const y of eerste) if (x[1] + y[1] + d[1] === r) return [x[0], y[0], d[0]];
    return null;
  };
  const tabel = {};
  for (let r = 2; r <= 170; r++) {
    const pad = zoek(r);
    if (pad) tabel[r] = pad.join(' ');
  }
  return tabel;
})();

// Gegevens van een wedstrijd die de scheidsrechter fluit, per spelernaam.
function scheidsInfo(w) {
  const l = state.stand.live?.[w.id];
  if (!l || !Array.isArray(l.beurten) || !l.starter || !w.a || !w.b) return null;
  const set = new Set([l.spelerA, l.spelerB]);
  if (!set.has(w.a) || !set.has(w.b)) return null;
  let r;
  try {
    r = speelWedstrijd(l.beurten, l.starter, Number(l.doel) || w.doel);
  } catch {
    return null;
  }
  const kant = { [l.spelerA]: 'A', [l.spelerB]: 'B' };
  const per = {};
  for (const naam of [w.a, w.b]) {
    const k = kant[naam];
    per[naam] = { rest: r.rest[k], legs: r.legs[k], gem: r.gemiddelde[k], aan: r.aan === k, kant: k };
  }
  return { ...r, per, kant, beurten: l.beurten, starter: l.starter, spelerA: l.spelerA, spelerB: l.spelerB };
}

/* ---------- API ---------- */

async function api(pad, opties) {
  const res = await fetch(pad, {
    ...opties,
    headers: { 'Content-Type': 'application/json', ...(opties?.headers || {}) },
  });
  let data = null;
  try { data = await res.json(); } catch { /* geen JSON */ }
  if (!res.ok || data === null) {
    const err = new Error(data?.fout || `Fout ${res.status}`);
    err.status = res.status;
    err.vanApi = Boolean(data?.fout);
    throw err;
  }
  return data;
}

function leesLokaal(sleutel) {
  try {
    return JSON.parse(localStorage.getItem(sleutel) || '[]');
  } catch {
    return [];
  }
}

function demoStand() {
  const stemmen = leesLokaal(LS_DEMO + state.config.editie);
  const tellingen = {};
  for (const s of stemmen) tellingen[s.speler] = (tellingen[s.speler] || 0) + 1;
  return {
    tellingen,
    stemmen,
    uitslagen: {},
    aantalStemmen: stemmen.length,
    opslag: 'browser',
    voorspellingen: leesLokaal(LS_DEMO_VOORSPEL + state.config.editie),
  };
}

// Nieuwe stand overnemen. Nieuwe 180's en finishes worden gemeld,
// behalve als de beheerder ze zelf net heeft ingevoerd (eigen = true).
function zetStand(data, { eigen = false } = {}) {
  const st = data || {};
  st.tellingen ||= {};
  st.uitslagen ||= {};
  st.live ||= {};
  st.acties ||= [];
  st.voorspellingen ||= [];
  st.instellingen = { afgemeld: [], borden: {}, ...(st.instellingen || {}) };
  if (state.gezien && !eigen) {
    for (const actie of st.acties) if (!state.gezien.has(actie.id)) meldActie(actie);
  }
  state.gezien = new Set(st.acties.map((x) => x.id));
  state.stand = st;
}

async function laadStand() {
  try {
    zetStand(await api(`/api/stand?editie=${encodeURIComponent(state.config.editie)}`));
    state.apiOk = true;
  } catch (err) {
    if (err.vanApi) {
      toast(err.message, true);
      return;
    }
    state.apiOk = false;
    zetStand(demoStand());
  }
  renderAlles();
}

async function laadGebruiker() {
  try {
    const res = await fetch('/.auth/me');
    if (!res.ok) return;
    const data = await res.json();
    const g = data?.clientPrincipal;
    if (!g) return;
    state.gebruiker = g;
    state.beheerder = Array.isArray(g.userRoles) && g.userRoles.includes('beheerder');
  } catch {
    /* lokaal zonder SWA: geen login */
  }
}

/* ---------- Render ---------- */

function stemmenGesloten() {
  const grens = state.stand.stemmenSluitOp || state.config.stemmenSluitOp || state.config.start;
  return grens ? Date.now() >= Date.parse(grens) : false;
}

function renderKop(schema, stand) {
  const c = state.config;
  document.title = `${c.naam} ${c.editie}`;
  $('#merk-naam').textContent = c.naam;
  $('#held-titel').textContent = c.naam;
  $('#held-editie').textContent = `Editie ${c.editie}`;
  $('#held-tekst').textContent = c.omschrijving ||
    "Eén keer per jaar, aan het eind van het jaar, gooien we met z'n allen om de titel. Wie gaat er dit jaar met de beker naar huis?";

  const start = new Date(c.start);
  const feiten = $('#feiten');
  feiten.replaceChildren(
    ...[
      ['Datum', datumFmt.format(start)],
      ['Aanvang', tijdFmt.format(start) + ' uur'],
      ['Locatie', c.locatie || 'Nog te bepalen'],
      ['Spelers', `${c.spelers.length} deelnemers · ${schema.poule.length + schema.ko.length} wedstrijden`],
      ['Format', c.format || `Best of ${c.legsOmTeWinnen * 2 - 1} legs`],
    ].map(([dt, dd]) => h('div', null, h('dt', null, dt), h('dd', null, dd)))
  );

  const winnaar = kampioen(schema, stand);
  const blok = $('#kampioen');
  if (winnaar) {
    const goed = (state.stand.stemmen || []).filter((s) => s.speler === winnaar).map((s) => s.kiezer);
    blok.replaceChildren(
      h('span', { class: 'beker', 'aria-hidden': 'true' }, '🏆'),
      h('div', null,
        h('strong', null, `${winnaar} is kampioen ${c.editie}!`),
        h('p', null, goed.length
          ? `Goed voorspeld door: ${goed.join(', ')}.`
          : (state.stand.aantalStemmen ? 'Niemand had dit voorspeld!' : 'Gefeliciteerd!'))
      )
    );
    blok.hidden = false;
    if (!state.confettiGehad) {
      state.confettiGehad = true;
      confetti();
    }
  } else {
    blok.hidden = true;
  }
}

function renderAftellen() {
  const el = $('#aftellen');
  const start = Date.parse(state.config.start);
  const nu = Date.now();
  const schema = state.schema;
  if (schema && kampioen(schema, state.berekend)) {
    el.replaceChildren();
    return;
  }
  if (nu >= start) {
    const einde = start + 12 * 3600000;
    el.replaceChildren(nu < einde ? h('span', { class: 'live' }, 'Het toernooi is bezig') : '');
    return;
  }
  let s = Math.floor((start - nu) / 1000);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const u = Math.floor(s / 3600); s -= u * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const eenheid = (getal, label) => h('div', { class: 'eenheid' }, h('span', { class: 'getal' }, String(getal).padStart(2, '0')), h('span', null, label));
  el.replaceChildren(eenheid(d, 'dagen'), eenheid(u, 'uur'), eenheid(m, 'min'), eenheid(s, 'sec'));
}

function renderMelding() {
  const m = $('#melding');
  if (!state.apiOk) {
    m.textContent = 'De server is niet bereikbaar. Stemmen worden nu alleen in deze browser bewaard en uitslagen zijn niet zichtbaar.';
    m.hidden = false;
  } else if (state.stand.opslag === 'geheugen' && state.beheerder) {
    m.textContent = 'Let op: er is geen opslag ingesteld (STORAGE_CONNECTION_STRING). Stemmen en uitslagen gaan verloren bij een herstart van de API.';
    m.hidden = false;
  } else {
    m.hidden = true;
  }
}

function renderStemmen(schema, stand) {
  const c = state.config;
  const gesloten = stemmenGesloten();
  const winnaar = kampioen(schema, stand);
  const tellingen = state.stand.tellingen || {};
  const totaal = Object.values(tellingen).reduce((a, b) => a + b, 0);
  const max = Math.max(0, ...Object.values(tellingen));
  const kiezer = $('#kiezer').value.trim();
  const mijnStem = (state.stand.stemmen || []).find((s) => s.kiezer.toLowerCase() === kiezer.toLowerCase())?.speler;

  $('#stem-uitleg').textContent = gesloten
    ? `Het stemmen is gesloten. ${totaal} ${totaal === 1 ? 'stem' : 'stemmen'} uitgebracht.`
    : 'Vul je naam in en tik op de speler die volgens jou wint. Je kunt je stem aanpassen tot het stemmen sluit.';
  $('#stem-form').hidden = gesloten;
  $('#code-veld').hidden = !state.stand.stemcodeNodig;

  const spelers = [...c.spelers].sort((a, b) => (tellingen[b.naam] || 0) - (tellingen[a.naam] || 0) || a.naam.localeCompare(b.naam, 'nl'));
  $('#stem-lijst').replaceChildren(
    ...spelers.map((s) => {
      const n = tellingen[s.naam] || 0;
      const pct = totaal ? Math.round((n / totaal) * 100) : 0;
      const klassen = ['stem-kaart'];
      if (mijnStem === s.naam) klassen.push('gekozen');
      if (n > 0 && n === max) klassen.push('leider');
      if (state.raak === s.naam) klassen.push('raak');
      const isWeg = afgemeld().has(s.naam);
      if (isWeg) klassen.push('afgemeld');
      return h('button', {
        type: 'button',
        role: 'listitem',
        class: klassen.join(' '),
        disabled: gesloten || state.bezig || isWeg,
        'aria-label': `Stem op ${s.naam}, nu ${n} ${n === 1 ? 'stem' : 'stemmen'}`,
        onclick: () => stem(s.naam),
      },
        state.raak === s.naam ? dartSvg('stem-pijl') : null,
        h('span', { class: 'stem-naam' }, (winnaar === s.naam ? '🏆 ' : '') + s.naam),
        h('span', { class: 'stem-bijnaam' }, isWeg ? 'Afgemeld' : s.bijnaam ? `"${s.bijnaam}"` : '\u00a0'),
        h('div', { class: 'balk' }, h('i', { style: { width: pct + '%' } })),
        h('div', { class: 'stem-cijfers' }, h('span', null, `${n} ${n === 1 ? 'stem' : 'stemmen'}`), h('span', null, pct + '%'))
      );
    })
  );

  const lijst = state.stand.stemmen;
  const blok = $('#wie-stemde');
  if (Array.isArray(lijst) && lijst.length) {
    blok.hidden = false;
    $('#wie-lijst').replaceChildren(
      ...[...lijst].sort((a, b) => a.kiezer.localeCompare(b.kiezer, 'nl')).map((s) =>
        h('li', { class: winnaar && s.speler === winnaar ? 'goed' : '' }, h('strong', null, s.kiezer), ' → ', s.speler)
      )
    );
  } else {
    blok.hidden = true;
  }
}

async function stem(speler) {
  const veld = $('#kiezer');
  const kiezer = veld.value.trim();
  if (!kiezer) {
    veld.focus();
    toast('Vul eerst je naam in.', true);
    return;
  }
  localStorage.setItem(LS_KIEZER, kiezer);

  if (!state.apiOk) {
    const sleutel = LS_DEMO + state.config.editie;
    const lijst = JSON.parse(localStorage.getItem(sleutel) || '[]').filter((s) => s.kiezer.toLowerCase() !== kiezer.toLowerCase());
    lijst.push({ kiezer, speler, tijd: new Date().toISOString() });
    localStorage.setItem(sleutel, JSON.stringify(lijst));
    zetStand(demoStand());
    renderAlles();
    toast(`Stem op ${speler} bewaard (alleen in deze browser).`);
    return;
  }

  state.bezig = true;
  renderAlles();
  try {
    zetStand(await api('/api/stem', {
      method: 'POST',
      body: JSON.stringify({ editie: state.config.editie, kiezer, speler, code: $('#stemcode').value }),
    }));
    state.raak = speler;
    setTimeout(() => { state.raak = null; }, 1200);
    toast(`Je stem op ${speler} is opgeslagen!`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.bezig = false;
    renderAlles();
  }
}

function renderWedstrijd(w, { markeer }) {
  const u = w.vervallen ? null : uitslag(w.id, w.a, w.b);
  const live = w.vervallen ? null : liveStand(w);
  const bekend = Boolean(w.a && w.b) && !w.vervallen;
  const klassen = ['wedstrijd'];
  if (u) klassen.push('gespeeld');
  if (live) klassen.push('is-live');
  if (w.vervallen) klassen.push('vervallen');
  if (markeer) klassen.push('markeer');

  let status = h('span', null, `First to ${w.doel}`);
  if (w.vervallen) status = h('span', { class: 'status-vervallen' }, 'Vervallen');
  else if (u) status = h('span', { class: 'status-gespeeld' }, 'Gespeeld');
  else if (live) status = h('span', { class: 'status-live' }, 'Live');
  const meta = h('div', { class: 'wedstrijd-meta' },
    h('span', null, `${w.tijd ? tijdFmt.format(w.tijd) : ''} · Bord ${w.bord}`),
    status
  );

  const kaart = h('article', { class: klassen.join(' ') }, meta);
  const duel = h('div', { class: 'duel' });
  const invoer = {};

  for (const [kant, naam, bron] of [['a', w.a, w.bronA], ['b', w.b, w.bronB]]) {
    let klasse = 'speler';
    if (!naam) klasse += ' onbekend';
    else if (u) klasse += u.winnaar === naam ? ' winnaar' : ' verliezer';
    duel.append(h('span', { class: klasse, title: naam ? bijnaam(naam) : '' }, naam || bronLabel(bron)));

    if (state.beheerder && bekend) {
      invoer[kant] = h('input', {
        class: 'score-invoer',
        type: 'number',
        min: '0',
        max: '50',
        inputmode: 'numeric',
        'aria-label': `Legs ${naam}`,
        value: u ? String(u.legs[naam]) : '',
        oninput: (e) => { e.target.dataset.gewijzigd = '1'; },
      });
      duel.append(invoer[kant]);
    } else {
      const waarde = u ? u.legs[naam] : live ? live[naam] : '–';
      duel.append(h('span', { class: 'score' + (u && u.winnaar === naam ? ' winnaar' : '') + (live ? ' live' : '') }, waarde));
    }
  }
  kaart.append(duel);

  const aantalBorden = Math.max(1, Number(state.config.borden) || 1);
  const bordKeuze = state.beheerder && bekend && !u && aantalBorden > 1
    ? h('select', {
        class: 'bord-keuze',
        'aria-label': `Bord voor ${w.a} – ${w.b}`,
        onchange: (e) => verplaatsBord(w, Number(e.target.value)),
      }, [...Array(aantalBorden).keys()].map((i) => h('option', { value: String(i + 1), selected: w.bord === i + 1 }, `Bord ${i + 1}`)))
    : null;

  const vsKnop = bekend && !u
    ? h('button', {
        type: 'button',
        class: 'vs-knop',
        title: 'Duel-intro tonen',
        'aria-label': `Duel-intro ${w.a} tegen ${w.b}`,
        onclick: () => duelIntro(w),
      }, 'VS')
    : null;
  if (vsKnop && !state.beheerder) kaart.append(vsKnop);
  if (state.beheerder && bekend) {
    kaart.append(
      h('div', { class: 'wedstrijd-acties' },
        bordKeuze,
        vsKnop,
        u ? h('button', { class: 'knop knop-klein', type: 'button', onclick: () => slaUitslagOp(w, null) }, 'Wissen') : null,
        h('button', {
          class: 'knop knop-klein knop-primair',
          type: 'button',
          onclick: () => slaUitslagOp(w, { legsA: invoer.a.value, legsB: invoer.b.value }),
        }, 'Opslaan')
      )
    );
  }
  return kaart;
}

async function slaUitslagOp(w, legs) {
  const body = { editie: state.config.editie, wedstrijd: w.id };
  if (legs === null) {
    if (!confirm(`Uitslag van ${w.a} – ${w.b} wissen?`)) return;
    body.verwijderen = true;
  } else {
    const a = Number(legs.legsA);
    const b = Number(legs.legsB);
    if (legs.legsA === '' || legs.legsB === '' || !Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) {
      toast('Vul bij beide spelers het aantal legs in.', true);
      return;
    }
    if (a === b) {
      toast('Een gelijkspel kan niet.', true);
      return;
    }
    if (Math.max(a, b) !== w.doel && !confirm(`De winnaar heeft geen ${w.doel} legs. Toch opslaan?`)) return;
    Object.assign(body, { spelerA: w.a, spelerB: w.b, legsA: a, legsB: b });
  }
  try {
    zetStand(await api('/api/beheer/uitslag', { method: 'POST', body: JSON.stringify(body) }), { eigen: true });
    toast(legs === null ? 'Uitslag gewist.' : 'Uitslag opgeslagen.');
    renderAlles();
  } catch (err) {
    toast(err.status === 401 || err.status === 403 ? 'Je bent niet (meer) ingelogd als beheerder.' : err.message, true);
  }
}

function renderSchema(schema) {
  const filter = state.filter;
  const doetMee = (w) => !filter || w.a === filter || w.b === filter;
  const blokken = [];

  for (const r of schema.rondes) {
    const ws = schema.poule.filter((w) => w.ronde === r.nummer && doetMee(w));
    if (!ws.length && !(filter && r.rust === filter)) continue;
    blokken.push(
      h('section', { class: 'ronde' },
        h('div', { class: 'ronde-kop' },
          h('h3', null, `Ronde ${r.nummer}`),
          r.rust ? h('span', { class: 'rust' }, `Rust: ${r.rust}`) : null
        ),
        ws.length
          ? h('div', { class: 'wedstrijden' }, ws.map((w) => renderWedstrijd(w, { markeer: Boolean(filter) })))
          : h('p', { class: 'leeg' }, `${filter} heeft deze ronde rust.`)
      )
    );
  }

  if (schema.ko.length) {
    const ws = schema.ko.filter((w) => !filter || w.a === filter || w.b === filter || !w.a || !w.b);
    if (ws.length) {
      blokken.push(
        h('section', { class: 'ronde knockout' },
          h('div', { class: 'ronde-kop' }, h('h3', null, 'Knock-out')),
          h('div', { class: 'wedstrijden' },
            ws.map((w) => {
              const kaart = renderWedstrijd(w, { markeer: Boolean(filter) && (w.a === filter || w.b === filter) });
              kaart.querySelector('.wedstrijd-meta span').textContent = `${w.titel} · ${tijdFmt.format(w.tijd)} · Bord ${w.bord}`;
              return kaart;
            })
          )
        )
      );
    }
  }

  $('#schema-lijst').replaceChildren(...blokken);
  $('#beheer-hint').hidden = !state.beheerder;

  const c = state.config;
  const best = (n) => `best of ${n * 2 - 1} legs`;
  $('#schema-uitleg').textContent =
    `Iedereen speelt één keer tegen iedereen (${best(c.legsOmTeWinnen)}), op ${c.borden} ${Number(c.borden) === 1 ? 'bord' : 'borden'}. ` +
    (schema.kSize === 4
      ? `De nummers 1 t/m 4 gaan door naar de halve finales; de finale is ${best(c.legsOmTeWinnenKnockout || c.legsOmTeWinnen)}.`
      : schema.kSize === 2
        ? `De nummers 1 en 2 spelen de finale (${best(c.legsOmTeWinnenKnockout || c.legsOmTeWinnen)}).`
        : 'De nummer 1 van de poule is kampioen.') +
    ' Tijden zijn een schatting.';
}

function renderStand(schema, stand) {
  const st = statistieken();
  const weg = [...afgemeld()].filter((n) => spelerVan(n));
  $('#stand-body').replaceChildren(
    ...stand.lijst.map((r, i) => {
      const saldo = r.lv - r.lt;
      const s = st.per.get(r.naam) || { n180: 0, hf: 0 };
      return h('tr', { class: schema.kSize && i < schema.kSize ? 'door' : '' },
        h('td', null, i + 1),
        h('td', { class: 'links' }, h('strong', null, r.naam), bijnaam(r.naam) ? h('span', { class: 'bijnaam' }, bijnaam(r.naam)) : null),
        h('td', null, r.g),
        h('td', null, r.w),
        h('td', null, r.v),
        h('td', null, `${r.lv}-${r.lt}`),
        h('td', null, saldo > 0 ? `+${saldo}` : saldo),
        h('td', null, s.n180 || '–'),
        h('td', null, s.hf || '–'),
        h('td', { class: 'pnt' }, r.pnt)
      );
    }),
    ...weg.map((naam) =>
      h('tr', { class: 'afgemeld' },
        h('td', null, '–'),
        h('td', { class: 'links' }, h('strong', null, naam), h('span', { class: 'bijnaam' }, 'Afgemeld')),
        h('td', { colspan: '8' }, 'Wedstrijden vervallen')
      )
    )
  );

  const records = [];
  if (st.meeste) records.push(`Meeste 180's: ${roepnaam(st.meeste.naam)} (${st.meeste.n})`);
  if (st.hoogste) records.push(`Hoogste finish: ${st.hoogste.waarde} door ${roepnaam(st.hoogste.naam)}`);
  const el = $('#records');
  el.hidden = !records.length;
  el.replaceChildren(...records.map((t) => h('span', null, t)));
}

/* ---------- Animaties ---------- */

const minderBeweging = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Een dartpijl als SVG (vaste opmaak, geen gebruikersinvoer).
function dartSvg(klasse) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 120 24');
  svg.setAttribute('class', 'pijl ' + klasse);
  svg.setAttribute('aria-hidden', 'true');
  const delen = [
    ['path', { d: 'M0 12 L22 11 L22 13 Z', fill: '#cfd4d8' }],
    ['rect', { x: 22, y: 9, width: 34, height: 6, rx: 2, fill: '#9aa3ab' }],
    ['path', { d: 'M26 9v6M31 9v6M36 9v6M41 9v6M46 9v6', stroke: '#5d666e', 'stroke-width': 1.4 }],
    ['rect', { x: 56, y: 10.5, width: 30, height: 3, fill: '#2b2f33' }],
    ['path', { d: 'M84 12 L104 1 L120 1 L106 12 L120 23 L104 23 Z', fill: '#e3292e' }],
    ['path', { d: 'M86 12 L106 12', stroke: '#fff', 'stroke-width': 1.2 }],
  ];
  for (const [tag, attrs] of delen) {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

// Spelerskaarten schuiven één voor één in beeld.
function kaartenInBeeld() {
  const kaarten = document.querySelectorAll('.speler-kaart');
  if (!('IntersectionObserver' in window) || minderBeweging()) {
    kaarten.forEach((k) => k.classList.add('zichtbaar'));
    return;
  }
  const kijker = new IntersectionObserver((items) => {
    for (const it of items) {
      if (it.isIntersecting) {
        it.target.classList.add('zichtbaar');
        kijker.unobserve(it.target);
      }
    }
  }, { threshold: 0.2 });
  kaarten.forEach((k) => kijker.observe(k));
}

function confetti(doel = document.body, aantal = 90) {
  if (minderBeweging()) return;
  const laag = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  const kleuren = ['#e3292e', '#1b8a4c', '#e8b931', '#f3e9d2', '#2fbf6c'];
  for (let i = 0; i < aantal; i++) {
    laag.append(h('i', {
      style: {
        left: Math.random() * 100 + '%',
        background: kleuren[i % kleuren.length],
        animationDelay: (Math.random() * 0.8).toFixed(2) + 's',
        animationDuration: (2.4 + Math.random() * 1.8).toFixed(2) + 's',
        '--draai': Math.round(Math.random() * 720 - 360) + 'deg',
        '--zwaai': Math.round(Math.random() * 160 - 80) + 'px',
      },
    }));
  }
  doel.append(laag);
  setTimeout(() => laag.remove(), 5000);
}

// Opkomst: volledig scherm met spotlights, naam en dartnaam.
function opkomst(speler, terugNaar) {
  const schema = state.schema;
  const stand = state.berekend;
  const positie = stand ? stand.lijst.findIndex((r) => r.naam === speler.naam) : -1;
  const rij = positie >= 0 ? stand.lijst[positie] : null;
  const stemmen = state.stand.tellingen?.[speler.naam] || 0;
  const isKampioen = schema && stand && kampioen(schema, stand) === speler.naam;
  const titel = speler.bijnaam || speler.naam;

  const letters = [...titel].map((t, i) =>
    h('span', { class: t === ' ' ? 'spatie' : '', style: { '--i': i } }, t === ' ' ? '\u00a0' : t)
  );
  const feit = (label, waarde) => h('div', null, h('dt', null, label), h('dd', null, waarde));
  const saldo = rij ? rij.lv - rij.lt : 0;

  const sluitKnop = h('button', { type: 'button', class: 'knop opkomst-sluit' }, 'Sluiten');
  const scherm = h('div', {
    class: 'opkomst' + (minderBeweging() ? ' stil' : ''),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `Opkomst van ${speler.naam}`,
    style: { '--kleur': kleur(speler.naam) },
  },
    h('div', { class: 'spot spot-l' }),
    h('div', { class: 'spot spot-r' }),
    h('div', { class: 'opkomst-bord' }, h('img', { src: 'favicon.svg', alt: '' }), dartSvg('opkomst-pijl')),
    h('div', { class: 'opkomst-inhoud' },
      h('p', { class: 'aankondiging' }, isKampioen ? 'Dames en heren, uw regerend kampioen…' : 'Dames en heren, maak wat lawaai voor…'),
      h('p', { class: 'opkomst-titel', 'aria-label': titel }, letters),
      speler.bijnaam ? h('p', { class: 'opkomst-naam' }, speler.naam) : null,
      speler.opkomst ? h('p', { class: 'opkomst-nummer' }, '♪ ' + speler.opkomst) : null,
      h('dl', { class: 'opkomst-feiten' },
        feit('Positie', rij && rij.g ? `#${positie + 1}` : '–'),
        feit('Gewonnen', rij && rij.g ? `${rij.w} van ${rij.g}` : '–'),
        feit('Legsaldo', rij && rij.g ? (saldo > 0 ? `+${saldo}` : String(saldo)) : '–'),
        feit("180's", String(statistieken().per.get(speler.naam)?.n180 || 0)),
        feit('Hoogste finish', String(statistieken().per.get(speler.naam)?.hf || '–')),
        feit('Stemmen', String(stemmen))
      )
    ),
    sluitKnop
  );

  const sluit = () => {
    scherm.classList.add('weg');
    document.removeEventListener('keydown', toets);
    setTimeout(() => scherm.remove(), minderBeweging() ? 0 : 250);
    document.body.classList.remove('geen-scroll');
    terugNaar?.focus();
  };
  const toets = (e) => {
    if (e.key === 'Escape') sluit();
    if (e.key === 'Tab') { e.preventDefault(); sluitKnop.focus(); }
  };
  sluitKnop.addEventListener('click', sluit);
  scherm.addEventListener('click', (e) => { if (e.target === scherm) sluit(); });
  document.addEventListener('keydown', toets);

  document.body.classList.add('geen-scroll');
  document.body.append(scherm);
  sluitKnop.focus({ preventScroll: true });
  // Confetti zodra de pijl in het bord zit.
  setTimeout(() => { if (scherm.isConnected) confetti(scherm, 60); }, 2300);
}

/* ---------- Duel / projectie ---------- */

const duelModus = () => location.hash === '#duel';
const scheidsModus = () => location.hash === '#scheidsrechter';

function wedstrijdLabel(w) {
  return w.soort === 'poule' ? `Ronde ${w.ronde}` : w.titel;
}

// Per bord de eerste wedstrijd die nog niet gespeeld is; daarna de wachtrij.
function huidigeWedstrijden(schema) {
  const poule = [...schema.poule].sort((x, y) => x.slot - y.slot || x.bord - y.bord);
  const open = [...poule, ...schema.ko].filter((w) => w.a && w.b && !w.vervallen && !uitslag(w.id, w.a, w.b));
  const borden = Math.max(1, Number(state.config.borden) || 1);
  const nu = [];
  const bezet = new Set();
  for (let b = 1; b <= borden; b++) {
    const w = open.find((x) => x.bord === b && !bezet.has(x.a) && !bezet.has(x.b));
    if (w) {
      nu.push(w);
      bezet.add(w.a);
      bezet.add(w.b);
    }
  }
  // Borden die vrij zijn maar waarvoor niets meer gepland staat, vullen met de volgende wedstrijd.
  for (const w of open) {
    if (nu.length >= borden) break;
    if (!nu.includes(w) && !bezet.has(w.a) && !bezet.has(w.b)) {
      nu.push({ ...w, bord: [...Array(borden).keys()].map((i) => i + 1).find((b) => !nu.some((n) => n.bord === b)) });
      bezet.add(w.a);
      bezet.add(w.b);
    }
  }
  nu.sort((x, y) => x.bord - y.bord);
  const straks = open.filter((w) => !nu.some((n) => n.id === w.id)).slice(0, borden * 2);
  return { nu, straks };
}

function spelerInfo(naam) {
  const stand = state.berekend;
  const i = stand ? stand.lijst.findIndex((r) => r.naam === naam) : -1;
  const rij = i >= 0 ? stand.lijst[i] : null;
  return {
    naam,
    bijnaam: bijnaam(naam),
    kleur: kleur(naam),
    positie: rij && rij.g ? i + 1 : null,
    rij,
    stemmen: state.stand.tellingen?.[naam] || 0,
  };
}

function duelKant(naam, kant, info, wedstrijdId) {
  const s = spelerInfo(naam);
  const regels = [];
  if (info?.gem) regels.push(`gem. ${String(info.gem).replace('.', ',')}`);
  else if (s.positie) regels.push(`#${s.positie} · ${s.rij.w}W ${s.rij.v}V`);
  if (!info && s.stemmen) regels.push(`${s.stemmen} ${s.stemmen === 1 ? 'stem' : 'stemmen'}`);
  let rest = null;
  if (info) {
    state.duelRest ||= {};
    const sleutel = `${wedstrijdId}|${naam}`;
    const veranderd = state.duelRest[sleutel] !== undefined && state.duelRest[sleutel] !== info.rest;
    state.duelRest[sleutel] = info.rest;
    const hint = info.aan && UITGOOI[info.rest] ? UITGOOI[info.rest] : null;
    rest = h('span', { class: 'duel-rest-blok' },
      h('span', { class: 'duel-rest' + (veranderd ? ' gewijzigd' : ''), 'aria-label': `nog ${info.rest}` }, info.rest),
      hint ? h('span', { class: 'duel-uitgooi' }, hint) : null
    );
  }
  return h('div', { class: `duel-kant duel-${kant}` + (info?.aan ? ' aan-beurt' : ''), style: { '--kleur': s.kleur } },
    h('span', { class: 'duel-avatar', 'aria-hidden': 'true' }, avatarInhoud(s.naam)),
    s.bijnaam ? h('span', { class: 'duel-bijnaam' }, s.bijnaam) : null,
    h('span', { class: 'duel-naam' }, s.naam),
    rest,
    regels.length ? h('span', { class: 'duel-feit' }, regels.join(' · ')) : null
  );
}

function renderKlok() {
  const el = document.getElementById('duel-klok');
  if (el && tijdFmt) el.textContent = tijdFmt.format(new Date());
}

function wisselDuel() {
  const aan = duelModus();
  const fluit = scheidsModus();
  document.body.classList.toggle('duel-modus', aan);
  document.body.classList.toggle('scheids-modus', fluit);
  $('#duel-scherm').hidden = !aan;
  $('#scheids-scherm').hidden = !fluit;
  if (fluit) {
    renderScheids(state.schema);
    window.scrollTo(0, 0);
  } else if (aan) {
    state.duelVorige = null; // eerste keer: geen intro's, wel binnenkomst
    renderDuel(state.schema, state.berekend);
    window.scrollTo(0, 0);
  } else if (location.hash.length > 1) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }
}

function renderDuel(schema, stand) {
  if (!duelModus() || !schema) return;
  const c = state.config;
  const { nu, straks } = huidigeWedstrijden(schema);
  const winnaar = kampioen(schema, stand);
  const vorige = state.duelVorige;
  const nieuw = vorige ? nu.filter((w) => !vorige.includes(w.id)) : [];
  state.duelVorige = nu.map((w) => w.id);

  const knoppen = h('div', { class: 'duel-knoppen' },
    h('button', { type: 'button', class: 'knop knop-klein', onclick: volledigScherm }, 'Volledig scherm'),
    h('a', { class: 'knop knop-klein', href: '#schema' }, 'Terug naar de site')
  );
  const kop = h('header', { class: 'duel-kop' },
    h('img', { src: 'favicon.svg', alt: '', width: 44, height: 44 }),
    h('div', null, h('strong', null, c.naam), h('span', null, `Editie ${c.editie}`)),
    h('span', { id: 'duel-klok', class: 'duel-klok' }),
    knoppen
  );

  let midden;
  if (winnaar) {
    midden = h('div', { class: 'duel-kampioen' },
      h('span', { class: 'beker', 'aria-hidden': 'true' }, '🏆'),
      h('p', null, `Kampioen ${c.editie}`),
      bijnaam(winnaar) ? h('strong', null, bijnaam(winnaar)) : null,
      h('span', null, winnaar)
    );
  } else if (!nu.length) {
    midden = h('div', { class: 'duel-leeg' },
      h('p', null, schema.kSize && !stand.klaar ? 'Even wachten…' : 'Geen wedstrijden gepland'),
      h('span', null, 'Zodra de uitslagen binnen zijn, verschijnt hier het volgende duel.')
    );
  } else {
    midden = h('div', { class: 'duel-borden', style: { '--aantal': nu.length } },
      nu.map((w, i) =>
        h('section', { class: 'duel-bord' + (vorige === null || nieuw.includes(w) ? ' binnen' : ''), style: { '--i': i } },
          h('div', { class: 'duel-bord-kop' },
            h('span', { class: 'bord-nr' }, `Bord ${w.bord}`),
            h('span', null, `${wedstrijdLabel(w)} · first to ${w.doel}`)
          ),
          h('div', { class: 'duel-paar' },
            duelKant(w.a, 'a', scheidsInfo(w)?.per[w.a], w.id),
            duelMidden(w),
            duelKant(w.b, 'b', scheidsInfo(w)?.per[w.b], w.id)
          )
        )
      )
    );
  }

  const straksLijst = h('div', { class: 'duel-straks' },
    h('h3', null, 'Straks aan de beurt'),
    straks.length
      ? h('ol', null, straks.map((w) =>
          h('li', null,
            h('span', { class: 'straks-meta' }, `Bord ${w.bord}`),
            h('span', null, h('b', null, bijnaam(w.a) || w.a), ' – ', h('b', null, bijnaam(w.b) || w.b))
          )))
      : h('p', { class: 'leeg' }, 'Nog niets gepland')
  );
  const top = stand.lijst.slice(0, Math.max(4, schema.kSize || 4));
  const standLijst = h('div', { class: 'duel-stand' },
    h('h3', null, 'Stand'),
    h('ol', null, top.map((r, i) =>
      h('li', { class: schema.kSize && i < schema.kSize ? 'door' : '' },
        h('span', { class: 'pos' }, i + 1),
        h('span', { class: 'nm' }, bijnaam(r.naam) || r.naam),
        h('span', { class: 'pt' }, `${r.pnt} pnt`)
      )))
  );

  const st = statistieken();
  const recordLijst = h('div', { class: 'duel-records' },
    h('h3', null, 'Records van de avond'),
    h('ul', null,
      h('li', null, h('span', null, "Meeste 180's"), h('b', null, st.meeste ? `${roepnaam(st.meeste.naam)} · ${st.meeste.n}` : '–')),
      h('li', null, h('span', null, 'Hoogste finish'), h('b', null, st.hoogste ? `${st.hoogste.waarde} · ${roepnaam(st.hoogste.naam)}` : '–'))
    )
  );
  const qr = qrSvg(websiteUrl());
  const qrBlok = qr ? h('div', { class: 'duel-qr' }, qr, h('span', null, 'Stem en kijk mee')) : null;

  $('#duel-scherm').replaceChildren(kop, midden, h('footer', { class: 'duel-voet' }, straksLijst, recordLijst, standLijst, qrBlok));
  renderKlok();

  // Nieuwe wedstrijd op een bord: grote intro, één voor één.
  for (const w of nieuw) duelIntro(w, { automatisch: true });
}

function volledigScherm() {
  const el = document.documentElement;
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => toast('Volledig scherm is hier niet beschikbaar.', true));
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else toast('Volledig scherm is hier niet beschikbaar.', true);
  } catch {
    toast('Volledig scherm is hier niet beschikbaar.', true);
  }
}

// VS of, als de wedstrijd bezig is, de live legstand.
function duelMidden(w) {
  const live = liveStand(w);
  if (!live) return h('span', { class: 'duel-vs', 'aria-label': 'tegen' }, 'VS');
  const tekst = `${live[w.a]}-${live[w.b]}`;
  state.duelScores ||= {};
  const veranderd = state.duelScores[w.id] !== undefined && state.duelScores[w.id] !== tekst;
  state.duelScores[w.id] = tekst;
  return h('div', { class: 'duel-score' + (veranderd ? ' gewijzigd' : ''), 'aria-label': `Stand ${live[w.a]} tegen ${live[w.b]} in legs` },
    h('span', { class: 'live-label' }, 'Live'),
    h('span', { class: 'legs' }, h('b', null, live[w.a]), h('i', null, '–'), h('b', null, live[w.b])),
    h('span', { class: 'legs-label' }, 'legs')
  );
}

function websiteUrl() {
  const eigen = state.config.websiteUrl;
  if (typeof eigen === 'string' && /^https:\/\//.test(eigen)) return eigen;
  return location.origin + location.pathname;
}

// QR-code als SVG (bibliotheek in vendor/qrcode.js). Eén keer opbouwen, daarna klonen.
const qrCache = new Map();
function qrSvg(tekst) {
  if (typeof window.qrcode !== 'function') return null;
  if (!qrCache.has(tekst)) {
    const qr = window.qrcode(0, 'M');
    qr.addData(tekst);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `-2 -2 ${n + 4} ${n + 4}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `QR-code naar ${tekst}`);
    const bg = document.createElementNS(ns, 'rect');
    for (const [k, v] of Object.entries({ x: -2, y: -2, width: n + 4, height: n + 4, fill: '#fff', rx: 1.5 })) bg.setAttribute(k, v);
    const pad = document.createElementNS(ns, 'path');
    pad.setAttribute('d', d);
    pad.setAttribute('fill', '#111315');
    svg.append(bg, pad);
    qrCache.set(tekst, svg);
  }
  return qrCache.get(tekst).cloneNode(true);
}

// Nieuwe 180 of finish: op het duelscherm een grote animatie, elders een melding.
function meldActie(actie) {
  const wie = roepnaam(actie.speler);
  if (duelModus()) {
    if (actie.soort === '180' || (actie.soort === 'finish' && actie.waarde >= 100)) {
      toonOverlay({ soort: 'actie', actie, automatisch: true });
    }
    return;
  }
  if (actie.soort === '180') toast(`🎯 180 voor ${wie}!`);
  else if (actie.waarde >= 100) toast(`🔥 Finish van ${actie.waarde} door ${wie}!`);
}

// Wachtrij voor schermvullende momenten (duel-intro, 180, hoge finish), één voor één.
const overlayRij = [];
function toonOverlay(item) {
  overlayRij.push(item);
  if (overlayRij.length === 1) volgendeOverlay();
}

function duelIntro(w, { automatisch = false } = {}) {
  toonOverlay({ soort: 'duel', w, automatisch });
}

function introScherm(w) {
  const a = spelerInfo(w.a);
  const b = spelerInfo(w.b);
  const kant = (s, k) => h('div', { class: `intro-kant intro-${k}`, style: { '--kleur': s.kleur } },
    h('span', { class: 'intro-avatar', 'aria-hidden': 'true' }, avatarInhoud(s.naam)),
    h('span', { class: 'intro-bijnaam' }, s.bijnaam || s.naam),
    s.bijnaam ? h('span', { class: 'intro-naam' }, s.naam) : null,
    s.positie ? h('span', { class: 'intro-feit' }, `#${s.positie} in de stand · ${s.rij.w} gewonnen`) : null
  );
  return {
    klasse: 'duel-intro',
    label: `${w.a} tegen ${w.b}`,
    stijl: { '--kleur-a': a.kleur, '--kleur-b': b.kleur },
    inhoud: [
      h('div', { class: 'intro-vlak intro-vlak-a' }),
      h('div', { class: 'intro-vlak intro-vlak-b' }),
      h('p', { class: 'intro-kop' }, `Bord ${w.bord} · ${wedstrijdLabel(w)}`),
      kant(a, 'a'),
      h('div', { class: 'intro-vs' }, 'VS'),
      kant(b, 'b'),
      h('p', { class: 'intro-voet' }, `First to ${w.doel} legs · game on!`),
    ],
    duur: 7000,
    confettiNa: 1300,
  };
}

function actieScherm(actie) {
  const is180 = actie.soort === '180';
  const getal = is180 ? '180' : String(actie.waarde);
  const cijfers = [...getal].map((c, i) => h('span', { style: { '--i': i } }, c));
  const stralen = h('div', { class: 'stralen', 'aria-hidden': 'true' });
  return {
    klasse: 'actie-scherm ' + (is180 ? 'is-180' : 'is-finish'),
    label: is180 ? `180 voor ${actie.speler}` : `Finish van ${actie.waarde} door ${actie.speler}`,
    stijl: { '--kleur': kleur(actie.speler) },
    inhoud: [
      stralen,
      h('div', { class: 'actie-inhoud' },
        h('p', { class: 'actie-getal', 'aria-hidden': 'true' }, cijfers),
        h('p', { class: 'actie-tekst' }, is180 ? 'One hundred and eighty!' : actie.waarde === 170 ? 'De Big Fish!' : 'Ton-plus finish!'),
        h('p', { class: 'actie-speler' }, roepnaam(actie.speler)),
        bijnaam(actie.speler) ? h('p', { class: 'actie-naam' }, actie.speler) : null
      ),
    ],
    duur: 5000,
    confettiNa: 600,
  };
}

function volgendeOverlay() {
  const item = overlayRij[0];
  if (!item) return;
  const def = item.soort === 'actie' ? actieScherm(item.actie) : introScherm(item.w);
  const terug = document.activeElement;
  const sluitKnop = h('button', { type: 'button', class: 'knop opkomst-sluit' }, 'Sluiten');
  const scherm = h('div', {
    class: def.klasse + (minderBeweging() ? ' stil' : ''),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': def.label,
    style: def.stijl,
  }, def.inhoud, sluitKnop);

  let klaar = false;
  const sluit = () => {
    if (klaar) return;
    klaar = true;
    clearTimeout(timer);
    document.removeEventListener('keydown', toets);
    scherm.classList.add('weg');
    setTimeout(() => {
      scherm.remove();
      overlayRij.shift();
      if (!overlayRij.length) terug?.focus?.({ preventScroll: true });
      volgendeOverlay();
    }, minderBeweging() ? 0 : 300);
  };
  const toets = (e) => {
    if (e.key === 'Escape') sluit();
    if (e.key === 'Tab') { e.preventDefault(); sluitKnop.focus(); }
  };
  sluitKnop.addEventListener('click', sluit);
  scherm.addEventListener('click', (e) => { if (e.target !== sluitKnop) sluit(); });
  document.addEventListener('keydown', toets);
  const timer = item.automatisch ? setTimeout(sluit, def.duur) : null;

  document.body.append(scherm);
  sluitKnop.focus({ preventScroll: true });
  setTimeout(() => { if (scherm.isConnected) confetti(scherm, item.soort === 'actie' ? 80 : 40); }, def.confettiNa);
}

/* ---------- Voorspellen ---------- */

function mijnNaam() {
  return $('#kiezer').value.trim();
}

function openVoorspelbaar(schema) {
  const poule = [...schema.poule].sort((x, y) => x.slot - y.slot || x.bord - y.bord);
  return [...poule, ...schema.ko].filter((w) => w.a && w.b && !w.vervallen && !uitslag(w.id, w.a, w.b) && !liveStand(w));
}

function renderVoorspellen(schema) {
  const lijst = state.stand.voorspellingen || [];
  const ik = mijnNaam().toLocaleLowerCase('nl-NL');
  const open = openVoorspelbaar(schema);
  const zichtbaar = state.alleVoorspellingen ? open : open.slice(0, TOON_VOORSPELLINGEN);

  $('#voorspel-lijst').replaceChildren(
    ...(zichtbaar.length
      ? zichtbaar.map((w) => {
          const hier = lijst.filter((v) => v.wedstrijd === w.id);
          const mijn = hier.find((v) => v.kiezer.toLocaleLowerCase('nl-NL') === ik)?.speler;
          const knop = (naam) => {
            const n = hier.filter((v) => v.speler === naam).length;
            return h('button', {
              type: 'button',
              class: 'voorspel-knop' + (mijn === naam ? ' gekozen' : '') + (state.raakVoorspel === w.id + naam ? ' raak' : ''),
              disabled: state.bezig,
              'aria-pressed': mijn === naam ? 'true' : 'false',
              onclick: () => voorspel(w, naam),
            }, h('span', { class: 'vk-naam' }, roepnaam(naam)), h('span', { class: 'vk-aantal' }, `${n} ${n === 1 ? 'stem' : 'stemmen'}`));
          };
          return h('div', { class: 'voorspel-rij' },
            h('span', { class: 'voorspel-meta' }, `${tijdFmt.format(w.tijd)} · Bord ${w.bord} · ${wedstrijdLabel(w)}`),
            h('div', { class: 'voorspel-paar' }, knop(w.a), h('span', { class: 'vk-vs' }, 'vs'), knop(w.b))
          );
        })
      : [h('p', { class: 'leeg' }, 'Er zijn nu geen wedstrijden om te voorspellen.')])
  );
  const meer = $('#voorspel-meer');
  meer.hidden = open.length <= TOON_VOORSPELLINGEN;
  meer.textContent = state.alleVoorspellingen ? 'Toon minder' : `Toon alle ${open.length} wedstrijden`;

  // Ranglijst: 1 punt per goed voorspelde wedstrijd.
  const alle = [...schema.poule, ...schema.ko];
  const scores = new Map();
  for (const v of lijst) {
    const w = alle.find((x) => x.id === v.wedstrijd);
    const u = w && !w.vervallen ? uitslag(w.id, w.a, w.b) : null;
    const s = scores.get(v.kiezer.toLocaleLowerCase('nl-NL')) || { naam: v.kiezer, goed: 0, beoordeeld: 0 };
    if (u) {
      s.beoordeeld++;
      if (u.winnaar === v.speler) s.goed++;
    }
    scores.set(v.kiezer.toLocaleLowerCase('nl-NL'), s);
  }
  const rang = [...scores.values()].filter((s) => s.beoordeeld).sort((x, y) => y.goed - x.goed || x.beoordeeld - y.beoordeeld || x.naam.localeCompare(y.naam, 'nl'));
  $('#voorspel-ranglijst').replaceChildren(
    ...(rang.length
      ? rang.slice(0, 10).map((s, i) =>
          h('li', { class: s.naam.toLocaleLowerCase('nl-NL') === ik ? 'ik' : '' },
            h('span', { class: 'pos' }, i + 1),
            h('span', { class: 'nm' }, s.naam),
            h('span', { class: 'pt' }, `${s.goed} van ${s.beoordeeld} goed`)
          ))
      : [h('li', { class: 'leeg' }, 'Na de eerste uitslag verschijnt hier de ranglijst.')])
  );
}

async function voorspel(w, speler) {
  const kiezer = mijnNaam();
  if (!kiezer) {
    $('#kiezer').focus();
    toast('Vul eerst bovenaan je naam in.', true);
    return;
  }
  localStorage.setItem(LS_KIEZER, kiezer);
  const markeer = () => {
    state.raakVoorspel = w.id + speler;
    setTimeout(() => { state.raakVoorspel = null; }, 800);
  };

  if (!state.apiOk) {
    const sleutel = LS_DEMO_VOORSPEL + state.config.editie;
    const lijst = leesLokaal(sleutel).filter((v) => !(v.wedstrijd === w.id && v.kiezer.toLowerCase() === kiezer.toLowerCase()));
    lijst.push({ kiezer, wedstrijd: w.id, speler });
    localStorage.setItem(sleutel, JSON.stringify(lijst));
    zetStand(demoStand());
    markeer();
    renderAlles();
    return;
  }
  state.bezig = true;
  renderVoorspellen(state.schema);
  try {
    zetStand(await api('/api/voorspel', {
      method: 'POST',
      body: JSON.stringify({ editie: state.config.editie, kiezer, wedstrijd: w.id, speler, code: $('#stemcode').value }),
    }));
    markeer();
    toast(`Voorspelling: ${roepnaam(speler)} wint.`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.bezig = false;
    renderAlles();
  }
}

/* ---------- Archief ---------- */

function renderArchief() {
  const ere = (Array.isArray(state.config.erelijst) ? state.config.erelijst : [])
    .filter((e) => e && e.jaar && e.winnaar)
    .sort((x, y) => y.jaar - x.jaar);
  $('#erelijst-blok').hidden = !ere.length;
  $('#erelijst').replaceChildren(
    ...ere.map((e) => {
      const details = [
        e.finale ? `Finale: ${e.finale}` : null,
        e.meeste180 ? `Meeste 180's: ${e.meeste180}` : null,
        e.hoogsteFinish ? `Hoogste finish: ${e.hoogsteFinish}` : null,
        e.notitie || null,
      ].filter(Boolean);
      return h('li', null,
        h('span', { class: 'jaar' }, e.jaar),
        h('div', null, h('strong', null, e.winnaar), details.length ? h('small', null, details.join(' · ')) : null)
      );
    })
  );
  const titels = new Map();
  for (const e of ere) titels.set(e.winnaar, (titels.get(e.winnaar) || 0) + 1);
  const top = [...titels].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'nl'));
  $('#titels').replaceChildren(
    ...top.map(([naam, n]) => h('li', null, h('span', { class: 'nm' }, naam), h('span', { class: 'pt' }, `${n}× kampioen`)))
  );
}

/* ---------- Beheer ---------- */

async function beheerActie(pad, body, melding) {
  try {
    zetStand(await api(`/api/beheer/${pad}`, { method: 'POST', body: JSON.stringify({ editie: state.config.editie, ...body }) }), { eigen: true });
    if (melding) toast(melding);
    renderAlles();
    return true;
  } catch (err) {
    toast(err.status === 401 || err.status === 403 ? 'Je bent niet (meer) ingelogd als beheerder.' : err.message, true);
    return false;
  }
}

async function liveLeg(w, naam, stap) {
  const huidig = liveStand(w) || { [w.a]: 0, [w.b]: 0 };
  const nieuw = { ...huidig, [naam]: Math.max(0, (huidig[naam] || 0) + stap) };
  if (nieuw[naam] >= w.doel) {
    if (!confirm(`${roepnaam(naam)} wint met ${nieuw[w.a]}-${nieuw[w.b]}. Uitslag opslaan?`)) return;
    await slaUitslagOp(w, { legsA: nieuw[w.a], legsB: nieuw[w.b] });
    return;
  }
  await beheerActie('live', { wedstrijd: w.id, spelerA: w.a, spelerB: w.b, legsA: nieuw[w.a], legsB: nieuw[w.b] });
}

async function registreer(soort, naam, w, invoer) {
  const body = { soort, speler: naam, wedstrijd: w?.id };
  if (soort === 'finish') {
    const waarde = Number(invoer?.value);
    if (!Number.isInteger(waarde) || waarde < 2 || waarde > 170) {
      toast('Vul een finish in tussen 2 en 170.', true);
      invoer?.focus();
      return;
    }
    body.waarde = waarde;
  }
  await beheerActie('actie', body, soort === '180' ? `180 voor ${roepnaam(naam)} genoteerd.` : `Finish van ${body.waarde} genoteerd.`);
}

async function slaInstellingenOp(wijzig, melding) {
  const huidig = state.stand.instellingen || { afgemeld: [], borden: {} };
  const nieuw = { afgemeld: [...huidig.afgemeld], borden: { ...huidig.borden }, ...wijzig };
  return beheerActie('instellingen', nieuw, melding);
}

function verplaatsBord(w, bord) {
  const borden = { ...(state.stand.instellingen?.borden || {}) };
  if (bord === w.bordGepland) delete borden[w.id];
  else borden[w.id] = bord;
  slaInstellingenOp({ borden }, `${w.a} – ${w.b} staat nu op bord ${bord}.`);
}

async function resetToernooi(alles) {
  const vraag = alles
    ? 'ALLES wissen: uitslagen, live-standen, 180\u2019s, finishes, afmeldingen, stemmen en voorspellingen. Weet je het zeker?'
    : 'Uitslagen, live-standen, 180\u2019s, finishes, afmeldingen en bordwissels wissen? Stemmen en voorspellingen blijven staan.';
  if (!confirm(vraag)) return;
  if (alles && !confirm('Echt alles? Dit kan niet ongedaan worden gemaakt.')) return;
  const wat = ['uitslagen', 'live', 'acties', 'instellingen'];
  if (alles) wat.push('stemmen', 'voorspellingen');
  await beheerActie('reset', { wat }, 'Gewist.');
}

function archiefTekst(schema, stand) {
  const winnaar = kampioen(schema, stand);
  if (!winnaar) return null;
  const st = statistieken();
  const f = schema.ko.find((k) => k.id === 'F');
  const u = f ? uitslag(f.id, f.a, f.b) : null;
  const regel = {
    jaar: Number(state.config.editie),
    winnaar,
    ...(u ? { finale: `${f.a} – ${f.b} ${u.legs[f.a]}-${u.legs[f.b]}` } : {}),
    ...(st.meeste ? { meeste180: `${st.meeste.naam} (${st.meeste.n})` } : {}),
    ...(st.hoogste ? { hoogsteFinish: `${st.hoogste.naam} (${st.hoogste.waarde})` } : {}),
  };
  return JSON.stringify(regel, null, 2);
}

function renderBeheer(schema, stand) {
  const blok = $('#beheer');
  blok.hidden = !state.beheerder;
  if (!state.beheerder) return;
  const markeer = (e) => { e.target.dataset.gewijzigd = '1'; };

  // Live: de wedstrijden die nu bezig zijn.
  const { nu } = huidigeWedstrijden(schema);
  $('#beheer-live').replaceChildren(
    ...(nu.length
      ? nu.map((w) => {
          const live = liveStand(w) || { [w.a]: 0, [w.b]: 0 };
          const rij = (naam) => {
            const finish = h('input', {
              type: 'number', min: '2', max: '170', inputmode: 'numeric', placeholder: 'Finish',
              class: 'finish-invoer', 'aria-label': `Finish ${naam}`, oninput: markeer,
            });
            return h('div', { class: 'live-rij', style: { '--kleur': kleur(naam) } },
              h('span', { class: 'live-avatar', 'aria-hidden': 'true' }, avatarInhoud(naam)),
              h('span', { class: 'live-naam' }, h('b', null, roepnaam(naam)), bijnaam(naam) ? h('small', null, naam) : null),
              h('span', { class: 'live-legs', 'aria-label': `${live[naam]} legs` }, live[naam]),
              h('div', { class: 'live-knoppen' },
                h('button', { type: 'button', class: 'knop knop-klein', 'aria-label': `Leg terug voor ${naam}`, disabled: !live[naam], onclick: () => liveLeg(w, naam, -1) }, '−'),
                h('button', { type: 'button', class: 'knop knop-primair', onclick: () => liveLeg(w, naam, 1) }, '+1 leg')
              ),
              h('div', { class: 'live-extra' },
                h('button', { type: 'button', class: 'knop knop-klein knop-180', onclick: () => registreer('180', naam, w) }, '180'),
                finish,
                h('button', { type: 'button', class: 'knop knop-klein', onclick: () => registreer('finish', naam, w, finish) }, 'Finish')
              )
            );
          };
          const kop = h('div', { class: 'live-kop' }, h('span', { class: 'bord-nr' }, `Bord ${w.bord}`), h('span', null, `${wedstrijdLabel(w)} · first to ${w.doel}`));
          const fluit = scheidsInfo(w);
          if (fluit) {
            const regel = (naam) => h('div', { class: 'live-rij gefloten', style: { '--kleur': kleur(naam) } },
              h('span', { class: 'live-avatar', 'aria-hidden': 'true' }, avatarInhoud(naam)),
              h('span', { class: 'live-naam' }, h('b', null, roepnaam(naam)), h('small', null, `nog ${fluit.per[naam].rest}${fluit.per[naam].aan ? ' · aan de beurt' : ''}`)),
              h('span', { class: 'live-legs' }, fluit.per[naam].legs)
            );
            return h('article', { class: 'live-kaart' }, kop, regel(w.a), regel(w.b),
              h('p', { class: 'live-noot' }, 'Een scheidsrechter fluit deze wedstrijd; de stand komt automatisch binnen.'));
          }
          return h('article', { class: 'live-kaart' }, kop, rij(w.a), rij(w.b));
        })
      : [h('p', { class: 'leeg' }, 'Er is nu geen wedstrijd bezig.')])
  );

  // Laatste 180's en finishes, met ongedaan maken.
  const acties = [...(state.stand.acties || [])].reverse().slice(0, 8);
  $('#beheer-acties').replaceChildren(
    ...(acties.length
      ? acties.map((x) =>
          h('li', null,
            h('span', { class: 'actie-soort' }, x.soort === '180' ? '180' : `Finish ${x.waarde}`),
            h('span', { class: 'nm' }, roepnaam(x.speler)),
            h('span', { class: 'tijd' }, x.tijd ? tijdFmt.format(new Date(x.tijd)) : ''),
            h('button', { type: 'button', class: 'knop knop-klein', onclick: () => beheerActie('actie', { id: x.id, verwijderen: true }, 'Ongedaan gemaakt.') }, 'Ongedaan maken')
          ))
      : [h('li', { class: 'leeg' }, "Nog geen 180's of finishes.")])
  );

  // Afmelden
  const weg = afgemeld();
  const vinkjes = state.config.spelers.map((s) =>
    h('label', { class: 'vinkje' },
      h('input', { type: 'checkbox', value: s.naam, checked: weg.has(s.naam), onchange: markeer }),
      h('span', null, s.naam)
    )
  );
  $('#beheer-afmelden').replaceChildren(
    h('div', { class: 'vinkjes' }, vinkjes),
    h('button', {
      type: 'button',
      class: 'knop knop-klein',
      onclick: () => {
        const lijst = vinkjes.map((l) => l.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
        slaInstellingenOp({ afgemeld: lijst }, lijst.length ? `Afgemeld: ${lijst.join(', ')}.` : 'Niemand meer afgemeld.');
      },
    }, 'Afmeldingen opslaan')
  );

  // Archief
  const tekst = archiefTekst(schema, stand);
  const archief = $('#beheer-archief');
  archief.hidden = !tekst;
  if (tekst) {
    archief.replaceChildren(
      h('h3', null, 'Voor het archief'),
      h('p', { class: 'sub' }, 'Plak dit als nieuwe regel in "erelijst" in data/toernooi.json, dan staat dit jaar volgend jaar in de erelijst.'),
      h('pre', null, tekst),
      h('button', {
        type: 'button',
        class: 'knop knop-klein',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(tekst);
            toast('Gekopieerd.');
          } catch {
            toast('Kopiëren lukt hier niet; selecteer de tekst zelf.', true);
          }
        },
      }, 'Kopiëren')
    );
  }
}

/* ---------- Scheidsrechter ---------- */

state.scheids = { invoer: '', kies: false, wedstrijd: null, laatste: null };

function scheidsBord() {
  const n = Number(localStorage.getItem(LS_SCHEIDS_BORD));
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function scheidsCode() {
  return localStorage.getItem(LS_SCHEIDS_CODE) || '';
}

function alleWedstrijden(schema) {
  return [...schema.poule, ...schema.ko];
}

// De wedstrijd die deze scheidsrechter nu fluit.
function scheidsWedstrijd(schema) {
  const alle = alleWedstrijden(schema);
  const s = state.scheids;
  if (s.laatste) {
    const w = alle.find((x) => x.id === s.laatste);
    if (w && uitslag(w.id, w.a, w.b)) return { w, afgelopen: true };
    s.laatste = null;
  }
  if (s.wedstrijd) {
    const w = alle.find((x) => x.id === s.wedstrijd);
    if (w && w.a && w.b && !w.vervallen && !uitslag(w.id, w.a, w.b)) return { w };
    s.wedstrijd = null;
  }
  const bord = scheidsBord();
  if (!bord) return null;
  const w = huidigeWedstrijden(schema).nu.find((x) => x.bord === bord);
  return w ? { w } : { leeg: true };
}

async function fluit(w, starter, beurten, vorige) {
  try {
    zetStand(await api('/api/scheids', {
      method: 'POST',
      body: JSON.stringify({
        editie: state.config.editie,
        code: scheidsCode(),
        wedstrijd: w.id,
        spelerA: w.a,
        spelerB: w.b,
        doel: w.doel,
        starter,
        beurten,
        vorige,
      }),
    }), { eigen: true });
    renderAlles();
    return true;
  } catch (err) {
    if (err.status === 409) await laadStand();
    toast(err.message, true);
    return false;
  }
}

async function gooi(w, info, p) {
  if (!geldigeScore(p)) {
    toast(`${p} kan niet met drie pijlen.`, true);
    return;
  }
  const nieuw = [...info.beurten, { s: info.aan, p }];
  let uit;
  try {
    uit = speelWedstrijd(nieuw, info.starter, w.doel);
  } catch (err) {
    toast(err.message, true);
    return;
  }
  const wie = info.aan === 'A' ? info.spelerA : info.spelerB;
  if (uit.winnaar && !confirm(`${roepnaam(wie)} wint met ${uit.legs.A}-${uit.legs.B} (${info.spelerA} – ${info.spelerB}). Klopt dat?`)) return;
  state.scheids.invoer = '';
  const ok = await fluit(w, info.starter, nieuw, info.beurten.length);
  if (!ok) return;
  if (uit.winnaar) {
    state.scheids.laatste = w.id;
    state.scheids.wedstrijd = null;
    renderScheids(state.schema);
    confetti();
  } else if (uit.laatste.uit) toast(`Leg voor ${roepnaam(wie)}! (${uit.legs.A}-${uit.legs.B})`);
  else if (uit.laatste.bust) toast(`Bust! ${roepnaam(wie)} blijft op ${uit.rest[info.aan]}.`, true);
  else if (p === 180) toast('🎯 ONE HUNDRED AND EIGHTY!');
}

async function beurtTerug(w, info) {
  if (!info.beurten.length) return;
  const ok = await fluit(w, info.starter, info.beurten.slice(0, -1), info.beurten.length);
  if (ok) {
    state.scheids.laatste = null;
    state.scheids.wedstrijd = w.id;
    toast('Vorige beurt teruggedraaid.');
  }
}

function renderScheids(schema) {
  const doelEl = document.getElementById('scheids-scherm');
  if (!doelEl || !scheidsModus() || !schema) return;
  const s = state.scheids;
  const c = state.config;
  const terug = h('a', { class: 'knop knop-klein', href: '#top' }, 'Naar de site');
  const kop = (titel, ...rechts) => h('header', { class: 'scheids-kop' }, h('strong', null, titel), h('div', { class: 'scheids-kop-knoppen' }, ...rechts, terug));

  // Niet mogelijk zonder server of zonder recht.
  if (!state.apiOk) {
    doelEl.replaceChildren(kop('Scheidsrechter'), h('p', { class: 'scheids-melding' }, 'Fluiten werkt alleen als de site online in Azure draait.'));
    return;
  }
  if (!state.stand.scheidscodeNodig && !state.beheerder) {
    doelEl.replaceChildren(kop('Scheidsrechter'), h('p', { class: 'scheids-melding' },
      'Er is nog geen scheidsrechterscode ingesteld. Log in als beheerder, of stel SCHEIDSRECHTERCODE in bij de Static Web App.'));
    return;
  }

  const keuze = scheidsWedstrijd(schema);

  // Stap 1: code en bord kiezen.
  if (!keuze || s.kies) {
    const borden = Math.max(1, Number(c.borden) || 1);
    const nu = huidigeWedstrijden(schema).nu;
    const codeVeld = state.stand.scheidscodeNodig && !state.beheerder
      ? h('label', { class: 'scheids-code' },
          h('span', null, 'Scheidsrechterscode'),
          h('input', {
            type: 'password', id: 'scheids-code', value: scheidsCode(), autocomplete: 'off',
            oninput: (e) => {
              e.target.dataset.gewijzigd = '1';
              localStorage.setItem(LS_SCHEIDS_CODE, e.target.value.trim());
            },
          }))
      : null;
    const open = alleWedstrijden(schema).filter((w) => w.a && w.b && !w.vervallen && !uitslag(w.id, w.a, w.b));
    doelEl.replaceChildren(
      kop('Scheidsrechter'),
      h('div', { class: 'scheids-start' },
        h('p', { class: 'sub' }, 'Kies het bord dat je fluit. Je voert per beurt de gegooide score in; de stand verschijnt meteen op de site en de beamer.'),
        codeVeld,
        h('div', { class: 'scheids-borden' },
          [...Array(borden).keys()].map((i) => {
            const bord = i + 1;
            const w = nu.find((x) => x.bord === bord);
            return h('button', {
              type: 'button',
              class: 'scheids-bord-knop' + (scheidsBord() === bord ? ' gekozen' : ''),
              onclick: () => {
                localStorage.setItem(LS_SCHEIDS_BORD, String(bord));
                Object.assign(s, { kies: false, wedstrijd: null, laatste: null, invoer: '' });
                renderScheids(state.schema);
              },
            }, h('b', null, `Bord ${bord}`), h('span', null, w ? `${roepnaam(w.a)} – ${roepnaam(w.b)}` : 'Geen wedstrijd'));
          })
        ),
        open.length
          ? h('details', { class: 'scheids-andere' },
              h('summary', null, 'Andere wedstrijd fluiten'),
              h('div', null, open.map((w) =>
                h('button', {
                  type: 'button',
                  class: 'knop knop-klein',
                  onclick: () => {
                    localStorage.setItem(LS_SCHEIDS_BORD, String(w.bord));
                    Object.assign(s, { kies: false, wedstrijd: w.id, laatste: null, invoer: '' });
                    renderScheids(state.schema);
                  },
                }, `${wedstrijdLabel(w)} · ${roepnaam(w.a)} – ${roepnaam(w.b)}`)
              ))
            )
          : null
      )
    );
    return;
  }

  const wissel = h('button', { type: 'button', class: 'knop knop-klein', onclick: () => { s.kies = true; renderScheids(state.schema); } }, 'Ander bord');

  if (keuze.leeg) {
    doelEl.replaceChildren(kop(`Bord ${scheidsBord()}`, wissel), h('p', { class: 'scheids-melding' }, 'Er staat nu geen wedstrijd op dit bord.'));
    return;
  }

  const w = keuze.w;
  const titel = `Bord ${w.bord} · ${wedstrijdLabel(w)} · first to ${w.doel}`;

  // Afgelopen: felicitatie, met terugdraaien voor een vergissing.
  if (keuze.afgelopen) {
    const u = uitslag(w.id, w.a, w.b);
    const info = scheidsInfo(w);
    doelEl.replaceChildren(
      kop(titel, wissel),
      h('div', { class: 'scheids-klaar' },
        h('span', { class: 'beker', 'aria-hidden': 'true' }, '🏆'),
        h('strong', null, `${roepnaam(u.winnaar)} wint!`),
        h('span', { class: 'scheids-uitslag' }, `${w.a} ${u.legs[w.a]} – ${u.legs[w.b]} ${w.b}`),
        h('button', { type: 'button', class: 'knop knop-primair', onclick: () => { s.laatste = null; renderScheids(state.schema); } }, 'Volgende wedstrijd op dit bord'),
        info ? h('button', { type: 'button', class: 'knop knop-klein', onclick: () => beurtTerug(w, info) }, '↶ Vergissing: laatste beurt terug') : null
      )
    );
    return;
  }

  const info = scheidsInfo(w);

  // Wie begint?
  if (!info) {
    const handmatig = liveStand(w);
    doelEl.replaceChildren(
      kop(titel, wissel),
      h('div', { class: 'scheids-wie' },
        h('p', null, 'Wie begint? (wie won de bull-off)'),
        handmatig && (handmatig[w.a] || handmatig[w.b]) ? h('p', { class: 'sub' }, 'Let op: de beheerder hield deze wedstrijd al met de hand bij; die stand wordt vervangen.') : null,
        h('div', { class: 'scheids-wie-knoppen' },
          [['A', w.a], ['B', w.b]].map(([k, naam]) =>
            h('button', { type: 'button', class: 'scheids-wie-knop', style: { '--kleur': kleur(naam) }, onclick: () => fluit(w, k, [], 0) },
              h('span', { class: 'live-avatar', 'aria-hidden': 'true' }, avatarInhoud(naam)),
              h('b', null, roepnaam(naam)),
              bijnaam(naam) ? h('small', null, naam) : null
            ))
        )
      )
    );
    return;
  }

  // Score invoeren.
  const aanNaam = info.aan === 'A' ? info.spelerA : info.spelerB;
  const rest = info.rest[info.aan];
  const paneel = (naam) => {
    const p = info.per[naam];
    return h('div', { class: 'scheids-speler' + (p.aan ? ' aan' : ''), style: { '--kleur': kleur(naam) } },
      h('span', { class: 'sp-naam' }, roepnaam(naam)),
      h('span', { class: 'sp-rest' }, p.rest),
      h('span', { class: 'sp-legs' }, `Legs ${p.legs}`, p.gem ? ` · gem. ${String(p.gem).replace('.', ',')}` : ''),
      p.aan && UITGOOI[p.rest] ? h('span', { class: 'sp-uitgooi' }, UITGOOI[p.rest]) : null
    );
  };
  const invoerWaarde = s.invoer === '' ? null : Number(s.invoer);
  const druk = (cijfer) => {
    const nieuw = (s.invoer + cijfer).replace(/^0+(?=\d)/, '');
    if (Number(nieuw) > 180) return;
    s.invoer = nieuw;
    renderScheids(state.schema);
  };
  const toetsen = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((t) =>
    h('button', { type: 'button', class: 'toets', onclick: () => druk(t) }, t));
  toetsen.push(
    h('button', { type: 'button', class: 'toets toets-wis', 'aria-label': 'Wissen', onclick: () => { s.invoer = s.invoer.slice(0, -1); renderScheids(state.schema); } }, '⌫'),
    h('button', { type: 'button', class: 'toets', onclick: () => druk('0') }, '0'),
    h('button', {
      type: 'button',
      class: 'toets toets-ok',
      disabled: invoerWaarde === null,
      onclick: () => gooi(w, info, invoerWaarde),
    }, 'OK')
  );
  const geschiedenis = info.beurten.slice(-6).reverse().map((b) =>
    h('li', null, h('span', null, roepnaam(b.s === 'A' ? info.spelerA : info.spelerB)), h('b', null, b.p))
  );

  doelEl.replaceChildren(
    kop(titel, wissel),
    h('div', { class: 'scheids-spelers' }, paneel(w.a), paneel(w.b)),
    h('div', { class: 'scheids-invoer' },
      h('span', { class: 'si-label' }, `Score voor ${roepnaam(aanNaam)}`),
      h('span', { class: 'si-waarde' + (s.invoer === '' ? ' leeg' : '') }, s.invoer === '' ? '0' : s.invoer)
    ),
    h('div', { class: 'scheids-snel' },
      geldigeUitgooi(rest) ? h('button', { type: 'button', class: 'snel snel-uit', onclick: () => gooi(w, info, rest) }, `Uit (${rest})`) : null,
      h('button', { type: 'button', class: 'snel snel-nul', onclick: () => gooi(w, info, 0) }, '0 / bust'),
      SNELSCORES.map((p) => h('button', { type: 'button', class: 'snel' + (p === 180 ? ' snel-180' : ''), onclick: () => gooi(w, info, p) }, p))
    ),
    h('div', { class: 'scheids-toetsen' }, toetsen),
    h('div', { class: 'scheids-onder' },
      h('button', { type: 'button', class: 'knop knop-klein', disabled: !info.beurten.length, onclick: () => beurtTerug(w, info) }, '↶ Vorige beurt terug'),
      !info.beurten.length
        ? h('button', { type: 'button', class: 'knop knop-klein', onclick: () => fluit(w, andereKant(info.starter), [], 0) }, 'Toch de ander laten beginnen')
        : null,
      geschiedenis.length ? h('ol', { class: 'scheids-geschiedenis' }, geschiedenis) : null
    )
  );
}

function renderSpelers() {
  const c = state.config;
  $('#spelers-lijst').replaceChildren(
    ...c.spelers.map((s, i) =>
      h('button', {
        type: 'button',
        class: 'speler-kaart',
        'data-naam': s.naam,
        style: { '--kleur': kleur(s.naam), '--i': i },
        'aria-label': `Opkomst van ${s.naam}${s.bijnaam ? ', ' + s.bijnaam : ''}`,
        onclick: (e) => opkomst(s, e.currentTarget),
      },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, avatarInhoud(s.naam), dartSvg('kaart-pijl')),
        h('span', { class: 'speler-tekst' },
          s.bijnaam ? h('em', null, s.bijnaam) : null,
          h('strong', null, s.naam),
          h('span', { class: 'opkomst-knop' }, '▶ Opkomst')
        )
      )
    )
  );
  kaartenInBeeld();
  renderArchief();

  const opties = [h('option', { value: '' }, 'Alle spelers'), ...c.spelers.map((s) => h('option', { value: s.naam }, s.naam))];
  const select = $('#filter-speler');
  select.replaceChildren(...opties);
  select.value = state.filter;
  $('#namen').replaceChildren(...c.spelers.map((s) => h('option', { value: s.naam })));
}

function renderAccount() {
  const el = $('#account');
  const link = $('#beheer-link');
  if (state.gebruiker) {
    el.replaceChildren(
      state.beheerder ? 'Beheerder · ' : `${state.gebruiker.userDetails} · `,
      h('a', { href: '/.auth/logout?post_logout_redirect_uri=/' }, 'Uitloggen')
    );
    link.hidden = true;
  } else {
    el.replaceChildren();
    link.hidden = false;
  }
}

function renderAlles() {
  const schema = bouwSchema();
  const stand = berekenStand(schema);
  vulKnockout(schema, stand);
  state.schema = schema;
  state.berekend = stand;

  renderKop(schema, stand);
  renderAftellen();
  renderMelding();
  renderStemmen(schema, stand);
  renderSchema(schema);
  renderStand(schema, stand);
  renderAccount();
  renderVoorspellen(schema);
  renderBeheer(schema, stand);
  const weg = afgemeld();
  document.querySelectorAll('.speler-kaart').forEach((k) => k.classList.toggle('afgemeld', weg.has(k.dataset.naam)));
  renderDuel(schema, stand);
  renderScheids(schema);
}

/* ---------- Start ---------- */

async function start() {
  try {
    const res = await fetch('data/toernooi.json', { cache: 'no-cache' });
    state.config = await res.json();
    maakFormats(state.config.tijdzone);
  } catch {
    document.querySelector('main').prepend(h('p', { class: 'melding' }, 'Het toernooibestand (data/toernooi.json) kon niet worden geladen.'));
    return;
  }

  $('#kiezer').value = localStorage.getItem(LS_KIEZER) || '';
  $('#kiezer').addEventListener('input', () => {
    renderStemmen(state.schema, state.berekend);
    renderVoorspellen(state.schema);
  });
  $('#voorspel-meer').addEventListener('click', () => {
    state.alleVoorspellingen = !state.alleVoorspellingen;
    renderVoorspellen(state.schema);
  });
  $('#reset-uitslagen').addEventListener('click', () => resetToernooi(false));
  $('#reset-alles').addEventListener('click', () => resetToernooi(true));
  $('#stem-form').addEventListener('submit', (e) => e.preventDefault());
  $('#filter-speler').addEventListener('change', (e) => {
    state.filter = e.target.value;
    renderSchema(state.schema);
  });

  renderSpelers();
  renderAlles();
  await laadGebruiker();
  await laadStand();

  setInterval(() => {
    renderAftellen();
    renderKlok();
  }, 1000);
  let tik = 0;
  setInterval(() => {
    tik++;
    // Duel- en scheidsrechtersscherm verversen elke 3 seconden, de gewone site elke 30.
    if (!duelModus() && !scheidsModus() && tik % (VERVERS_MS / DUEL_VERVERS_MS)) return;
    // Niet verversen terwijl de beheerder een uitslag aan het invullen is.
    const bezigMetInvoer = document.querySelector('[data-gewijzigd]');
    if (document.visibilityState === 'visible' && state.apiOk && !bezigMetInvoer) laadStand();
  }, DUEL_VERVERS_MS);
  window.addEventListener('hashchange', wisselDuel);
  // Scheidsrechter op een laptop: cijfers, Backspace en Enter.
  document.addEventListener('keydown', (e) => {
    if (!scheidsModus() || e.target.closest?.('input, select, textarea') || document.querySelector('.duel-intro, .actie-scherm')) return;
    if (/^[0-9]$/.test(e.key)) document.querySelectorAll('.toets').forEach((t) => { if (t.textContent === e.key) t.click(); });
    else if (e.key === 'Backspace') document.querySelector('.toets-wis')?.click();
    else if (e.key === 'Enter') document.querySelector('.toets-ok:not(:disabled)')?.click();
  });
  wisselDuel();
}

start();
