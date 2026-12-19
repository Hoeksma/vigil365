# Oudejaars Dartstoernooi

Website voor het jaarlijkse dartstoernooi van de vriendengroep, gemaakt voor
**Azure Static Web Apps** (gratis abonnement is genoeg).

- **Stemmen** op wie de kampioen wordt: één stem per naam, aanpasbaar tot het stemmen sluit.
  Na de finale zie je wie het goed voorspeld had.
- **Speelschema**: iedereen speelt één keer tegen iedereen, verdeeld over de borden met
  geschatte tijden. Daarna halve finales en finale (of alleen een finale).
  Filter op een speler om alleen diens wedstrijden te zien.
- **Duelscherm voor de beamer** (`/#duel`): per bord groot wie er nu tegen wie gooit, wie straks
  aan de beurt is en de stand. Ververst elke 10 seconden; zodra de beheerder een uitslag invoert,
  verschijnt op dat bord het volgende duel met een grote "VS"-intro. Met de VS-knop in het
  speelschema start je die intro ook zelf.
- **Stand** van de poule, live bijgewerkt (de pagina ververst elke 30 seconden).
- **Beheer**: een beheerder logt in en vult na elke wedstrijd de legs in.
- **Opkomst** per speler: tik op een speler en de dartnaam knalt in beeld met spotlights,
  een draaiend dartbord, een pijl in de roos, confetti en de statistieken van de avond.
- Aftellen naar de avond, confetti voor de kampioen en een erelijst.

## Mappen

| Map | Inhoud |
| --- | --- |
| `app/` | De website (HTML, CSS, JavaScript, geen build nodig) |
| `app/data/toernooi.json` | **Hier pas je alles aan**: datum, locatie, spelers, format |
| `app/staticwebapp.config.json` | Routes, beveiligingsheaders, beheerdersrol |
| `api/` | Azure Functions (Node 20): stemmen en uitslagen, opslag in Azure Table Storage |
| `deploy/` | Voorbeeld van de GitHub Actions-workflow |
| `dev-server.js` | Lokaal draaien zonder Azure-tools |

## Toernooi instellen

Pas `app/data/toernooi.json` aan:

| Veld | Betekenis |
| --- | --- |
| `naam`, `editie` | Titel en jaartal. Het jaartal scheidt de stemmen en uitslagen per jaar. |
| `start`, `tijdzone` | Begintijd (ISO, met tijdzone) en tijdzone voor de weergave |
| `locatie`, `format` | Tekst op de voorpagina |
| `legsOmTeWinnen` | Legs om een poulewedstrijd te winnen (3 = best of 5) |
| `legsOmTeWinnenKnockout` | Idem voor halve finales en finale |
| `borden`, `minutenPerWedstrijd`, `pauzeVoorKnockoutMinuten` | Voor de geschatte tijden |
| `knockout` | `4` = halve finales + finale, `2` = alleen finale, `0` = nummer 1 van de poule wint |
| `stemmenSluitOp` | Tot wanneer er gestemd kan worden (standaard de begintijd) |
| `spelers` | Lijst met `naam`, `bijnaam` (dartnaam, groot in beeld bij de opkomst) en optioneel `opkomst` (titel van het opkomstnummer) |
| `erelijst` | Winnaars van eerdere jaren, bijv. `[{ "jaar": 2025, "winnaar": "Jan" }]` |

> Pas de spelerslijst niet meer aan als er al uitslagen zijn ingevoerd: het schema
> wordt uit de volgorde van de spelers berekend.

## Deployen naar Azure

1. **Opslagaccount** aanmaken (Storage account, Standard LRS). Kopieer bij *Access keys* de
   *Connection string*. De tabellen `stemmen` en `uitslagen` worden automatisch aangemaakt.
2. **Static Web App** aanmaken in de Azure portal:
   - Plan: *Free*
   - Bron: GitHub, kies deze repository en de branch
   - Build preset: *Custom*, app location `darts-toernooi/app`, API location `darts-toernooi/api`,
     output location leeg

   Azure zet dan zelf een workflow in `.github/workflows/`. Je kunt ook
   `deploy/azure-static-web-apps.yml` gebruiken (die test de API eerst).
3. **Instellingen** (Static Web App → *Environment variables*):

   | Naam | Waarde |
   | --- | --- |
   | `STORAGE_CONNECTION_STRING` | De connection string uit stap 1 (verplicht) |
   | `STEMMEN_SLUIT_OP` | Bijv. `2026-12-30T19:00:00+01:00`, de server weigert daarna stemmen |
   | `STEMCODE` | Optioneel: een code die je in de groepsapp deelt; zonder code kan niemand stemmen |
   | `STEMMEN_ANONIEM` | `true` als niet zichtbaar mag zijn wie op wie stemde (standaard zichtbaar) |

4. **Beheerder toevoegen**: Static Web App → *Role management* → *Invite*.
   Kies provider *Microsoft Entra ID* (of GitHub), vul het account in en geef de rol
   **`beheerder`**. De uitgenodigde opent de link en logt in via `/beheer` (link onderaan de site).
   Daarna verschijnen in het speelschema invoervelden voor de legs.

## Lokaal draaien

```bash
cd darts-toernooi/api && npm install && cd ..
node dev-server.js                   # http://localhost:4280
DEV_BEHEERDER=1 node dev-server.js   # als beheerder, om uitslagen in te voeren
```

Zonder `STORAGE_CONNECTION_STRING` worden gegevens in het geheugen bewaard. API-tests: `cd api && npm test`.

## Goed om te weten

- Stemmen gaat op naam, zonder account. Iemand kan dus onder een andere naam stemmen;
  gebruik `STEMCODE` als je dat lastiger wilt maken. Opnieuw stemmen met dezelfde naam
  vervangt de vorige stem.
- Uitslagen invoeren kan alleen met de rol `beheerder`; dat wordt zowel door Static Web Apps
  als door de API zelf gecontroleerd.
- Is de API onbereikbaar, dan bewaart de site stemmen alleen in de browser en meldt dat.
