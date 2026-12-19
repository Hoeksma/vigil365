'use strict';

const { app } = require('@azure/functions');
const h = require('../lib/hulp');
const opslag = require('../lib/opslag');

// POST /api/voorspel  { editie, kiezer, wedstrijd, speler, code? }
// Voorspel de winnaar van één wedstrijd. Kan tot de wedstrijd begint
// (zodra er een live-stand of uitslag is, is voorspellen gesloten).
app.http('voorspel', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'voorspel',
  handler: async (request, context) => {
    const body = await h.leesJson(request);
    if (!body) return h.fout(400, 'Ongeldig verzoek.');
    const ed = h.editie(body.editie);
    const kiezer = h.naam(body.kiezer);
    const speler = h.naam(body.speler);
    const wedstrijd = h.wedstrijdId(body.wedstrijd);
    if (!ed) return h.fout(400, 'Ongeldige editie.');
    if (!kiezer) return h.fout(400, 'Vul je naam in (maximaal 40 tekens).');
    if (!wedstrijd || !speler) return h.fout(400, 'Kies een wedstrijd en een speler.');

    const code = process.env.STEMCODE;
    if (code && !h.gelijk(String(body.code ?? '').trim(), code)) return h.fout(403, 'De stemcode klopt niet.');

    try {
      const T = opslag.TABELLEN;
      const [uitslag, live] = await Promise.all([opslag.haal(T.uitslagen, ed, wedstrijd), opslag.haal(T.live, ed, wedstrijd)]);
      if (uitslag || live) return h.fout(403, 'Deze wedstrijd is al begonnen.');
      await opslag.bewaar(T.voorspellingen, {
        partitionKey: ed,
        rowKey: `${h.sleutel(kiezer)}~${wedstrijd}`,
        kiezer,
        wedstrijd,
        speler,
        tijd: new Date().toISOString(),
      });
      return h.json(200, await h.stand(ed));
    } catch (err) {
      context.error('Voorspelling opslaan mislukt', err);
      return h.fout(500, 'Je voorspelling kon niet worden opgeslagen.');
    }
  },
});
