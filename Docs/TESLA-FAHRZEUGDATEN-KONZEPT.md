# Tesla-Fahrzeugdaten — Konzept-Notiz (zurückgestellt)

**Stand:** 15.12.2026 · **Status:** umgesetzt – ohne eigene Tesla-Abfragen (siehe unten)

> Ursprüngliche Notiz vom 19.06.2026 (zurückgestellt) steht darunter unverändert.

## Idee
Zusätzliche Fahrzeug-Infos vom eigenen Tesla (P30X) zur Anzeige im Admin: vor allem
**Batterie-Ladestand (SOC) und Ziel-Ladestand** — die einzige Info, die die Wallbox
selbst nicht liefert (Box weiß nur „Strom fließt", nicht „Akku 64 %, Ziel 80 %").
Dazu Lade-Status und Reichweite.

## Quelle
Tesla Fleet API über MyTeslaMate Cloud Proxy (wie im evcc-Setup München).
Nur **lesen**, kein Steuern.

## Wichtige Randbedingungen
- Funktioniert **nur für den eigenen Tesla** (P30X) — Gäste-Fahrzeuge an P30C
  nicht auslesbar (andere Marken, kein Zugang).
- **Strikt getrennt vom Lade-Daemon** — reine Anzeige-Quelle für Schicht 4,
  greift nie in Schicht 1–3 ein. Fällt sie aus, lädt das System unbeeindruckt weiter.
- **Credit-Kosten** sind der Knackpunkt: jeder Abruf kostet, Auto aufwecken kostet
  das 20-fache. Daher: nur bei angestecktem Auto, langsames Intervall (Minuten),
  letzten Wert cachen, niemals aktiv `wake_up`.

## Warum zurückgestellt
**Viel Aufwand für wenig Mehrwert** — dieselben Infos (SOC etc.) sieht Uli ohnehin
direkt in der **Tesla-App**. Lohnt sich erst, falls die Daten mal automatisiert im
Admin neben den Lade-Infos stehen sollen.

## Falls später doch
Bricht die Architektur nicht, wenn als separate Lese-Quelle gebaut. Widerspricht
aber dem Nicht-Ziel §11 (kein fahrzeugseitiges Management) — daher bewusst nur als
optionales Extra für die eigene Box, nie im Gäste-Flow.


---

## Umsetzung 15.12.2026 – „Mein Tesla“

Uli: *„Wir speichern alles, was evcc vom Tesla ausliest, in der DB und ändern am evcc-Frontend nichts.“*
*„Die Anzeige gehört in den Wallbox Manager.“* · *„Wir nehmen nur das, was evcc kann, sonst haben wir doppelte Kosten.“*

**Keine eigenen Tesla-Abfragen.** Ladestand, Reichweite, km usw. kommen aus evcc München, das den Tesla ohnehin fragt.

```
München-PC                          Supabase (gemeinsames Projekt)        PC Neukirchen
evcc → evcc-tesla  ──schreibt──►  tesla_ladung  ◄──schreibt──  Wallbox-Backend (P30X, src/tesla-sync.js)
                                  tesla_status  ──liest────►   Wallbox Manager „Mein Tesla“ (GET /api/tesla)
```

| Teil | Wo | Was |
|---|---|---|
| `evcc-tesla/` | Mini-PC München, NSSM-Dienst `evcc-tesla` | evcc-Ladungen + Stand des Autos → Supabase, Warn-Mail bei abgelaufenem Token |
| `src/tesla-sync.js` | Wallbox-Backend Neukirchen | P30X-**Gratis**-Ladungen → `tesla_ladung` (alle 5 min); Gäste/P30C nie |
| `GET /api/tesla` | Wallbox-Backend, nur Admin | Stand + Ladungen 12 Monate + Monatssummen aus Supabase |
| Bereich „Mein Tesla“ | `public/index.html`, nur nach Anmeldung | Ladestand, Reichweite, km, Monate, Ladungen (Filter München/Neukirchen) |

Weiterhin strikt getrennt vom Lade-Daemon: greift nie in Schicht 1–3 ein. Fehlt `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`
in der `.env`, ist der Teil aus; fällt Supabase aus, lädt alles normal weiter.
Ladestand/km gibt es nur von Ladungen in München – in Neukirchen kennt die Keba nur kWh und Zeit.

## Erweiterung 16.12.2026 – „Mein Tesla“ auch in evcc

Uli: *„Wir bauen das in unser GitHub und managen die Updates entsprechend.“* → Ergebnis ohne Fork: evcc ab **0.321** kann einen
eigenen lokalen Dienst unter `/ext/` einbinden und im Menü „Mehr“ verlinken. evcc bleibt das offizielle Release.

```
evcc (0.321, Port 7070)  ──/ext/──►  evcc-tesla 1.1.0 (127.0.0.1:7072)  ──liest──►  Supabase tesla_status / tesla_ladung
Menü „Mehr“ → „Mein Tesla“         ext.js + public/ext.html
```

| Teil | Wo | Was |
|---|---|---|
| `evcc-tesla/ext.js` | Mini-PC München, im Dienst `evcc-tesla` | Webserver nur auf `127.0.0.1:7072` (`EXT_PORT`), `GET /` und `GET /api/uebersicht` (60-s-Puffer) |
| `evcc-tesla/public/ext.html` | dito | Kennzahlen, Filter, Monate/Ladungen auf-/zuklappbar, hell/dunkel nach evcc-Einstellung (`settings_theme`) |
| evcc-Dienst | NSSM `AppEnvironmentExtra` | `EVCC_CUSTOM_EXT_PORT=7072`, `EVCC_CUSTOM_EXT_TITLE=Mein Tesla` |
| Wallbox Manager | `public/index.html` | „Monate“ und „Ladungen“ jetzt ebenfalls auf-/zuklappbar (zuerst zu, im Browser gemerkt) |

- Gleiche Daten und gleiche Monatslogik wie `GET /api/tesla` im Wallbox Manager (`monatsSummen`, Zeitzone Europe/Vienna).
- Pro evcc nur **ein** `/ext/`-Eintrag – weitere Seiten (z. B. Dienste-Monitor) müssten als Reiter in diese Seite.
- Einrichtung und Stolperfallen (NSSM-Arguments, PowerShell-Anführungszeichen): `evcc-tesla/README.md`, `Docs/EVCC-MUENCHEN-SETUP.md`.
