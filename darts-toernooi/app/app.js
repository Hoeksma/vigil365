'use strict';

/*
 * Dartstoernooi – frontend.
 * Het speelschema wordt berekend uit data/toernooi.json (round robin + knock-out).
 * Stemmen en uitslagen komen uit de API (/api/stand). Werkt de API niet
 * (bijv. lokaal zonder Functions), dan worden stemmen alleen in deze browser bewaard.
 */

const VERVERS_MS = 30000;
const DUEL_VERVERS_MS = 10000;
const LS_KIEZER = 'darts.kiezer';
const LS_DEMO = 'darts.demo.';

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
  const kSize = [2, 4].includes(Number(c.knockout)) && namen.length >= Number(c.knockout) ? Number(c.knockout) : 0;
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
  const rij = new Map(state.config.spelers.map((s) => [s.naam, { naam: s.naam, g: 0, w: 0, v: 0, lv: 0, lt: 0, pnt: 0 }]));
  const onderling = new Map();
  for (const w of schema.poule) {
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
  const klaar = schema.poule.length > 0 && schema.poule.every((w) => uitslag(w.id, w.a, w.b));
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

function demoStand() {
  const raw = localStorage.getItem(LS_DEMO + state.config.editie);
  const stemmen = raw ? JSON.parse(raw) : [];
  const tellingen = {};
  for (const s of stemmen) tellingen[s.speler] = (tellingen[s.speler] || 0) + 1;
  return { tellingen, stemmen, uitslagen: {}, aantalStemmen: stemmen.length, opslag: 'browser' };
}

async function laadStand() {
  try {
    state.stand = await api(`/api/stand?editie=${encodeURIComponent(state.config.editie)}`);
    state.apiOk = true;
  } catch (err) {
    if (err.vanApi) {
      toast(err.message, true);
      return;
    }
    state.apiOk = false;
    state.stand = demoStand();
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
      return h('button', {
        type: 'button',
        role: 'listitem',
        class: klassen.join(' '),
        disabled: gesloten || state.bezig,
        'aria-label': `Stem op ${s.naam}, nu ${n} ${n === 1 ? 'stem' : 'stemmen'}`,
        onclick: () => stem(s.naam),
      },
        state.raak === s.naam ? dartSvg('stem-pijl') : null,
        h('span', { class: 'stem-naam' }, (winnaar === s.naam ? '🏆 ' : '') + s.naam),
        h('span', { class: 'stem-bijnaam' }, s.bijnaam ? `"${s.bijnaam}"` : '\u00a0'),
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
    state.stand = demoStand();
    renderAlles();
    toast(`Stem op ${speler} bewaard (alleen in deze browser).`);
    return;
  }

  state.bezig = true;
  renderAlles();
  try {
    state.stand = await api('/api/stem', {
      method: 'POST',
      body: JSON.stringify({ editie: state.config.editie, kiezer, speler, code: $('#stemcode').value }),
    });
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
  const u = uitslag(w.id, w.a, w.b);
  const bekend = Boolean(w.a && w.b);
  const klassen = ['wedstrijd'];
  if (u) klassen.push('gespeeld');
  if (markeer) klassen.push('markeer');

  const meta = h('div', { class: 'wedstrijd-meta' },
    h('span', null, `${w.tijd ? tijdFmt.format(w.tijd) : ''} · Bord ${w.bord}`),
    u ? h('span', { class: 'status-gespeeld' }, 'Gespeeld') : h('span', null, `First to ${w.doel}`)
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
      duel.append(h('span', { class: 'score' + (u && u.winnaar === naam ? ' winnaar' : '') }, u ? u.legs[naam] : '–'));
    }
  }
  kaart.append(duel);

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
    state.stand = await api('/api/beheer/uitslag', { method: 'POST', body: JSON.stringify(body) });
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
  $('#stand-body').replaceChildren(
    ...stand.lijst.map((r, i) => {
      const saldo = r.lv - r.lt;
      return h('tr', { class: schema.kSize && i < schema.kSize ? 'door' : '' },
        h('td', null, i + 1),
        h('td', { class: 'links' }, h('strong', null, r.naam), bijnaam(r.naam) ? h('span', { class: 'bijnaam' }, bijnaam(r.naam)) : null),
        h('td', null, r.g),
        h('td', null, r.w),
        h('td', null, r.v),
        h('td', null, `${r.lv}-${r.lt}`),
        h('td', null, saldo > 0 ? `+${saldo}` : saldo),
        h('td', { class: 'pnt' }, r.pnt)
      );
    })
  );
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

function wedstrijdLabel(w) {
  return w.soort === 'poule' ? `Ronde ${w.ronde}` : w.titel;
}

// Per bord de eerste wedstrijd die nog niet gespeeld is; daarna de wachtrij.
function huidigeWedstrijden(schema) {
  const poule = [...schema.poule].sort((x, y) => x.slot - y.slot || x.bord - y.bord);
  const open = [...poule, ...schema.ko].filter((w) => w.a && w.b && !uitslag(w.id, w.a, w.b));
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

function duelKant(naam, kant) {
  const s = spelerInfo(naam);
  const regels = [];
  if (s.positie) regels.push(`#${s.positie} · ${s.rij.w}W ${s.rij.v}V`);
  if (s.stemmen) regels.push(`${s.stemmen} ${s.stemmen === 1 ? 'stem' : 'stemmen'}`);
  return h('div', { class: `duel-kant duel-${kant}`, style: { '--kleur': s.kleur } },
    h('span', { class: 'duel-avatar', 'aria-hidden': 'true' }, initialen(s.naam)),
    s.bijnaam ? h('span', { class: 'duel-bijnaam' }, s.bijnaam) : null,
    h('span', { class: 'duel-naam' }, s.naam),
    regels.length ? h('span', { class: 'duel-feit' }, regels.join(' · ')) : null
  );
}

function renderKlok() {
  const el = document.getElementById('duel-klok');
  if (el && tijdFmt) el.textContent = tijdFmt.format(new Date());
}

function wisselDuel() {
  const aan = duelModus();
  document.body.classList.toggle('duel-modus', aan);
  $('#duel-scherm').hidden = !aan;
  if (aan) {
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
            duelKant(w.a, 'a'),
            h('span', { class: 'duel-vs', 'aria-label': 'tegen' }, 'VS'),
            duelKant(w.b, 'b')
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

  $('#duel-scherm').replaceChildren(kop, midden, h('footer', { class: 'duel-voet' }, straksLijst, standLijst));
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

// Grote duel-intro: beide spelers vliegen binnen, VS knalt ertussen.
const introRij = [];
function duelIntro(w, { automatisch = false } = {}) {
  introRij.push({ w, automatisch });
  if (introRij.length === 1) volgendeIntro();
}

function volgendeIntro() {
  const item = introRij[0];
  if (!item) return;
  const { w, automatisch } = item;
  const a = spelerInfo(w.a);
  const b = spelerInfo(w.b);
  const terug = document.activeElement;

  const kant = (s, k) => h('div', { class: `intro-kant intro-${k}`, style: { '--kleur': s.kleur } },
    h('span', { class: 'intro-avatar', 'aria-hidden': 'true' }, initialen(s.naam)),
    h('span', { class: 'intro-bijnaam' }, s.bijnaam || s.naam),
    s.bijnaam ? h('span', { class: 'intro-naam' }, s.naam) : null,
    s.positie ? h('span', { class: 'intro-feit' }, `#${s.positie} in de stand · ${s.rij.w} gewonnen`) : null
  );
  const sluitKnop = h('button', { type: 'button', class: 'knop opkomst-sluit' }, 'Sluiten');
  const scherm = h('div', {
    class: 'duel-intro' + (minderBeweging() ? ' stil' : ''),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `${w.a} tegen ${w.b}`,
    style: { '--kleur-a': a.kleur, '--kleur-b': b.kleur },
  },
    h('div', { class: 'intro-vlak intro-vlak-a' }),
    h('div', { class: 'intro-vlak intro-vlak-b' }),
    h('p', { class: 'intro-kop' }, `Bord ${w.bord} · ${wedstrijdLabel(w)}`),
    kant(a, 'a'),
    h('div', { class: 'intro-vs' }, 'VS'),
    kant(b, 'b'),
    h('p', { class: 'intro-voet' }, `First to ${w.doel} legs · game on!`),
    sluitKnop
  );

  let klaar = false;
  const sluit = () => {
    if (klaar) return;
    klaar = true;
    clearTimeout(timer);
    document.removeEventListener('keydown', toets);
    scherm.classList.add('weg');
    setTimeout(() => {
      scherm.remove();
      introRij.shift();
      if (!introRij.length) terug?.focus?.({ preventScroll: true });
      volgendeIntro();
    }, minderBeweging() ? 0 : 300);
  };
  const toets = (e) => {
    if (e.key === 'Escape') sluit();
    if (e.key === 'Tab') { e.preventDefault(); sluitKnop.focus(); }
  };
  sluitKnop.addEventListener('click', sluit);
  scherm.addEventListener('click', (e) => { if (e.target !== sluitKnop) sluit(); });
  document.addEventListener('keydown', toets);
  const timer = automatisch ? setTimeout(sluit, 7000) : null;

  document.body.append(scherm);
  sluitKnop.focus({ preventScroll: true });
  setTimeout(() => { if (scherm.isConnected) confetti(scherm, 40); }, 1300);
}

function renderSpelers() {
  const c = state.config;
  $('#spelers-lijst').replaceChildren(
    ...c.spelers.map((s, i) =>
      h('button', {
        type: 'button',
        class: 'speler-kaart',
        style: { '--kleur': kleur(s.naam), '--i': i },
        'aria-label': `Opkomst van ${s.naam}${s.bijnaam ? ', ' + s.bijnaam : ''}`,
        onclick: (e) => opkomst(s, e.currentTarget),
      },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initialen(s.naam), dartSvg('kaart-pijl')),
        h('span', { class: 'speler-tekst' },
          s.bijnaam ? h('em', null, s.bijnaam) : null,
          h('strong', null, s.naam),
          h('span', { class: 'opkomst-knop' }, '▶ Opkomst')
        )
      )
    )
  );
  kaartenInBeeld();
  const ere = Array.isArray(c.erelijst) ? c.erelijst : [];
  $('#erelijst-blok').hidden = !ere.length;
  $('#erelijst').replaceChildren(
    ...[...ere].sort((a, b) => b.jaar - a.jaar).map((e) => h('li', null, h('span', null, e.jaar), e.winnaar))
  );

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
  renderDuel(schema, stand);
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
  $('#kiezer').addEventListener('input', () => renderStemmen(state.schema, state.berekend));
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
    // Het duelscherm ververst elke 10 seconden, de gewone site elke 30.
    if (!duelModus() && tik % (VERVERS_MS / DUEL_VERVERS_MS)) return;
    // Niet verversen terwijl de beheerder een uitslag aan het invullen is.
    const bezigMetInvoer = document.querySelector('.score-invoer[data-gewijzigd]');
    if (document.visibilityState === 'visible' && state.apiOk && !bezigMetInvoer) laadStand();
  }, DUEL_VERVERS_MS);
  window.addEventListener('hashchange', wisselDuel);
  wisselDuel();
}

start();
