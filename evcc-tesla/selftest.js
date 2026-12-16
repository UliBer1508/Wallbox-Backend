'use strict';
// Test ohne evcc und ohne Supabase:  node --test selftest.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { evccSessionsToRows, evccStateToStatus, TeslaSync } = require('./tesla');

// echte evcc-Antworten vom 15.12.2026 (gekürzt)
const MIT_SOC = {
  id: 106, created: '2026-10-23T09:19:16.4934067+02:00', finished: '2026-10-23T13:11:16.6164868+02:00',
  odometer: 37080.3, chargedEnergy: 5.7212, chargeDuration: 2040000000000, socStart: 74.07582,
  socEnd: 79.82755333333333, solarPercentage: 0.15058122177028033, price: 1.8287163873136185, pricePerKWh: 0.31963860506775127,
};
const OHNE_SOC = {
  id: 127, created: '2026-12-15T15:32:46.5983769+01:00', finished: '2026-12-15T16:45:34.9064142+01:00',
  odometer: null, chargedEnergy: 9.7653, chargeDuration: 3360000000000, socStart: null, socEnd: null,
  solarPercentage: 37.92713179889933, price: 2.236008431626101, pricePerKWh: 0.2289748836826417,
};
const LP = {
  vehicleTitle: 'Tesla Y', vehicleSoc: 64, vehicleRange: 310, vehicleOdometer: 37500, vehicleLimitSoc: 80,
  vehicleClimaterActive: false, connected: true, charging: true, chargePower: 4200, chargeRemainingDuration: 5400,
};

test('evcc-Ladung mit Ladestand und km', () => {
  assert.deepEqual(evccSessionsToRows([MIT_SOC])[0], {
    ort: 'muenchen', quelle: 'evcc', quelle_id: '106',
    beginn: '2026-10-23T07:19:16.493Z', ende: '2026-10-23T11:11:16.616Z',
    kwh: 5.721, pv_anteil: 0.2, soc_start: 74.1, soc_ende: 79.8, km_stand: 37080.3,
    dauer_min: 34, preis_eur: 1.83, preis_kwh_eur: 0.3196,
  });
});

test('evcc-Ladung ohne Tesla-Verbindung: Ladestand/km leer, Rest da', () => {
  const r = evccSessionsToRows([OHNE_SOC])[0];
  assert.equal(r.soc_start, null);
  assert.equal(r.km_stand, null);
  assert.equal(r.kwh, 9.765);
  assert.equal(r.dauer_min, 56);
});

test('laufende Ladung ohne Ende; Antwort in result; Einträge ohne id fallen weg', () => {
  const rows = evccSessionsToRows({ result: [{ ...OHNE_SOC, finished: '0001-01-01T00:00:00Z' }, { created: 'x' }] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ende, null);
});

test('Status: alle Werte, Ladeende aus Restzeit', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  const st = evccStateToStatus({ loadpoints: [LP] }, now);
  assert.equal(st.soc, 64);
  assert.equal(st.reichweite_km, 310);
  assert.equal(st.ladelimit, 80);
  assert.equal(st.klima_aktiv, false);
  assert.equal(st.ladeende_at, '2026-12-16T11:30:00.000Z');
  assert.equal(st.laedt, true);
});

test('Status: 0 heißt unbekannt, ohne Laden kein Ladeende', () => {
  const st = evccStateToStatus({ loadpoints: [{ vehicleSoc: 0, vehicleOdometer: 0, connected: true, charging: false, chargePower: 0, chargeRemainingDuration: 0 }] });
  assert.equal(st.soc, null);
  assert.equal(st.km_stand, null);
  assert.equal(st.ladeende_at, null);
  assert.equal(st.klima_aktiv, null);
  assert.equal(evccStateToStatus({ loadpoints: [] }), null);
});

function fake(state, sessions) {
  const calls = [];
  const mails = [];
  const sync = new TeslaSync({
    db: { upsert: async (table, rows, onConflict) => { calls.push({ table, rows, onConflict }); } },
    evcc: async (p) => (p === '/api/state' ? state.v : sessions.v),
    warn: async (t) => { mails.push(t); },
  });
  return { sync, calls, mails };
}

test('Ladungen: beim Start alle, danach nur geänderte', async () => {
  const state = { v: { loadpoints: [] } };
  const sessions = { v: [MIT_SOC, OHNE_SOC] };
  const { sync, calls } = fake(state, sessions);
  const t0 = new Date('2026-12-15T17:00:00Z').getTime();
  await sync.tick(new Date(t0));
  const l = calls.filter((c) => c.table === 'tesla_ladung');
  assert.equal(l.length, 1);
  assert.equal(l[0].rows.length, 2);
  assert.equal(l[0].onConflict, 'quelle,quelle_id');

  await sync.tick(new Date(t0 + 11 * 60000));
  assert.equal(calls.filter((c) => c.table === 'tesla_ladung').length, 1); // unverändert

  sessions.v = [MIT_SOC, { ...OHNE_SOC, chargedEnergy: 10.5 }];
  await sync.tick(new Date(t0 + 22 * 60000));
  const l2 = calls.filter((c) => c.table === 'tesla_ladung');
  assert.equal(l2.length, 2);
  assert.deepEqual(l2[1].rows.map((r) => r.quelle_id), ['127']);
});

