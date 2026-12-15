'use strict';
/**
 * evcc-Tesla-Daten → Supabase (Begleitdienst München, 15.12.2026)
 *
 * Uli: „Wir speichern alles, was evcc vom Tesla ausliest, in der DB und ändern am evcc-Frontend nichts.“
 * Keine eigenen Tesla-Abfragen – nur evcc lesen (kostet keine Credits).
 *
 *  tesla_ladung  ← evcc /api/sessions  (je Ladung: kWh, PV-Anteil, Dauer, Kosten, Ladestand Anfang/Ende, km-Stand)
 *  tesla_status  ← evcc /api/state     (Ladestand, Reichweite, km, Ladelimit, Ladeende, Klima, angesteckt, lädt)
 *  Warnung       ← lädt > 60 min ohne Ladestand = evcc erreicht den Tesla nicht (Token abgelaufen, wie 23.10.–15.12.2026)
 */

const ORT = 'muenchen';
const SESSIONS_EVERY_MS = 10 * 60 * 1000;
const STATUS_EVERY_MS = 15 * 60 * 1000;
const ALARM_AFTER_MS = 60 * 60 * 1000;
const ALARM_REPEAT_MS = 6 * 60 * 60 * 1000;
const LAEDT_AB_W = 1000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pos = (v) => (num(v) != null && v > 0 ? v : null); // evcc meldet „unbekannt“ als 0
const rund = (v, n = 2) => (num(v) == null ? null : Math.round(v * 10 ** n) / 10 ** n);
const zeit = (s) => (typeof s === 'string' && s && !s.startsWith('0001-') ? new Date(s).toISOString() : null);

/** evcc /api/sessions → Zeilen für tesla_ladung */
function evccSessionsToRows(sessions) {
  const list = Array.isArray(sessions) ? sessions : (sessions && sessions.result) || [];
  return list
    .filter((s) => s && s.id != null && zeit(s.created))
    .map((s) => ({
      ort: ORT,
      quelle: 'evcc',
      quelle_id: String(s.id),
      beginn: zeit(s.created),
      ende: zeit(s.finished),
      kwh: rund(num(s.chargedEnergy), 3),
      pv_anteil: rund(num(s.solarPercentage), 1),
      soc_start: rund(pos(s.socStart), 1),
      soc_ende: rund(pos(s.socEnd), 1),
      km_stand: rund(pos(s.odometer), 1),
      dauer_min: num(s.chargeDuration) == null ? null : Math.round(s.chargeDuration / 6e10), // Nanosekunden
      preis_eur: rund(num(s.price), 2),
      preis_kwh_eur: rund(num(s.pricePerKWh), 4),
    }));
}

/** Restzeit aus evcc: /api/state liefert Sekunden, ältere Versionen Nanosekunden */
function restSekunden(v) {
  const n = pos(v);
  if (n == null) return null;
  return n > 1e9 ? n / 1e9 : n;
}

/** evcc /api/state → Stand des Autos am Ladepunkt 1 (oder null) */
function evccStateToStatus(state, now = new Date()) {
  const s = (state && state.result) || state;
  const lp = s && s.loadpoints && s.loadpoints[0];
  if (!lp) return null;
  const laedt = Boolean(lp.charging) || (num(lp.chargePower) || 0) >= LAEDT_AB_W;
  const rest = laedt ? restSekunden(lp.chargeRemainingDuration) : null;
  return {
    fahrzeug: lp.vehicleTitle || 'Tesla Y',
    soc: rund(pos(lp.vehicleSoc), 1),
    reichweite_km: rund(pos(lp.vehicleRange), 0),
    km_stand: rund(pos(lp.vehicleOdometer), 1),
    ladelimit: rund(pos(lp.vehicleLimitSoc), 0),
    ladeende_at: rest != null && rest < 7 * 86400 ? new Date(now.getTime() + rest * 1000).toISOString() : null,
    klima_aktiv: typeof lp.vehicleClimaterActive === 'boolean' ? lp.vehicleClimaterActive : null,
    ort: ORT,
    angesteckt: Boolean(lp.connected),
    laedt,
    stand_at: now.toISOString(),
  };
}

const fingerabdruck = (r) => [r.ende, r.kwh, r.soc_start, r.soc_ende, r.km_stand, r.pv_anteil, r.preis_eur].join('|');

