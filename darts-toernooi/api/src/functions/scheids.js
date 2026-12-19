'use strict';

const { app } = require('@azure/functions');
const h = require('../lib/hulp');
const opslag = require('../lib/opslag');
const { speelWedstrijd } = require('../lib/darts');

const T = opslag.TABELLEN;
const MAX_BEURTEN = 600;

// Mag deze aanvrager fluiten? Met SCHEIDSRECHTERCODE: iedereen met de code
// (of een beheerder). Zonder code: alleen beheerders.
function magFluiten(request, body) {
  if (h.isBeheerder(request)) return true;
  const code = process.env.SCHEIDSRECHTERCODE;
  return Boolean(code) && h.gelijk(String(body.code ?? '').trim(), code);
}

// 180's en uitgooien van deze wedstrijd gelijktrekken met de beurten.
// Elke actie krijgt een bron "wedstrijd#beurtnummer", zodat terugdraaien ze ook weghaalt.
async function synchroniseerActies(ed, wedstrijd, spelers, gewenst) {
  const prefix = `${wedstrijd}#`;
  const bestaand = (await opslag.lijst(T.acties, ed)).filter((a) => typeof a.bron === 'string' && a.bron.startsWith(prefix));
  const wilBron = new Map(gewenst.map((a) => [`${prefix}${a.i}:${a.soort}`, a]));
  for (const a of bestaand) {
    if (!wilBron.has(a.bron)) await opslag.verwijder(T.acties, ed, a.rowKey);
  }
  const heb = new Set(bestaand.map((a) => a.bron));
  for (const [bron, a] of wilBron) {
    if (heb.has(bron)) continue;
    await opslag.bewaar(T.acties, {
      partitionKey: ed,
      rowKey: h.nieuwId(),
      soort: a.soort,
      speler: spelers[a.s],
      ...(a.waarde ? { waarde: a.waarde } : {}),
      wedstrijd,
      bron,
      tijd: new Date().toISOString(),
    });
  }
}

// POST /api/scheids
// { editie, code?, wedstrijd, spelerA, spelerB, doel, starter: "A"|"B", beurten: [{ s: "A"|"B", p: 0-180 }], vorige }
// "vorige" is het aantal beurten dat de scheidsrechter kende; klopt dat niet,
// dan heeft iemand anders tussendoor iets ingevoerd (409).
app.http('scheids', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'scheids',
  handler: async (request, context) => {
    const body = await h.leesJson(request);
    if (!body) return h.fout(400, 'Ongeldig verzoek.');
    if (!magFluiten(request, body)) {
      return h.fout(403, process.env.SCHEIDSRECHTERCODE ? 'De scheidsrechterscode klopt niet.' : 'Alleen beheerders kunnen fluiten.');
    }

    const ed = h.editie(body.editie);
    const wedstrijd = h.wedstrijdId(body.wedstrijd);
    const spelerA = h.naam(body.spelerA);
    const spelerB = h.naam(body.spelerB);
    const doel = Number(body.doel);
    const starter = body.starter;
    const beurten = Array.isArray(body.beurten) ? body.beurten.map((b) => ({ s: b?.s, p: Number(b?.p) })) : null;
    const vorige = Number(body.vorige);
    if (!ed) return h.fout(400, 'Ongeldige editie.');
    if (!wedstrijd) return h.fout(400, 'Ongeldige wedstrijd.');
    if (!spelerA || !spelerB || spelerA === spelerB) return h.fout(400, 'Ongeldige spelers.');
    if (!Number.isInteger(doel) || doel < 1 || doel > 20) return h.fout(400, 'Ongeldig aantal legs.');
    if (starter !== 'A' && starter !== 'B') return h.fout(400, 'Kies wie er begint.');
    if (!beurten || beurten.length > MAX_BEURTEN) return h.fout(400, 'Ongeldige beurten.');
    if (!Number.isInteger(vorige) || vorige < 0) return h.fout(400, 'Ongeldig verzoek.');

    let uitkomst;
    try {
      uitkomst = speelWedstrijd(beurten, starter, doel);
    } catch (err) {
      return h.fout(400, err.message);
    }

    try {
      const [live, uitslag] = await Promise.all([opslag.haal(T.live, ed, wedstrijd), opslag.haal(T.uitslagen, ed, wedstrijd)]);
      const bekend = live && live.beurten ? JSON.parse(live.beurten) : [];
      if (bekend.length !== vorige) {
        return h.fout(409, 'Er is intussen op een ander toestel iets ingevoerd. De stand is ververst; probeer het opnieuw.');
      }
      if (uitslag) {
        // Alleen terugdraaien van een door de scheidsrechter gefloten wedstrijd mag nog.
        if (!live || !live.beurten || beurten.length >= bekend.length) {
          return h.fout(409, 'Deze wedstrijd heeft al een uitslag.');
        }
        await opslag.verwijder(T.uitslagen, ed, wedstrijd);
      }

      const spelers = { A: spelerA, B: spelerB };
      await synchroniseerActies(ed, wedstrijd, spelers, uitkomst.acties);

      const nu = new Date().toISOString();
      await opslag.bewaar(T.live, {
        partitionKey: ed,
        rowKey: wedstrijd,
        spelerA,
        spelerB,
        legsA: uitkomst.legs.A,
        legsB: uitkomst.legs.B,
        starter,
        doel,
        beurten: JSON.stringify(beurten),
        bijgewerkt: nu,
      });
      if (uitkomst.winnaar) {
        const g = h.gebruiker(request);
        await opslag.bewaar(T.uitslagen, {
          partitionKey: ed,
          rowKey: wedstrijd,
          spelerA,
          spelerB,
          legsA: uitkomst.legs.A,
          legsB: uitkomst.legs.B,
          door: g?.userDetails || 'scheidsrechter',
          bijgewerkt: nu,
        });
      }
      return h.json(200, await h.stand(ed));
    } catch (err) {
      context.error('Scheidsrechter opslaan mislukt', err);
      return h.fout(500, 'Opslaan is mislukt.');
    }
  },
});
