// Tesla-Daten (15.12.2026) – ohne Supabase und ohne Wallboxen:  npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionToRow, monatsSummen, TeslaSync } from '../src/tesla-sync.js';

const P30X_GRATIS = {
  id: 's_abc', wallbox_id: 'p30x', free_charge: 1, status: 'completed', guest_name: null,
  started_at: '2026-12-01T08:00:00.000Z', ended_at: '2026-12-01T11:30:00.000Z', energy_kwh: 21.4567, amount: 6.44,
};

test('eigene P30X-Gratis-Ladung wird übertragen – ohne Gastdaten', () => {
  const r = sessionToRow(P30X_GRATIS);
  assert.deepEqual(r, {
    ort: 'neukirchen', quelle: 'wallbox-backend', quelle_id: 's_abc',
    beginn: '2026-12-01T08:00:00.000Z', ende: '2026-12-01T11:30:00.000Z',
    kwh: 21.457, pv_anteil: null, soc_start: null, soc_ende: null, km_stand: null,
    dauer_min: 210, preis_eur: 6.44, preis_kwh_eur: 0.3001,
  });
  assert.ok(!('guest_name' in r) && !('guest_email' in r));
});

test('Gäste nie: P30C, bezahlte Ladung an der P30X, abgebrochen ohne Strom', () => {
  assert.equal(sessionToRow({ ...P30X_GRATIS, wallbox_id: 'p30c' }), null);
  assert.equal(sessionToRow({ ...P30X_GRATIS, free_charge: 0, paid: 1, guest_name: 'Gast' }), null);
  assert.equal(sessionToRow({ ...P30X_GRATIS, status: 'cancelled', energy_kwh: 0 }), null);
});

test('laufende Ladung: ohne Ende und Dauer', () => {
  const r = sessionToRow({ ...P30X_GRATIS, status: 'active', ended_at: null, energy_kwh: 3.2 });
  assert.equal(r.ende, null);
  assert.equal(r.dauer_min, null);
});

test('Monatssummen je Standort, PV nur aus München', () => {
  const m = monatsSummen([
    { ort: 'muenchen', beginn: '2026-12-10T12:00:00Z', kwh: 20, pv_anteil: 50, preis_eur: 4 },
    { ort: 'muenchen', beginn: '2026-12-14T12:00:00Z', kwh: 10, pv_anteil: 0, preis_eur: 3.2 },
    { ort: 'neukirchen', beginn: '2026-12-01T08:00:00Z', kwh: 21.5, pv_anteil: null, preis_eur: 6.44 },
    { ort: 'muenchen', beginn: '2026-11-30T12:00:00Z', kwh: 5, pv_anteil: 100, preis_eur: 0.4 },
  ]);
  assert.deepEqual(m.map((z) => [z.monat, z.ort, z.ladungen, z.kwh, z.pv_kwh, z.preis_eur]), [
    ['2026-12', 'muenchen', 2, 30, 10, 7.2],
    ['2026-12', 'neukirchen', 1, 21.5, 0, 6.44],
    ['2026-11', 'muenchen', 1, 5, 5, 0.4],
  ]);
});

function fakeFetch(antworten = {}) {
  const calls = [];
  const f = async (url, opt) => {
    calls.push({ url, opt });
    const pfad = url.split('/rest/v1/')[1].split('?')[0];
    const body = antworten[pfad];
    return { ok: true, text: async () => (body === undefined ? '' : JSON.stringify(body)) };
  };
  return { f, calls };
}

test('Sync: schreibt nur eigene Ladungen und nur einmal, Upsert auf quelle+quelle_id', async () => {
  const logs = [];
  const db = {
    listSessions: () => [P30X_GRATIS, { ...P30X_GRATIS, id: 's_gast', wallbox_id: 'p30c', free_charge: 0 }],
    log: (e, d) => logs.push(e),
  };
  const { f, calls } = fakeFetch();
  const t = new TeslaSync({ db, url: 'https://x.supabase.co', key: 'k', fetchImpl: f });
  assert.equal(await t.syncLadungen(), 1);
  assert.match(calls[0].url, /tesla_ladung\?on_conflict=quelle,quelle_id$/);
  assert.match(calls[0].opt.headers.Prefer, /merge-duplicates/);
  assert.deepEqual(JSON.parse(calls[0].opt.body).map((r) => r.quelle_id), ['s_abc']);
  assert.equal(await t.syncLadungen(), 0);               // unverändert → nichts
  assert.equal(calls.length, 1);
  assert.deepEqual(logs, ['tesla_sync']);
});

test('Übersicht: Status, Ladungen, Monate', async () => {
  const { f } = fakeFetch({
    tesla_status: [{ fahrzeug: 'Tesla Y', soc: 80 }],
    tesla_ladung: [{ ort: 'muenchen', beginn: '2026-12-15T14:32:46Z', kwh: 9.8, pv_anteil: 38, preis_eur: 2.24 }],
  });
  const t = new TeslaSync({ db: {}, url: 'https://x.supabase.co', key: 'k', fetchImpl: f });
  const u = await t.uebersicht();
  assert.equal(u.ok, true);
  assert.equal(u.status.soc, 80);
  assert.equal(u.ladungen.length, 1);
  assert.equal(u.monate[0].monat, '2026-12');
});

test('ohne Supabase-Konfiguration: aus, kein Fehler', async () => {
  const logs = [];
  const t = new TeslaSync({ db: { log: (e) => logs.push(e), listSessions: () => [] }, url: '', key: '' });
  assert.equal(t.enabled, false);
  assert.equal(await t.syncLadungen(), 0);
  t.start();
  assert.deepEqual(logs, ['tesla_sync_aus']);
  assert.equal((await t.uebersicht()).ok, false);
});
