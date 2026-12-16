'use strict';
/**
 * Modul „Mein Tesla“ für das evcc-Menü „Mehr“ (16.12.2026)
 *
 * evcc ab 0.321 leitet /ext/ an einen lokalen Dienst weiter:
 *   evcc.exe … --custom-ext-port 7072 --custom-ext-title "Mein Tesla"
 * Dieser kleine Webserver lauscht nur auf 127.0.0.1 und ist damit nur über evcc erreichbar
 * (Heimnetz, Tailscale, evcc-App). evcc selbst bleibt unverändert.
 *
 *   GET /                 Seite (public/ext.html)
 *   GET /api/uebersicht   letzter Stand + Ladungen München/Neukirchen (12 Monate) + Monatssummen
 *
 * Gleiche Daten wie „Mein Tesla“ im Wallbox Manager (src/tesla-sync.js), gleiche Monatslogik.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const rund = (v, n = 2) => (num(v) == null ? null : Math.round(num(v) * 10 ** n) / 10 ** n);

/** Monatssummen je Ort, neueste zuerst (wie im Wallbox Manager) */
function monatsSummen(ladungen) {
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

async function uebersicht(db) {
  const seit = new Date(Date.now() - 365 * 86400000).toISOString();
  const [status, ladungen] = await Promise.all([
    db.select('tesla_status', 'select=*&limit=1'),
    db.select('tesla_ladung', `select=ort,quelle_id,beginn,ende,kwh,pv_anteil,soc_start,soc_ende,km_stand,dauer_min,preis_eur&beginn=gte.${seit}&order=beginn.desc&limit=1000`),
  ]);
  return { ok: true, status: (status && status[0]) || null, ladungen, monate: monatsSummen(ladungen) };
}

/** Startet den Webserver. Gibt den http.Server zurück (port 0 = beliebiger freier Port, für Tests). */
function startExt({ db, port, host = '127.0.0.1', log = () => {} }) {
  const seite = path.join(__dirname, 'public', 'ext.html');
  let cache = null;
  let cacheAt = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    if (req.method !== 'GET') return send(405, 'text/plain; charset=utf-8', 'Nur GET');
    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return send(200, 'text/html; charset=utf-8', fs.readFileSync(seite));
      }
      if (url.pathname === '/api/uebersicht') {
        if (!cache || Date.now() - cacheAt > 60 * 1000 || url.searchParams.has('frisch')) {
          cache = await uebersicht(db);
          cacheAt = Date.now();
        }
        return send(200, 'application/json; charset=utf-8', JSON.stringify(cache));
      }
      return send(404, 'text/plain; charset=utf-8', 'Nicht gefunden');
    } catch (e) {
      log(`ext: ${e.message}`);
      return send(502, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: e.message }));
    }
  });
  server.listen(port, host, () => log(`ext: „Mein Tesla“ auf http://${host}:${server.address().port} (in evcc unter /ext/)`));
  return server;
}

module.exports = { monatsSummen, uebersicht, startExt };
