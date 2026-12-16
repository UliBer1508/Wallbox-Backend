# evcc PV-Überschussladen München – Setup-Dokumentation
**Objekt:** Weidmannstraße 52 (Mini-PC München)
**Stand:** 16. Dezember 2026
**Status:** ✅ In Betrieb · evcc 0.321.0 · Alexa-Steuerung, Dienste-Monitor, Tesla-Daten nach Supabase (`evcc-tesla`) · Seite „Mein Tesla“ im evcc-Menü · PV-Vorhersage (forecast.solar)

> Öffentliche Kopie der Projekt-Doku. Fahrzeug-ID, Tesla-clientId, Konten und Tokens stehen hier bewusst **nicht**.

---

## 1. Überblick

PV-Überschussladen für einen Tesla Model Y mit evcc, integriert mit dem FENECON-Home-Batteriesystem und dem Tesla Wall Connector Gen3.
Zusätzlich: Alexa-Sprachsteuerung, Dienste-Monitor, Tesla-Daten nach Supabase und – seit 16.12.2026 – die Seite „Mein Tesla“
direkt im evcc-Menü sowie eine PV-Vorhersage.

---

## 2. Systemübersicht

| Komponente | Details | IP-Adresse |
|---|---|---|
| PV/Batterie | FENECON Home (OpenEMS), 2× GoodWe-Wechselrichter (2 Strings, beide Süd, zusammen 10 kWp), GoodWe-Netzzähler, Hausbatterie | 192.168.188.59 |
| Wallbox | Tesla Wall Connector Gen3 (nur lesbar, nicht steuerbar) | 192.168.188.29 |
| Fahrzeug | Tesla Model Y 2024, 75 kWh, SOC-Limit 80 % | – |
| evcc-Host | Windows Mini-PC, evcc **v0.321.0** (seit 16.12.2026, vorher v0.308.1) | 192.168.188.47 |

### Wichtige Pfade auf dem evcc-PC

- Programm: `C:\Users\ulibe\.evcc\evcc.exe`
- Konfiguration: `C:\Users\ulibe\evcc.yaml`
- Datenbank: `C:\Users\ulibe\.evcc\evcc.db`
- NSSM: `C:\nssm\nssm.exe`
- Alexa-Bridge: `C:\Users\ulibe\Alexa-Bridge-evcc\`
- Dienste-Monitor: `C:\Users\ulibe\dienste-monitor\`
- evcc-tesla (inkl. Seite „Mein Tesla“): `C:\Users\ulibe\Wallbox-Backend\evcc-tesla\`
- Backup vor dem Update auf 0.321: `C:\Users\ulibe\evcc-backup-0308\` (alte `evcc.exe`, `evcc.db`, `evcc.yaml`, `evcc-vor-pvprognose.yaml`)

---

## 3. Architektur der Ladesteuerung

Der Wall Connector Gen3 kann von evcc **nicht gesteuert** werden (Template `twc3`, nur Messwerte). Geregelt wird über das
**Fahrzeug** per Tesla Fleet API über den **MyTeslaMate Cloud Proxy**.

```
FENECON (Netz/PV/Batterie) ──→ evcc ──→ MyTeslaMate Proxy ──→ Tesla Fleet API ──→ Model Y
Wall Connector Gen3 (nur Messwerte) ──→ evcc
Echo/Alexa ─→ Sinric Pro ←─ Alexa-Bridge ─→ evcc-API (Modus, Ladeziel)
evcc ─→ evcc-tesla ─→ Supabase (tesla_ladung, tesla_status) ─→ „Mein Tesla“ (evcc-Menü + Wallbox Manager)
forecast.solar ─→ evcc (PV-Vorhersage)
```

MyTeslaMate: Pay-as-you-go (~12 €/Jahr; 1 Befehl = 1 Credit, Wake-up = 20 Credits), Endpunkt `https://api.myteslamate.com`.

---

## 4. Zentrale evcc.yaml-Einstellungen

```yaml
host: 0.0.0.0            # LAN + Tailscale
residualPower: 3000      # 3 kW Mindest-Überschuss vor Ladestart (Batterie-Priorität)

enable:
  delay: 2m              # 2 Min. stabiler Überschuss vor Ladestart
disable:
  delay: 10m             # 10 Min. unter Schwelle vor Ladestopp
  threshold: 200         # Abschaltschwelle 200 W Netzbezug
```

Templates (seit v0.308.1, in 0.321.0 unverändert): FENECON = `openems`, Wall Connector = `twc3`.

### Tarife und PV-Vorhersage (seit 16.12.2026)

