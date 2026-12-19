'use strict';

// Spelregels voor 501 double out. Deze logica staat ook in app/app.js
// (functie speelWedstrijd); houd beide gelijk.

const START = 501;
// Beurtscores die met drie pijlen niet te gooien zijn.
const ONMOGELIJKE_SCORE = new Set([163, 166, 169, 172, 173, 175, 176, 178, 179]);
// Resten die niet in één beurt uit te gooien zijn (onder of gelijk aan 170).
const GEEN_UITGOOI = new Set([159, 162, 163, 165, 166, 168, 169]);

function geldigeUitgooi(score) {
  return score >= 2 && score <= 170 && !GEEN_UITGOOI.has(score);
}

function geldigeBeurt(b) {
  return (
    b && typeof b === 'object' &&
    (b.s === 'A' || b.s === 'B') &&
    Number.isInteger(b.p) && b.p >= 0 && b.p <= 180 && !ONMOGELIJKE_SCORE.has(b.p)
  );
}

const ander = (s) => (s === 'A' ? 'B' : 'A');

// Speelt alle beurten van een wedstrijd na. Gooit een Error bij een ongeldige reeks.
// Geeft de stand terug: legs, resten, wie aan de beurt is, winnaar, 180's/uitgooien en gemiddelden.
function speelWedstrijd(beurten, starter, doel) {
  const legs = { A: 0, B: 0 };
  let rest = { A: START, B: START };
  const punten = { A: 0, B: 0 };
  const aantal = { A: 0, B: 0 };
  const acties = [];
  let legStarter = starter;
  let aan = starter;
  let winnaar = null;

  beurten.forEach((b, i) => {
    if (winnaar) throw new Error('Er zijn beurten na het einde van de wedstrijd.');
    if (!geldigeBeurt(b)) throw new Error(`Beurt ${i + 1} is ongeldig.`);
    if (b.s !== aan) throw new Error(`Beurt ${i + 1} is van de verkeerde speler.`);
    const over = rest[b.s] - b.p;
    const bust = over < 0 || over === 1 || (over === 0 && !geldigeUitgooi(b.p));
    aantal[b.s]++;
    if (!bust) {
      punten[b.s] += b.p;
      if (b.p === 180) acties.push({ i, soort: '180', s: b.s });
    }
    if (!bust && over === 0) {
      acties.push({ i, soort: 'finish', s: b.s, waarde: b.p });
      legs[b.s]++;
      if (legs[b.s] >= doel) {
        winnaar = b.s;
        rest = { ...rest, [b.s]: 0 };
        return;
      }
      legStarter = ander(legStarter);
      rest = { A: START, B: START };
      aan = legStarter;
      return;
    }
    if (!bust) rest[b.s] = over;
    aan = ander(aan);
  });

  const gem = (s) => (aantal[s] ? Math.round((punten[s] / aantal[s]) * 10) / 10 : null);
  return { legs, rest, aan: winnaar ? null : aan, winnaar, acties, gemiddelde: { A: gem('A'), B: gem('B') } };
}

module.exports = { START, speelWedstrijd, geldigeBeurt, geldigeUitgooi };
