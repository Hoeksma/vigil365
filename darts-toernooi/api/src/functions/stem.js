'use strict';

const { app } = require('@azure/functions');
const h = require('../lib/hulp');
const opslag = require('../lib/opslag');

// POST /api/stem  { editie, kiezer, speler, code? }
// Eén stem per naam; opnieuw stemmen met dezelfde naam vervangt de vorige stem.
app.http('stem', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'stem',
  handler: async (request, context) => {
    const body = await h.leesJson(request);
    if (!body) return h.fout(400, 'Ongeldig verzoek.');

    const ed = h.editie(body.editie);
    const kiezer = h.naam(body.kiezer);
    const speler = h.naam(body.speler);
    if (!ed) return h.fout(400, 'Ongeldige editie.');
    if (!kiezer) return h.fout(400, 'Vul je naam in (maximaal 40 tekens).');
    if (!speler) return h.fout(400, 'Kies een speler.');

    const sluit = process.env.STEMMEN_SLUIT_OP ? Date.parse(process.env.STEMMEN_SLUIT_OP) : NaN;
    if (!Number.isNaN(sluit) && Date.now() >= sluit) {
      return h.fout(403, 'Het stemmen is gesloten.');
    }

    const code = process.env.STEMCODE;
    if (code && !h.gelijk(String(body.code ?? '').trim(), code)) {
      return h.fout(403, 'De stemcode klopt niet.');
    }

    try {
      await opslag.bewaar(opslag.TABELLEN.stemmen, {
        partitionKey: ed,
        rowKey: h.sleutel(kiezer),
        kiezer,
        speler,
        tijd: new Date().toISOString(),
      });
      return h.json(200, await h.stand(ed));
    } catch (err) {
      context.error('Stem opslaan mislukt', err);
      return h.fout(500, 'Je stem kon niet worden opgeslagen.');
    }
  },
});