```yaml
tariffs:
  currency: EUR
  grid:
    type: fixed
    price: 0.32
  feedin:
    type: fixed
    price: 0.08
  solar:                         # PV-Vorhersage, kostenlos, ohne Account
    - type: template
      template: forecast-solar
      lat: 48.14                 # München (wie in der Heizungssteuerung)
      lon: 11.58
      dec: 30                    # Dachneigung – geschätzt
      az: 0                      # 0 = Süd (-90 Ost, 90 West)
      kwp: 10
```

- Beide Dächer Süd, zusammen 10 kWp (Uli). Neigung 30° geschätzt.
- Gemessene Stundenwerte (Supabase `muc_energie_stunde`) haben ihre Spitze eher 13–14 Uhr → evtl. leicht Südwest.
  Nach einigen sonnigen Tagen vergleichen und ggf. `az` (z. B. 20) oder `dec` nachstellen.
- Weil die Tarife in der `evcc.yaml` stehen, ist „PV-Vorhersage hinzufügen“ in der Oberfläche ausgegraut → nur in der `evcc.yaml` ändern.
- Anzeige: Konfiguration → „Tarife & Vorhersagen“ und Tab „Vorhersage“.
- „Heizung“, „Verbraucher“, „CO₂-Vorhersage“ bewusst nicht eingerichtet – die Heizung steuert die eigene PV-Heizungssteuerung.

---

## 5. Autostart als Windows-Dienst (NSSM)

| Einstellung | Wert |
|---|---|
| Dienstname | `evcc` |
| Starttyp | Automatisch |
| Anmeldekonto | `LocalSystem` |
| Path | `C:\Users\ulibe\.evcc\evcc.exe` |
| Startup directory | `C:\Users\ulibe\.evcc` |
| Arguments | `-c C:\Users\ulibe\evcc.yaml --database C:\Users\ulibe\.evcc\evcc.db` |
| Log (stdout) | `C:\Users\ulibe\.evcc\evcc-stdout.log` |
| Environment (`AppEnvironmentExtra`) | `EVCC_CUSTOM_EXT_PORT=7072`, `EVCC_CUSTOM_EXT_TITLE=Mein Tesla` (seit 16.12.2026, siehe 11.3) |

`--database` ist nötig, weil evcc unter `LocalSystem` sonst eine leere Datenbank im Systemprofil anlegt.

```powershell
sc.exe query evcc
net stop evcc
net start evcc
C:\nssm\nssm.exe edit evcc
C:\nssm\nssm.exe get evcc AppParameters
C:\nssm\nssm.exe get evcc AppEnvironmentExtra
```

---

## 6. Zugriff

| Zugriffsweg | evcc | Dienste-Monitor |
|---|---|---|
| Auf dem PC | `http://localhost:7070` | `http://localhost:7071` |
| Heim-WLAN | `http://192.168.188.47:7070` | `http://192.168.188.47:7071` |
| Unterwegs | über Tailscale (Tailnet-Adresse des Mini-PCs), Port 7070 | Port 7071 |

Immer `http://`, nicht `https://`.

**„Mein Tesla“**: evcc → „Mehr“ → „Mein Tesla“ bzw. direkt `…:7070/ext/` (auch evcc-App und Tailscale). Der Dienst dahinter
(Port 7072) lauscht nur auf `127.0.0.1` – keine Firewall-Regel nötig.

Firewall: Programm-Regel `evcc-app` auf `C:\Users\ulibe\.evcc\evcc.exe`; Port-Regel `dienste-monitor` (TCP 7071) nur für
`LocalSubnet,100.64.0.0/10`.

---

## 7. Erkenntnisse & Stolperfallen

1. **Wall Connector Gen3 ist read-only** – Regelung immer über das Fahrzeug (Cloud-Proxy).
2. **`clientSecret`** ist kein evcc-Tesla-Parameter – nur `clientId`, `accessToken`, `refreshToken`.
3. **`batterySoc`** ist kein Site-Key – Batterie-Priorität über `residualPower`.
4. **`evcc migrate --reset`** löscht Gerätekonfiguration und Fahrzeug-Tokens in der DB → Credentials in die `evcc.yaml`.
5. **`evcc checkconfig`** erkennt keine falschen Template-Namen – erst `evcc meter [name]`.
6. **`bind: Only one usage of each socket address`** = evcc läuft schon (z. B. als Dienst).
7. **Fehler 1069** beim Dienststart = falsches Dienstkonto → `LocalSystem` + `--database`.
8. **Tesla-OAuth** im InPrivate-Browser.
9. **runas** zeigt beim Passwort nichts an – normal.
10. **`sc` in PowerShell** = `Set-Content` → immer `sc.exe`.
11. **Umlaute in Logs**: `Get-Content … -Encoding UTF8`.
12. **NSSM** nur in Admin-PowerShell.
13. **evcc-API-Schreibzugriffe ohne Passwort** → Port 7070 nur LAN/Tailscale.
14. **Modus `pv`** wird auf `smart` abgebildet; die Alexa-Bridge nutzt `pv`.
15. **Abgelaufener Tesla-Token** (23.10.–15.12.2026) legt das PV-Laden lahm: Auto lädt ungebremst. Abhilfe: neue Tokens über
    MyTeslaMate, in `evcc.yaml` eintragen, evcc neu starten. `evcc-tesla` warnt nach 60 min Laden ohne Ladestand.
