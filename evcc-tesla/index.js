'use strict';
/**
 * Startdatei für den NSSM-Dienst "evcc-tesla" auf dem Mini-PC München (neben evcc).
 * Liest die Einstellungen aus .env im selben Ordner.
 *
 *   node index.js          Dienstbetrieb (jede Minute) + Seite „Mein Tesla“ für evcc (EXT_PORT, Standard 7072)
 *   node index.js --test   evcc und Supabase prüfen, nichts schreiben
 */
const fs = require('fs');
const path = require('path');
const { Supabase } = require('./supabase');
const { TeslaSync, evccSessionsToRows, evccStateToStatus } = require('./tesla');
const { startExt } = require('./ext');

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^["']|["']$/g, '');
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
}

function log(msg) {
  console.log(`${new Date().toISOString()} ${msg}`);
}

function makeMailer(env) {
  if (!env.MAIL_USER || !env.MAIL_PASS || !env.MAIL_TO) {
    log('Hinweis: MAIL_USER/MAIL_PASS/MAIL_TO nicht gesetzt – Warnungen nur im Log');
    return async () => {};
  }
  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport({ service: 'gmail', auth: { user: env.MAIL_USER, pass: env.MAIL_PASS } });
  return async (text) => {
    await transport.sendMail({
      from: `"evcc München" <${env.MAIL_USER}>`,
      to: env.MAIL_TO,
      subject: 'evcc München: Tesla nicht erreichbar',
      text,
    });
    log(`Warn-Mail an ${env.MAIL_TO} gesendet`);
  };
}

async function main() {
  loadEnv(path.join(__dirname, '.env'));
  const env = process.env;
  const evccUrl = (env.EVCC_URL || 'http://127.0.0.1:7070').replace(/\/$/, '');
  const evcc = async (p) => {
    const res = await fetch(`${evccUrl}${p}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`evcc ${p}: ${res.status}`);
    return res.json();
  };
  const db = new Supabase({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY });

  if (process.argv.includes('--test')) {
    try {
      const rows = evccSessionsToRows(await evcc('/api/sessions'));
      log(`evcc: ${rows.length} Ladungen, davon ${rows.filter((r) => r.soc_ende != null).length} mit Ladestand`);
      log(`evcc: Stand jetzt ${JSON.stringify(evccStateToStatus(await evcc('/api/state')))}`);
    } catch (e) {
      log(`FEHLER evcc: ${e.message}`);
    }
    try {
      const n = await db.select('tesla_ladung', 'select=id&limit=1');
      await db.select('tesla_status', 'select=fahrzeug&limit=1');
      log(`Supabase: OK (Tabellen erreichbar, ${n.length ? 'schon Daten' : 'noch leer'})`);
    } catch (e) {
      log(`FEHLER Supabase: ${e.message}`);
    }
    return;
  }

  const sync = new TeslaSync({ db, evcc, warn: makeMailer(env), log });
  const intervalMs = Math.max(30, Number(env.POLL_SECONDS || 60)) * 1000;
  log(`evcc-tesla startet (evcc ${evccUrl}, alle ${intervalMs / 1000} s)`);
  // Seite „Mein Tesla“ für das evcc-Menü (evcc --custom-ext-port). EXT_PORT=0 schaltet sie ab.
  const extPort = Number(env.EXT_PORT === undefined || env.EXT_PORT === '' ? 7072 : env.EXT_PORT);
  if (extPort > 0) startExt({ db, port: extPort, log });
  const run = () => sync.tick().catch((e) => log(`Unerwarteter Fehler: ${e.stack || e.message}`));
  await run();
  setInterval(run, intervalMs);
}

main().catch((e) => {
  log(`FEHLER ${e.message}`);
  process.exit(1);
});