class TeslaSync {
  /**
   * @param {object} o
   * @param {object} o.db        Supabase-Client mit upsert(table, rows, onConflict)
   * @param {Function} o.evcc    async (path) => JSON von evcc
   * @param {Function} [o.warn]  async (text) => void (Mail)
   * @param {Function} [o.log]
   */
  constructor({ db, evcc, warn = async () => {}, log = () => {} }) {
    this.db = db;
    this.evcc = evcc;
    this.warn = warn;
    this.log = log;
    this.gesehen = new Map();
    this.lastSessionsAt = 0;
    this.lastStatus = null;
    this.ohneSocSeit = null;
    this.lastAlarmAt = 0;
    this.fehlerGemeldet = false;
  }

  async tick(now = new Date()) {
    let state = null;
    try {
      state = await this.evcc('/api/state');
    } catch (e) {
      this.meldeFehler(`evcc nicht erreichbar: ${e.message}`);
      return;
    }
    try {
      if (now - this.lastSessionsAt >= SESSIONS_EVERY_MS) {
        await this.syncSessions();
        this.lastSessionsAt = now.getTime();
      }
      await this.syncStatus(state, now);
      if (this.fehlerGemeldet) this.log('wieder OK');
      this.fehlerGemeldet = false;
    } catch (e) {
      this.meldeFehler(/tesla_|PGRST205|42P01/.test(e.message)
        ? 'Tabellen tesla_ladung/tesla_status fehlen – sql/tesla-tabellen.sql in Supabase ausführen'
        : `Supabase: ${e.message}`);
    }
    await this.pruefeAlarm(state, now);
  }

  meldeFehler(text) {
    if (!this.fehlerGemeldet) this.log(`FEHLER ${text}`);
    this.fehlerGemeldet = true;
  }

  async syncSessions() {
    const rows = evccSessionsToRows(await this.evcc('/api/sessions'));
    const neu = rows.filter((r) => this.gesehen.get(r.quelle_id) !== fingerabdruck(r));
    if (!neu.length) return 0;
    const jetzt = new Date().toISOString();
    for (let i = 0; i < neu.length; i += 200) {
      await this.db.upsert('tesla_ladung', neu.slice(i, i + 200).map((r) => ({ ...r, geaendert_at: jetzt })), 'quelle,quelle_id');
    }
    for (const r of neu) this.gesehen.set(r.quelle_id, fingerabdruck(r));
    this.log(`${neu.length} Ladung(en) nach Supabase übertragen`);
    return neu.length;
  }

  async syncStatus(state, now) {
    const st = evccStateToStatus(state, now);
    if (!st) return;
    // Ohne Werte vom Auto (schläft, abgesteckt, Verbindung kaputt) bleiben Ladestand/km auf dem letzten Stand.
    const hatWerte = st.soc != null || st.km_stand != null;
    const patch = hatWerte
      ? st
      : { fahrzeug: st.fahrzeug, angesteckt: st.angesteckt, laedt: st.laedt, ort: st.ort, ladeende_at: null };
    const key = JSON.stringify({ ...patch, stand_at: undefined, ladeende_at: undefined });
    const alt = this.lastStatus;
    if (alt && alt.key === key && (!hatWerte || now - alt.at < STATUS_EVERY_MS)) return;
    await this.db.upsert('tesla_status', [{ ...patch, geaendert_at: now.toISOString() }], 'fahrzeug');
    this.lastStatus = { key, at: now.getTime() };
  }

  async pruefeAlarm(state, now) {
    const st = evccStateToStatus(state, now);
    if (!st || !st.laedt || st.soc != null) {
      this.ohneSocSeit = null;
      return null;
    }
    if (!this.ohneSocSeit) this.ohneSocSeit = now.getTime();
    if (now - this.ohneSocSeit < ALARM_AFTER_MS || now - this.lastAlarmAt < ALARM_REPEAT_MS) return null;
    this.lastAlarmAt = now.getTime();
    const min = Math.round((now - this.ohneSocSeit) / 60000);
    const text = `Der Tesla lädt in München seit ${min} Minuten, aber evcc bekommt keinen Ladestand. `
      + 'Wahrscheinlich ist der Tesla-Token abgelaufen – evcc kann dann weder drosseln noch stoppen. '
      + 'evcc-Log prüfen (Filter „tesla“): bei „token expired“ neue Tokens über MyTeslaMate erzeugen.';
    this.log(`WARNUNG ${text}`);
    try { await this.warn(text); } catch (e) { this.log(`Warn-Mail nicht gesendet: ${e.message}`); }
    return text;
  }
}

module.exports = { evccSessionsToRows, evccStateToStatus, TeslaSync };