16. **MyTeslaMate-Token-Skript** aus `cmd /k powershell` starten; Code sofort einfügen.
17. **Keine eigenen Tesla-Abfragen neben evcc** (Token-Konflikte, Credits) – Tesla-Daten nur aus evcc lesen.
18. **evcc-Oberfläche erweitern ohne Fork (ab 0.321):** evcc leitet `/ext/` an einen lokalen Dienst weiter und zeigt im Menü
    „Mehr“ einen Eintrag – per `--custom-ext-port`/`--custom-ext-title` oder `EVCC_CUSTOM_EXT_PORT`/`EVCC_CUSTOM_EXT_TITLE`.
    Nur **ein** Eintrag pro evcc, er steht unter „Konfiguration“. Der Dienst bekommt die evcc-Anmeldung (Cookies) mit –
    nur eigene, lokale Dienste einbinden.
19. **NSSM-Fenster speichert Arguments nicht immer** (16.12.2026) → mit `nssm get evcc AppParameters` kontrollieren.
20. **PowerShell 5.1 verschluckt innere Anführungszeichen** bei `nssm set … AppParameters '… "Mein Tesla"'` → Werte mit
    Leerzeichen als Umgebungsvariable: `nssm set evcc AppEnvironmentExtra EVCC_CUSTOM_EXT_PORT=7072 "EVCC_CUSTOM_EXT_TITLE=Mein Tesla"`.
    Achtung: `AppEnvironmentExtra` ersetzt alle bisherigen Variablen.
21. **`net stop evcc` stoppt `evcc-tesla` mit** (Rückfrage J/N) → danach `net start evcc`, `net start alexa-bridge-evcc`,
    `net start evcc-tesla`.
22. **Update 0.308.1 → 0.321.0:** Breaking Changes betrafen nichts (kein EEBus/Fritz/ioBroker BMW; `greenShare…` → `autarky…`
    wird nicht gelesen). Neu: Zeitzone in den Site-Einstellungen, Karte „Deine Einrichtung“ (orangener Punkt).

---

## 8. Chronologie

