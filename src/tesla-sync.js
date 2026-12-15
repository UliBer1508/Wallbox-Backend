// src/tesla-sync.js
//
// SCHICHT 4 (Extra) — TESLA-DATEN MÜNCHEN + NEUKIRCHEN (15.12.2026)
// ==================================================================
// Uli: „Die Anzeige gehört in den Wallbox Manager.“ Eigener Tesla, beide Standorte:
//   - SCHREIBEN: P30X-Ladungen aus der lokalen SQLite → Supabase tesla_ladung (ort = neukirchen)
//   - LESEN:     tesla_status + tesla_ladung (München kommt vom Dienst evcc-tesla, siehe evcc-tesla/README.md)
//
// Nur der eigene Tesla: P30X-Sessions mit free_charge = 1 (Gratis/Admin/Auto).
// Bezahlte Gäste-Ladungen (auch an der P30X) und alles von der P30C gehen NIE nach Supabase.
//
// Strikt getrennt vom Lade-Daemon (Docs/TESLA-FAHRZEUGDATEN-KONZEPT.md): greift nie in Schicht 1–3 ein,
// keine Tesla-Abfragen, keine Credits. Fällt Supabase aus, lädt alles normal weiter.
//
// .env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (gleiches Projekt wie die Heizung; Wert aus
// C:\Users\ulibe\smartfox-collector\config.json, supabase.service_role_key). Fehlen sie: Modul aus.

const SYNC_EVERY_MS = 5 * 60 * 1000;
const PRIVAT_BOX = process.env.TESLA_WALLBOX || 'p30x';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rund = (v, n = 2) => (num(v) == null ? null : Math.round(v * 10 ** n) / 10 ** n);
const iso = (s) => (s ? new Date(s).toISOString() : null);

/** Lokale Session (SQLite) → Zeile für tesla_ladung, oder null wenn sie nicht dazugehört */
export function sessionToRow(s, privatBox = PRIVAT_BOX) {
  if (!s || s.wallbox_id !== privatBox || !s.free_charge || !s.started_at) return null;
  const kwh = num(s.energy_kwh) ?? 0;
  if (s.status !== 'active' && kwh <= 0) return null;             // abgebrochen ohne Strom
  const ende = s.status === 'active' ? null : iso(s.ended_at);
  const beginn = iso(s.started_at);
  const wert = num(s.amount);
  return {
    ort: 'neukirchen',
    quelle: 'wallbox-backend',
    quelle_id: String(s.id),
    beginn,
    ende,
    kwh: rund(kwh, 3),
    pv_anteil: null,
    soc_start: null,
    soc_ende: null,
    km_stand: null,
    dauer_min: ende ? Math.round((new Date(ende) - new Date(beginn)) / 60000) : null,
    preis_eur: rund(wert, 2),                                       // Gratis-Ladung: Wert zum Arbeitspreis
    preis_kwh_eur: wert != null && kwh > 0 ? rund(wert / kwh, 4) : null,
  };
}

/** Monatssummen je Standort aus Ladungen */
export function monatsSummen(ladungen) {
  const m = new Map();
  for (const l of ladungen) {
    const monat = new Date(l.beginn).toLocaleDateString('en-CA', { timeZone: 'Europe/Vienna' }).slice(0, 7);
    const k = `${monat}|${l.ort}`;
    const z = m.get(k) || { monat, ort: l.ort, ladungen: 0, kwh: 0, pv_kwh: 0, preis_eur: 0 };
    z.ladungen += 1;
    z.kwh += num(l.kwh) || 0;
    z.pv_kwh += ((num(l.kwh) || 0) * (num(l.pv_anteil) || 0)) / 100;
    z.preis_eur += num(l.preis_eur) || 0;
    m.set(k, z);
  }
  return [...m.values()]
    .map((z) => ({ ...z, kwh: rund(z.kwh, 1), pv_kwh: rund(z.pv_kwh, 1), preis_eur: rund(z.preis_eur, 2) }))
    .sort((a, b) => (a.monat === b.monat ? a.ort.localeCompare(b.ort) : b.monat.localeCompare(a.monat)));
}

export class TeslaSync {
  /**
   * @param {object} o
   * @param {object} o.db        WallboxDB (listSessions)
   * @param {string} [o.url]     SUPABASE_URL
   * @param {string} [o.key]     SUPABASE_SERVICE_ROLE_KEY
   * @param {Function} [o.fetchImpl]
   */
  constructor({ db, url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, fetchImpl } = {}) {
    this.db = db;
    this.enabled = Boolean(url && key);
    this.base = url ? `${url.replace(/\/$/, '')}/rest/v1` : '';
    this.headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.gesehen = new Map();
    this.timer = null;
    this.letzterFehler = null;
  }

  async req(method, path, body, extra = {}) {
    const res = await this.fetch(`${this.base}/${path}`, {
      method,
      headers: { ...this.headers, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const t = await res.text();
    if (!res.ok) throw new Error(`Supabase ${method} ${path.split('?')[0]}: ${res.status} ${t.slice(0, 200)}`);
    return t ? JSON.parse(t) : null;
  }

  /** P30X-Ladungen nach Supabase (nur neue/geänderte). Gibt die Anzahl zurück. */
  async syncLadungen() {
    if (!this.enabled) return 0;
    const rows = this.db.listSessions(500).map((s) => sessionToRow(s)).filter(Boolean);
    const fp = (r) => [r.ende, r.kwh, r.preis_eur].join('|');
    const neu = rows.filter((r) => this.gesehen.get(r.quelle_id) !== fp(r));
    if (!neu.length) return 0;
    const jetzt = new Date().toISOString();
    await this.req('POST', 'tesla_ladung?on_conflict=quelle,quelle_id', neu.map((r) => ({ ...r, geaendert_at: jetzt })), {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    });
    for (const r of neu) this.gesehen.set(r.quelle_id, fp(r));
    this.db.log('tesla_sync', { details: `${neu.length} P30X-Ladung(en) nach Supabase` });
    return neu.length;
  }

  start() {
    if (!this.enabled) {
      this.db.log('tesla_sync_aus', { details: 'SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY fehlen in .env' });
      return;
    }
    const run = async () => {
      try {
        await this.syncLadungen();
        this.letzterFehler = null;
      } catch (e) {
        if (this.letzterFehler !== e.message) this.db.log('tesla_sync_error', { details: e.message });
        this.letzterFehler = e.message;
      }
    };
    setTimeout(run, 20 * 1000).unref?.();        // nach dem Start, wenn die Wallboxen laufen
    this.timer = setInterval(run, SYNC_EVERY_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Daten für den Bereich „Mein Tesla“: letzter Stand + Ladungen (12 Monate) + Monatssummen */
  async uebersicht() {
    if (!this.enabled) return { ok: false, error: 'Supabase nicht konfiguriert (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env)' };
    const seit = new Date(Date.now() - 365 * 86400000).toISOString();
    const [status, ladungen] = await Promise.all([
      this.req('GET', 'tesla_status?select=*&limit=1'),
      this.req('GET', `tesla_ladung?select=ort,quelle_id,beginn,ende,kwh,pv_anteil,soc_start,soc_ende,km_stand,dauer_min,preis_eur&beginn=gte.${seit}&order=beginn.desc&limit=1000`),
    ]);
    return { ok: true, status: status?.[0] || null, ladungen, monate: monatsSummen(ladungen) };
  }
}
