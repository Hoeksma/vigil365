'use strict';

const { app } = require('@azure/functions');
const h = require('../lib/hulp');
const opslag = require('../lib/opslag');

const T = opslag.TABELLEN;
// Finishes die met drie pijlen niet kunnen.
const ONMOGELIJK = new Set([159, 162, 163, 165, 166, 168, 169]);

// Gemeenschappelijk: alleen beheerders, geldige JSON en editie.
function beheer(naam, route, verwerk) {
  app.http(naam, {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: `beheer/${route}`,
    handler: async (request, context) => {
      if (!h.isBeheerder(request)) return h.fout(403, 'Alleen voor beheerders.');
      const body = await h.leesJson(request);
      if (!body) return h.fout(400, 'Ongeldig verzoek.');
      const ed = h.editie(body.editie);
      if (!ed) return h.fout(400, 'Ongeldige editie.');
      try {
        const fout = await verwerk(body, ed, request);
        if (fout) return fout;
        return h.json(200, await h.stand(ed));
      } catch (err) {
        context.error(`Beheer ${route} mislukt`, err);
        return h.fout(500, 'Opslaan is mislukt.');
      }
    },
  });
}

// POST /api/beheer/live  { editie, wedstrijd, spelerA, spelerB, legsA, legsB } of { editie, wedstrijd, verwijderen }
beheer('live', 'live', async (body, ed) => {
  const wedstrijd = h.wedstrijdId(body.wedstrijd);
  if (!wedstrijd) return h.fout(400, 'Ongeldige wedstrijd.');
  if (body.verwijderen === true) {
    await opslag.verwijder(T.live, ed, wedstrijd);
    return null;
  }
  const spelerA = h.naam(body.spelerA);
  const spelerB = h.naam(body.spelerB);
  const legsA = h.legs(body.legsA);
  const legsB = h.legs(body.legsB);
  if (!spelerA || !spelerB || spelerA === spelerB) return h.fout(400, 'Ongeldige spelers.');
  if (legsA === null || legsB === null) return h.fout(400, 'Ongeldige legs.');
  if (await opslag.haal(T.uitslagen, ed, wedstrijd)) return h.fout(409, 'Deze wedstrijd heeft al een uitslag.');
  await opslag.bewaar(T.live, {
    partitionKey: ed,
    rowKey: wedstrijd,
    spelerA,
    spelerB,
    legsA,
    legsB,
    bijgewerkt: new Date().toISOString(),
  });
  return null;
});

// POST /api/beheer/actie  { editie, soort: "180" | "finish", speler, waarde?, wedstrijd? } of { editie, id, verwijderen }
beheer('actie', 'actie', async (body, ed) => {
  if (body.verwijderen === true) {
    const id = typeof body.id === 'string' && /^[a-z0-9]{1,40}$/.test(body.id) ? body.id : null;
    if (!id) return h.fout(400, 'Ongeldige actie.');
    await opslag.verwijder(T.acties, ed, id);
    return null;
  }
  const soort = body.soort;
  if (soort !== '180' && soort !== 'finish') return h.fout(400, 'Onbekende actie.');
  const speler = h.naam(body.speler);
  if (!speler) return h.fout(400, 'Ongeldige speler.');
  let waarde = null;
  if (soort === 'finish') {
    waarde = Number(body.waarde);
    if (!Number.isInteger(waarde) || waarde < 2 || waarde > 170 || ONMOGELIJK.has(waarde)) {
      return h.fout(400, 'Dat is geen geldige finish (2 t/m 170).');
    }
  }
  const wedstrijd = body.wedstrijd ? h.wedstrijdId(body.wedstrijd) : null;
  await opslag.bewaar(T.acties, {
    partitionKey: ed,
    rowKey: h.nieuwId(),
    soort,
    speler,
    ...(waarde !== null ? { waarde } : {}),
    wedstrijd: wedstrijd || '',
    tijd: new Date().toISOString(),
  });
  return null;
});

// POST /api/beheer/instellingen  { editie, afgemeld: [namen], borden: { wedstrijdId: bord } }
beheer('instellingen', 'instellingen', async (body, ed) => {
  const afgemeld = Array.isArray(body.afgemeld) ? body.afgemeld.map(h.naam) : null;
  if (!afgemeld || afgemeld.length > 64 || afgemeld.some((n) => !n)) return h.fout(400, 'Ongeldige lijst afgemelde spelers.');
  const borden = {};
  const bron = body.borden && typeof body.borden === 'object' && !Array.isArray(body.borden) ? body.borden : {};
  const sleutels = Object.keys(bron);
  if (sleutels.length > 300) return h.fout(400, 'Te veel bordwijzigingen.');
  for (const k of sleutels) {
    const bord = Number(bron[k]);
    if (!h.wedstrijdId(k) || !Number.isInteger(bord) || bord < 1 || bord > 20) return h.fout(400, 'Ongeldige bordwijziging.');
    borden[k] = bord;
  }
  await opslag.bewaar(T.instellingen, {
    partitionKey: ed,
    rowKey: 'toernooi',
    afgemeld: JSON.stringify([...new Set(afgemeld)]),
    borden: JSON.stringify(borden),
    bijgewerkt: new Date().toISOString(),
  });
  return null;
});

// POST /api/beheer/reset  { editie, wat: ["uitslagen", "live", "acties", "instellingen", "stemmen", "voorspellingen"] }
const RESETBAAR = ['uitslagen', 'live', 'acties', 'instellingen', 'stemmen', 'voorspellingen'];
beheer('reset', 'reset', async (body, ed) => {
  const wat = Array.isArray(body.wat) ? body.wat : [];
  if (!wat.length || wat.some((w) => !RESETBAAR.includes(w))) return h.fout(400, 'Kies wat er gewist moet worden.');
  for (const w of new Set(wat)) await opslag.leeg(T[w], ed);
  return null;
});