test('Status: mit Werten schreiben, ohne Werte nur angesteckt/lädt', async () => {
  const state = { v: { loadpoints: [LP] } };
  const { sync, calls } = fake(state, { v: [] });
  const t0 = new Date('2026-12-16T10:00:00Z').getTime();
  await sync.tick(new Date(t0));
  const s1 = calls.filter((c) => c.table === 'tesla_status');
  assert.equal(s1.length, 1);
  assert.equal(s1[0].onConflict, 'fahrzeug');
  assert.equal(s1[0].rows[0].soc, 64);

  await sync.tick(new Date(t0 + 60000));
  assert.equal(calls.filter((c) => c.table === 'tesla_status').length, 1); // unverändert

  state.v = { loadpoints: [{ ...LP, vehicleSoc: 0, vehicleOdometer: 0, connected: false, charging: false, chargePower: 0 }] };
  await sync.tick(new Date(t0 + 120000));
  const row = calls.filter((c) => c.table === 'tesla_status')[1].rows[0];
  assert.equal(row.angesteckt, false);
  assert.ok(!('soc' in row), 'Ladestand bleibt auf dem letzten Wert');
});

test('Warn-Mail nach 60 min Laden ohne Ladestand, nicht öfter als alle 6 h', async () => {
  const state = { v: { loadpoints: [{ vehicleSoc: 0, connected: true, charging: true, chargePower: 10800 }] } };
  const { sync, mails } = fake(state, { v: [] });
  const t0 = new Date('2026-12-15T15:00:00Z').getTime();
  await sync.tick(new Date(t0));
  await sync.tick(new Date(t0 + 59 * 60000));
  assert.equal(mails.length, 0);
  await sync.tick(new Date(t0 + 61 * 60000));
  assert.equal(mails.length, 1);
  assert.match(mails[0], /Token/);
  await sync.tick(new Date(t0 + 120 * 60000));
  assert.equal(mails.length, 1);
});

test('evcc nicht erreichbar: kein Absturz, nichts geschrieben', async () => {
  const calls = [];
  const sync = new TeslaSync({ db: { upsert: async () => calls.push(1) }, evcc: async () => { throw new Error('ECONNREFUSED'); } });
  await sync.tick(new Date());
  assert.equal(calls.length, 0);
});

// --- Seite „Mein Tesla“ für evcc (/ext/), 16.12.2026 ---
const { monatsSummen, startExt } = require('./ext');

test('Monatssummen je Ort, PV-kWh aus Anteil, neueste zuerst', () => {
  const m = monatsSummen([
    { ort: 'muenchen', beginn: '2026-12-15T17:00:00Z', kwh: 10, pv_anteil: 50, preis_eur: 3 },
    { ort: 'muenchen', beginn: '2026-12-01T08:00:00Z', kwh: 5, pv_anteil: null, preis_eur: 1.5 },
    { ort: 'neukirchen', beginn: '2026-12-12T09:00:00Z', kwh: 44.7, pv_anteil: null, preis_eur: 20.13 },
    { ort: 'muenchen', beginn: '2026-11-30T23:30:00Z', kwh: 2, pv_anteil: 100, preis_eur: 0 }, // 1.12. Wiener Zeit
  ]);
  assert.deepEqual(m.map((z) => `${z.monat}|${z.ort}`), ['2026-12|muenchen', '2026-12|neukirchen']);
  assert.deepEqual(m[0], { monat: '2026-12', ort: 'muenchen', ladungen: 3, kwh: 17, pv_kwh: 7, preis_eur: 4.5 });
});

test('ext-Server: Seite, Übersicht, nur GET, 404', async () => {
  const db = {
    calls: 0,
    async select(table) {
      this.calls += 1;
      if (table === 'tesla_status') return [{ soc: 72, ort: 'muenchen' }];
      return [{ ort: 'neukirchen', beginn: '2026-12-12T09:00:00Z', kwh: 44.7, preis_eur: 20.13 }];
    },
  };
  const server = startExt({ db, port: 0 });
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await fetch(`${base}/`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes('Mein Tesla') && html.includes("fetch('api/uebersicht"), 'relative URL, damit es unter /ext/ läuft');
    r = await fetch(`${base}/api/uebersicht`);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.status.soc, 72);
    assert.equal(j.monate[0].ort, 'neukirchen');
    await fetch(`${base}/api/uebersicht`);
    assert.equal(db.calls, 2, 'zweiter Aufruf aus dem 60-s-Puffer');
    await fetch(`${base}/api/uebersicht?frisch=1`);
    assert.equal(db.calls, 4, 'Aktualisieren liest neu');
    assert.equal((await fetch(`${base}/api/uebersicht`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${base}/gibtsnicht`)).status, 404);
    assert.equal(server.address().address, '127.0.0.1');
  } finally {
    server.close();
  }
});
