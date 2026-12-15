# evcc-tesla – Tesla-Daten aus evcc München nach Supabase

**Stand:** 15.12.2026 · **Version 1.0.0** · läuft auf dem Mini-PC München (Weidmannstraße 52) neben evcc

## Ziel

Uli, 15.12.2026: *„Wir speichern alles, was evcc vom Tesla ausliest, in der DB und ändern am evcc-Frontend nichts.“*
Angezeigt wird im **Wallbox Manager** (Bereich „Mein Tesla“), zusammen mit den P30X-Ladungen aus Neukirchen.

- **Keine eigenen Tesla-Abfragen**, keine Zusatzkosten: Der Dienst liest nur evcc. evcc fragt den Tesla ohnehin.
- **evcc bleibt unverändert** (Oberfläche und `evcc.yaml`). evcc kann selbst nicht in Supabase schreiben.
- Die **Heizung** hat damit nichts zu tun – sie teilt nur dasselbe Supabase-Projekt.

## Was gespeichert wird

| evcc | Supabase | Wann |
|---|---|---|
| `/api/sessions` (evcc.db): Beginn, Ende, kWh, PV-Anteil, Dauer, Kosten, Ladestand Anfang/Ende, km-Stand | `tesla_ladung` (`ort = muenchen`, `quelle = evcc`) | beim Start alle, danach alle 10 min nur neue/geänderte |
| `/api/state`: Ladestand, Reichweite, km-Stand, Ladelimit, Ladeende (Restzeit), Klimatisierung, angesteckt, lädt | `tesla_status` (eine Zeile) | bei Änderung, spätestens alle 15 min |

- evcc fragt den Tesla nur, wenn er in München angesteckt ist (vor allem beim Laden). Sonst bleibt in `tesla_status`
  der letzte bekannte Ladestand/km-Stand stehen, nur „angesteckt/lädt“ wird nachgeführt.
- evcc meldet „unbekannt“ als 0 → gespeichert wird leer (`null`).

## Warnung bei abgelaufenem Tesla-Token

Lädt das Auto länger als **60 Minuten ohne Ladestand**, erreicht evcc den Tesla nicht – dann kann evcc weder drosseln
noch stoppen (so war es vom 23.10. bis 15.12.2026: `token expired`). Der Dienst schickt dann eine Mail an `MAIL_TO`
(höchstens alle 6 Stunden) und schreibt `WARNUNG` ins Log.

Abhilfe: neue Tokens über das MyTeslaMate-Skript erzeugen, in `C:\Users\ulibe\evcc.yaml` beim Fahrzeug `tesla`
eintragen, evcc neu starten. Das Skript in einer Eingabeaufforderung starten (Windows-Taste + R → `cmd /k powershell`),
sonst schließt sich bei einem Fehler das Fenster.

## Tabellen

`sql/tesla-tabellen.sql` – im gemeinsamen Supabase-Projekt `pflnniklvqbwjwrjswaz` **am 15.12.2026 bereits ausgeführt**.
Wiederholbar. Lesen: angemeldete App-Nutzer. Schreiben: nur service_role.

## Installation (Mini-PC München, Admin-PowerShell)

```powershell
# 1. Repo holen (einmalig) – oder vorhandenen Klon aktualisieren: git pull
cd C:\Users\ulibe
git clone https://github.com/UliBer1508/Wallbox-Backend.git
cd C:\Users\ulibe\Wallbox-Backend\evcc-tesla

# 2. Pakete und Test ohne Hardware
npm install
npm run selftest

# 3. Einstellungen: SUPABASE_SERVICE_ROLE_KEY aus C:\Users\ulibe\heizung-muenchen\collector\.env übernehmen,
#    MAIL_USER/MAIL_PASS wie im Wallbox-Backend, MAIL_TO = Empfänger der Warnung
Copy-Item .env.example .env
notepad .env

# 4. Verbindung prüfen (liest nur, schreibt nichts)
npm run test-verbindung

# 5. Dienst einrichten (wie alexa-bridge-evcc, hängt an evcc)
$dir = "C:\Users\ulibe\Wallbox-Backend\evcc-tesla"
C:\nssm\nssm.exe install evcc-tesla "C:\Program Files\nodejs\node.exe" index.js
C:\nssm\nssm.exe set evcc-tesla AppDirectory $dir
C:\nssm\nssm.exe set evcc-tesla DependOnService evcc
C:\nssm\nssm.exe set evcc-tesla AppStdout "$dir\evcc-tesla.log"
C:\nssm\nssm.exe set evcc-tesla AppStderr "$dir\evcc-tesla.log"
C:\nssm\nssm.exe set evcc-tesla AppRotateFiles 1
C:\nssm\nssm.exe set evcc-tesla AppRotateBytes 1048576
C:\nssm\nssm.exe set evcc-tesla Start SERVICE_AUTO_START
C:\nssm\nssm.exe start evcc-tesla

# 6. Log ansehen – beim ersten Start: "… Ladung(en) nach Supabase übertragen"
Get-Content "$dir\evcc-tesla.log" -Tail 20
```

Der Dienst läuft als `LocalSystem` (NSSM-Standard), wie evcc. Der Dienste-Monitor (Port 7071) erkennt ihn automatisch.

**Wichtig bei evcc-Updates:** `net stop evcc` stoppt `alexa-bridge-evcc` **und** `evcc-tesla` mit (Abhängigkeit).
Danach alle drei wieder starten: `net start evcc`, `net start alexa-bridge-evcc`, `net start evcc-tesla`.

## Dateien

| Datei | Zweck |
|---|---|
| `index.js` | Start als Dienst, liest `.env`; `--test` prüft evcc und Supabase ohne zu schreiben |
| `tesla.js` | Umwandlung evcc → Tabellen, Abgleich, Warnung |
| `supabase.js` | Supabase-REST ohne Zusatzpakete |
| `selftest.js` | 9 Tests mit echten evcc-Antworten vom 15.12.2026 (`npm run selftest`) |
| `sql/tesla-tabellen.sql` | Tabellen `tesla_ladung`, `tesla_status` |
| `.env.example` | Vorlage |

## Nächste Schritte

1. Wallbox-Backend Neukirchen: P30X-Ladungen nach `tesla_ladung` (`ort = neukirchen`, `quelle = wallbox-backend`).
2. Wallbox Manager: Bereich „Mein Tesla“ (letzter Stand + Ladungen beider Standorte).
