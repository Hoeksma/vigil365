'use strict';

const { app } = require('@azure/functions');
const h = require('../lib/hulp');

// GET /api/stand?editie=2026 → stemmen + uitslagen
app.http('stand', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'stand',
  handler: async (request, context) => {
    const ed = h.editie(request.query.get('editie'));
    if (!ed) return h.fout(400, 'Ongeldige editie.');
    try {
      return h.json(200, await h.stand(ed));
    } catch (err) {
      context.error('Stand ophalen mislukt', err);
      return h.fout(500, 'De stand kon niet worden opgehaald.');
    }
  },
});
