# Oudejaars Dartstoernooi

Website voor het jaarlijkse dartstoernooi van de vriendengroep, gemaakt voor
**Azure Static Web Apps** (gratis abonnement is genoeg).

- **Stemmen** op wie de kampioen wordt: één stem per naam, aanpasbaar tot het stemmen sluit.
  Na de finale zie je wie het goed voorspeld had.
- **Speelschema**: iedereen speelt één keer tegen iedereen, verdeeld over de borden met
  geschatte tijden. Daarna halve finales en finale (of alleen een finale).
  Filter op een speler om alleen diens wedstrijden te zien.
- **Duelscherm voor de beamer** (`/#duel`): per bord groot wie er nu tegen wie gooit, wie straks
  aan de beurt is en de stand. Ververst elke 3 seconden; zodra de beheerder een uitslag invoert,
  verschijnt op dat bord het volgende duel met een grote "VS"-intro. Tijdens een wedstrijd staat de
  live legstand tussen de spelers; onderin staan de records van de avond en een **QR-code** naar de site. Met de VS-knop in het
  speelschema start je die intro ook zelf.
- **Stand** van de poule, live bijgewerkt (de pagina ververst elke 30 seconden).
- **Voorspellen per wedstrijd**: tik op wie er volgens jou wint, tot de wedstrijd begint.
  Elke goede voorspelling is een punt; er is een ranglijst van de beste voorspellers.
- **Scheidsrechter** (`/#scheidsrechter`, op een telefoon bij het bord): kies je bord, tik wie
  begint en voer per beurt de score in (snelknoppen, cijfertoetsen of het toetsenbord van een laptop).
  De site rekent 501 met dubbel uit, herkent bust, telt legs, noteert 180's en finishes vanzelf en
  geeft een uitgooi-tip. Het duelscherm toont live de resterende score van beide spelers. Bij de
  winnende leg wordt de uitslag automatisch opgeslagen; een verkeerde beurt draai je terug met
  *Vorige beurt terug* (ook nadat de wedstrijd klaar is). Iedereen met de **scheidsrechterscode** kan fluiten,
  zonder account.
- **Beheer** (op de telefoon bij het bord, als er geen scheidsrechter is):
  - live legstand bijhouden met **+1 leg**; bij de winnende leg wordt de uitslag opgeslagen
  - **180's** en **finishes** noteren (met ongedaan maken); die verschijnen in de stand en als
    grote animatie op het duelscherm (180, en finishes van 100 of meer)
  - een speler **afmelden** (diens wedstrijden vervallen en tellen niet mee)
  - een wedstrijd naar een **ander bord** verplaatsen (in het speelschema)
  - **opnieuw beginnen** na een proefronde (uitslagen wissen, of alles inclusief stemmen)
  - na de finale een kant-en-klare regel voor de **erelijst**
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
| `websiteUrl` | Adres voor de QR-code op het duelscherm, bijv. `https://darts.example.nl`. Leeg = het adres waarop het scherm draait. |
| `spelers` | Lijst met `naam`, `bijnaam` (dartnaam), optioneel `opkomst` (titel van het opkomstnummer) en `foto` (bijv. `img/michel.jpg`, zie `app/img/`) |
| `erelijst` | Archief van eerdere jaren, bijv. `[{ "jaar": 2025, "winnaar": "Jan", "finale": "Jan – Piet 4-2", "meeste180": "Jan (3)", "hoogsteFinish": "Piet (121)" }]`. Alleen `jaar` en `winnaar` zijn verplicht. Na de finale staat in het beheerblok een regel die je zo kunt plakken. |

> Pas de spelerslijst niet meer aan als er al uitslagen zijn ingevoerd: het schema
> wordt uit de volgorde van de spelers berekend.

## Deployen naar Azure

1. **Opslagaccount** aanmaken (Storage account, Standard LRS). Kopieer bij *Access keys* de
   *Connection string*. De tabellen (`stemmen`, `uitslagen`, `live`, `acties`, `instellingen`,
   `voorspellingen`) worden automatisch aangemaakt.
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
   | `SCHEIDSRECHTERCODE` | Optioneel: code waarmee scheidsrechters zonder account de score bijhouden; zonder code kan alleen de beheerder fluiten |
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

## Op de avond zelf

1. Zet een laptop met de beamer op `/#duel` en klik op *Volledig scherm*.
2. Bij elk bord opent iemand op de telefoon `/#scheidsrechter` (link onderaan de site), vult de
   scheidsrechterscode in en kiest het bord. Per wedstrijd: tik wie begint en voer elke beurt in.
   Na de laatste leg staat vanzelf de volgende wedstrijd van dat bord klaar.
   Liever alleen legs tellen? Dan kan de beheerder dat in het blok **Beheer** bovenaan de site.
3. Iedereen scant de QR-code om te stemmen, te voorspellen en mee te kijken.

Doe vooraf een proefronde en wis daarna alles met *Uitslagen en statistieken wissen*.

## Goed om te weten

- Stemmen gaat op naam, zonder account. Iemand kan dus onder een andere naam stemmen;
  gebruik `STEMCODE` als je dat lastiger wilt maken. Opnieuw stemmen met dezelfde naam
  vervangt de vorige stem.
- Wie de scheidsrechterscode kent, kan scores invoeren. Deel hem alleen met de scheidsrechters.
  Voeren twee telefoons tegelijk op hetzelfde bord in, dan weigert de server de tweede beurt en
  laadt die telefoon de actuele stand opnieuw.
- Uitslagen invoeren buiten het scheidsrechtersscherm kan alleen met de rol `beheerder`; dat wordt zowel door Static Web Apps
  als door de API zelf gecontroleerd.
- Is de API onbereikbaar, dan bewaart de site stemmen en voorspellingen alleen in de browser en meldt dat.
- Voorspellingen zijn altijd op naam zichtbaar (voor de ranglijst), ook als `STEMMEN_ANONIEM` aan staat.
- `app/vendor/qrcode.js` is qrcode-generator 2.0.4 van Kazuhiko Arase (MIT-licentie).
