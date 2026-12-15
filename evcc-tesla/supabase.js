'use strict';
/** Schlanker Supabase-Zugriff über REST (PostgREST), ohne Zusatzpakete. service_role-Key bleibt in der .env. */
class Supabase {
  constructor({ url, key }) {
    if (!url || !key) throw new Error('SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY fehlen in .env');
    this.base = `${url.replace(/\/$/, '')}/rest/v1`;
    this.headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  }

  async req(method, path, body, extra = {}) {
    const res = await fetch(`${this.base}/${path}`, {
      method,
      headers: { ...this.headers, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const t = await res.text();
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${t.slice(0, 200)}`);
    return t ? JSON.parse(t) : null;
  }

  upsert(table, rows, onConflict) {
    return this.req('POST', `${table}?on_conflict=${encodeURIComponent(onConflict)}`, rows, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }

  select(table, query = '') {
    return this.req('GET', `${table}?${query}`);
  }
}

module.exports = { Supabase };