1. ✅ evcc v0.308.1 installiert, FENECON (`openems`), Wall Connector (`twc3`), Tesla über Fleet API + MyTeslaMate
2. ✅ PV-Überschussladen (`residualPower: 3000`, Verzögerungen, Schwellen), Firewall, Tailscale
3. ✅ **10.06.2026:** NSSM-Dienst mit `LocalSystem` + `--database`
4. ✅ **21.10.2026:** Alexa-Bridge (`alexa-bridge-evcc`) und Dienste-Monitor (Port 7071)
5. ✅ **15.12.2026:** Tesla-Token erneuert; Dienst `evcc-tesla` (Ladungen + Stand des Autos → Supabase), „Mein Tesla“ im Wallbox Manager
6. ✅ **16.12.2026:** Wallbox Manager: „Monate“/„Ladungen“ ein-/ausklappbar (PR #4)
7. ✅ **16.12.2026:** evcc auf **v0.321.0** aktualisiert (Backup `C:\Users\ulibe\evcc-backup-0308\`)
8. ✅ **16.12.2026:** Seite **„Mein Tesla“ im evcc-Menü** – `evcc-tesla` 1.1.0 auf `127.0.0.1:7072` (PR #5), 111 Ladungen in Supabase
9. ✅ **16.12.2026:** **PV-Vorhersage** über forecast.solar (Süd, 30°, 10 kWp)

---

## 9. Offene Punkte

- ⚠️ Tesla Client Secret und Sinric App Secret neu erzeugen (waren sichtbar).
- ⏳ Alexa: Gerät „Tesla-Laden“ in der Alexa-App einrichten und testen.
- ⏳ Warn-Mail `evcc-tesla`: `MAIL_USER`, `MAIL_PASS`, `MAIL_TO` in `evcc-tesla\.env` eintragen, dann `net stop/start evcc-tesla`.
- 🔧 PV-Vorhersage nach einigen sonnigen Tagen mit `muc_energie_stunde` vergleichen, `az`/`dec` nachstellen.
- 💡 Dienste-Monitor evtl. als zweiter Reiter in „Mein Tesla“ (evcc erlaubt nur einen Menüeintrag).
- 💡 Optional Log-Rotation für `bridge.log` und `monitor.log`.

### evcc-Update (so am 16.12.2026 gemacht)

1. Release-Notes (github.com/evcc-io/evcc/releases) auf Breaking Changes prüfen (twc3, openems, Tesla, Tarife)
2. `net stop evcc` (stoppt `evcc-tesla` mit)
3. `evcc.exe`, `evcc.db`, `evcc.yaml` in einen Backup-Ordner kopieren
4. ZIP mit `windows-amd64` aus „Assets“ laden, entpacken, `evcc.exe` nach `C:\Users\ulibe\.evcc\` kopieren
5. `net start evcc`, `net start alexa-bridge-evcc`, `net start evcc-tesla`
6. Prüfen: Version unter „Mehr“, Historie unter „Ladungen“, „Mein Tesla“ im Menü, PV-Vorhersage;
   in `C:\Users\ulibe\Alexa-Bridge-evcc` einmal `npm run test-evcc`
- Zurück: `net stop evcc`, alte `evcc.exe` aus dem Backup zurückkopieren, `net start evcc`

---

## 10. Werkzeuge

| Tool | Zweck |
|---|---|
| evcc v0.321.0 | PV-Überschussladen |
| forecast.solar | PV-Vorhersage (kostenlos) |
| NSSM | Windows-Dienste |
| Tailscale | Fernzugriff |
| MyTeslaMate / Tesla Fleet API | Fahrzeug-Integration |
| FENECON / OpenEMS | PV und Batterie |
| Sinric Pro | Alexa ↔ Alexa-Bridge |
| Node.js | Alexa-Bridge, Dienste-Monitor, evcc-tesla |
| Supabase | `tesla_ladung`, `tesla_status` (gemeinsames Projekt mit der Heizung) |

---

## 11. Zusatzdienste auf dem Mini-PC

| Dienst | Zweck | Abhängig von | Details |
|---|---|---|---|
| `evcc` | PV-Überschussladen | – | Abschnitt 5 |
| `alexa-bridge-evcc` | Alexa-Sprachsteuerung | `evcc` | `Docs/ALEXA-BRIDGE-KONZEPT.md`, Projekt-Doku |
| `dienste-monitor` | Status/Start/Stop/Log aller Dienste, Port 7071 | – | Projekt-Doku |
| `evcc-tesla` | evcc-Tesla-Daten → Supabase; seit 1.1.0 Seite „Mein Tesla“ auf `127.0.0.1:7072` | `evcc` | `evcc-tesla/README.md` |
| `Tailscale` | Fernzugriff | – | Abschnitt 6 |

Alle als `LocalSystem`, Starttyp Automatisch.

### 11.3 „Mein Tesla“ im evcc-Menü (seit 16.12.2026)

- evcc → „Mehr“ → **„Mein Tesla“** (unter „Konfiguration“), Adresse `…:7070/ext/`
- Ladestand, Reichweite, dieser Monat, Stand · Filter Alle/München/Neukirchen · **Monate** und **Ladungen** auf-/zuklappbar
  (im Browser gemerkt; zuerst Monate offen, Ladungen zu) · hell/dunkel wie evcc · Pfeil zurück zu evcc
- Daten aus Supabase (`tesla_status`, `tesla_ladung`, 12 Monate) – dieselben wie im Wallbox Manager, höchstens 1× pro Minute gelesen
- Technik: `evcc-tesla/ext.js` + `evcc-tesla/public/ext.html`; `EXT_PORT` in `evcc-tesla\.env` (Standard 7072, `0` = aus);
  evcc-Dienst mit `EVCC_CUSTOM_EXT_PORT=7072`, `EVCC_CUSTOM_EXT_TITLE=Mein Tesla`
- evcc selbst unverändert (offizielles Release, kein Fork)
- Prüfen: `Get-Content C:\Users\ulibe\Wallbox-Backend\evcc-tesla\evcc-tesla.log -Tail 5 -Encoding UTF8` → `ext: „Mein Tesla“ auf
  http://127.0.0.1:7072`; im evcc-Log `proxying /ext/ to http://127.0.0.1:7072`
