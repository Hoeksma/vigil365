'use strict';

const { app } = require('@azure/functions');
const h = require('../lib/hulp');
const opslag = require('../lib/opslag');

// POST /api/beheer/uitslag  { editie, wedstrijd, spelerA, spelerB, legsA, legsB }
//                       of  { editie, wedstrijd, verwijderen: true }
// Alleen voor de rol "beheerder". Die controle staat ook in
// staticwebapp.config.json; hier controleren we nog een keer.
app.http('uitslag', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'beheer/uitslag',
  handler: async (request, context) => {
    if (!h.isBeheerder(request)) return h.fout(403, 'Alleen beheerders kunnen uitslagen invoeren.');

    const body = await h.leesJson(request);
    if (!body) return h.fout(400, 'Ongeldig verzoek.');

    const ed = h.editie(body.editie);
    const wedstrijd = h.wedstrijdId(body.wedstrijd);
    if (!ed) return h.fout(400, 'Ongeldige editie.');
    if (!wedstrijd) return h.fout(400, 'Ongeldige wedstrijd.');

    try {
      if (body.verwijderen === true) {
        await opslag.verwijder(opslag.TABELLEN.uitslagen, ed, wedstrijd);
        await opslag.verwijder(opslag.TABELLEN.live, ed, wedstrijd);
        return h.json(200, await h.stand(ed));
      }

      const spelerA = h.naam(body.spelerA);
      const spelerB = h.naam(body.spelerB);
      const legsA = h.legs(body.legsA);
      const legsB = h.legs(body.legsB);
      if (!spelerA || !spelerB || spelerA === spelerB) return h.fout(400, 'Ongeldige spelers.');
      if (legsA === null || legsB === null || legsA === legsB) {
        return h.fout(400, 'Vul geldige legs in; een gelijkspel kan niet.');
      }

      const g = h.gebruiker(request);
      // Een definitieve uitslag vervangt de live-stand van die wedstrijd.
      await opslag.verwijder(opslag.TABELLEN.live, ed, wedstrijd);
      await opslag.bewaar(opslag.TABELLEN.uitslagen, {
        partitionKey: ed,
        rowKey: wedstrijd,
        spelerA,
        spelerB,
        legsA,
        legsB,
        door: g?.userDetails || '',
        bijgewerkt: new Date().toISOString(),
      });
      return h.json(200, await h.stand(ed));
    } catch (err) {
      context.error('Uitslag opslaan mislukt', err);
      return h.fout(500, 'De uitslag kon niet worden opgeslagen.');
    }
  },
});
