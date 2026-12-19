'use strict';

// Opslag voor stemmen en uitslagen.
// Met STORAGE_CONNECTION_STRING gebruikt de API Azure Table Storage.
// Zonder die instelling valt hij terug op geheugen (handig lokaal; gegevens
// gaan verloren bij een herstart, dus niet bedoeld voor productie).

const { TableClient, odata } = require('@azure/data-tables');

const TABELLEN = {
  stemmen: 'stemmen',
  uitslagen: 'uitslagen',
  live: 'live',
  acties: 'acties',
  instellingen: 'instellingen',
  voorspellingen: 'voorspellingen',
};

const verbinding = process.env.STORAGE_CONNECTION_STRING || '';
const geheugen = new Map(); // tabel -> Map(key -> entity)
const klaar = new Map(); // tabel -> Promise (tabel aangemaakt)

function soort() {
  return verbinding ? 'tabel' : 'geheugen';
}

async function client(tabel) {
  const c = TableClient.fromConnectionString(verbinding, tabel, {
    allowInsecureConnection: verbinding.includes('UseDevelopmentStorage') || verbinding.includes('127.0.0.1'),
  });
  if (!klaar.has(tabel)) {
    klaar.set(
      tabel,
      c.createTable().catch((err) => {
        klaar.delete(tabel);
        if (err.statusCode !== 409) throw err; // 409 = bestaat al
      })
    );
  }
  await klaar.get(tabel);
  return c;
}

function memTabel(tabel) {
  if (!geheugen.has(tabel)) geheugen.set(tabel, new Map());
  return geheugen.get(tabel);
}

async function lijst(tabel, partitie) {
  if (!verbinding) {
    return [...memTabel(tabel).values()].filter((e) => e.partitionKey === partitie);
  }
  const c = await client(tabel);
  const uit = [];
  const iter = c.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${partitie}` } });
  for await (const e of iter) uit.push(e);
  return uit;
}

async function bewaar(tabel, entity) {
  if (!verbinding) {
    memTabel(tabel).set(`${entity.partitionKey}|${entity.rowKey}`, { ...entity });
    return;
  }
  const c = await client(tabel);
  await c.upsertEntity(entity, 'Replace');
}

async function verwijder(tabel, partitie, rij) {
  if (!verbinding) {
    memTabel(tabel).delete(`${partitie}|${rij}`);
    return;
  }
  const c = await client(tabel);
  try {
    await c.deleteEntity(partitie, rij);
  } catch (err) {
    if (err.statusCode !== 404) throw err;
  }
}

async function haal(tabel, partitie, rij) {
  if (!verbinding) return memTabel(tabel).get(`${partitie}|${rij}`) || null;
  const c = await client(tabel);
  try {
    return await c.getEntity(partitie, rij);
  } catch (err) {
    if (err.statusCode === 404) return null;
    throw err;
  }
}

// Alles van één editie in een tabel verwijderen.
async function leeg(tabel, partitie) {
  const items = await lijst(tabel, partitie);
  for (const e of items) await verwijder(tabel, partitie, e.rowKey);
  return items.length;
}

module.exports = { TABELLEN, soort, lijst, bewaar, verwijder, haal, leeg };
