-- Tesla-Tabellen · Tesla-Ladungen München + Neukirchen in einer Tabelle (15.12.2026)
--
-- Uli (15.12.2026): Die Autodaten, die wir schon haben, nutzen – München (evcc) und Neukirchen (Wallbox-Backend)
-- sollen sie gegenseitig sehen. Keine zusätzlichen Tesla-Abfragen.
--
-- Quellen:
--   München:    evcc /api/sessions (evcc.db) → Begleitdienst evcc-tesla (München) schreibt hier hinein
--   Neukirchen: Wallbox-Backend /api/sessions, nur P30X (eigener Tesla) → Wallbox-Backend schreibt hier hinein
-- Ladestand und km-Stand gibt es nur aus München (evcc fragt den Tesla), die Keba kennt sie nicht.
--
-- 1) tesla_ladung: eine Zeile je Ladung. (quelle, quelle_id) eindeutig → Collector kann beliebig oft nachtragen.
-- 2) tesla_status: eine Zeile, letzter bekannter Stand des Autos (aus evcc /api/state, nur während München lädt).
-- Lesen: angemeldete App-Nutzer. Schreiben: nur service_role (Collectoren). Wiederholbar.

-- 1) Ladungen -------------------------------------------------------------------------------------------
create table if not exists public.tesla_ladung (
  id            bigserial primary key,
  ort           text not null check (ort in ('muenchen', 'neukirchen')),
  quelle        text not null check (quelle in ('evcc', 'wallbox-backend')),
  quelle_id     text not null,                 -- evcc: session id · Wallbox-Backend: 's_…'
  beginn        timestamptz not null,
  ende          timestamptz,                   -- null = läuft noch
  kwh           numeric,
  pv_anteil     numeric,                       -- % (nur evcc)
  soc_start     numeric,                       -- % (nur evcc, fehlt ohne Tesla-Verbindung)
  soc_ende      numeric,
  km_stand      numeric,                       -- beim Anstecken (nur evcc)
  dauer_min     numeric,
  preis_eur     numeric,
  preis_kwh_eur numeric,
  erstellt_at   timestamptz not null default now(),
  geaendert_at  timestamptz not null default now(),
  unique (quelle, quelle_id)
);
create index if not exists tesla_ladung_beginn_idx on public.tesla_ladung (beginn desc);
comment on table public.tesla_ladung is 'Tesla-Ladungen München (evcc) und Neukirchen (Wallbox-Backend, P30X), je Ladung eine Zeile (SQL 67).';

-- 2) Letzter Stand --------------------------------------------------------------------------------------
create table if not exists public.tesla_status (
  fahrzeug      text primary key default 'Tesla Y',
  soc           numeric,                       -- %
  reichweite_km numeric,
  km_stand      numeric,
  ladelimit     numeric,                       -- % (im Auto eingestellt)
  ort           text check (ort in ('muenchen', 'neukirchen')),
  angesteckt    boolean,
  laedt         boolean,
  stand_at      timestamptz,                   -- Zeitpunkt der Werte
  geaendert_at  timestamptz not null default now()
);
comment on table public.tesla_status is 'Letzter bekannter Stand des Tesla (SQL 67). Ladestand/km nur aus evcc München.';

-- Rechte ------------------------------------------------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['tesla_ladung', 'tesla_status'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated read" on public.%I', t);
    execute format('create policy "Authenticated read" on public.%I for select to authenticated using (auth.uid() is not null)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on sequence public.tesla_ladung_id_seq to service_role;

-- Ergänzt 15.12.2026: alles, was evcc vom Tesla ausliest
alter table public.tesla_status add column if not exists ladeende_at timestamptz;
alter table public.tesla_status add column if not exists klima_aktiv boolean;
comment on column public.tesla_status.ladeende_at is 'Voraussichtliches Ladeende (evcc Restzeit), nur während des Ladens';
comment on column public.tesla_status.klima_aktiv is 'Klimatisierung aktiv (evcc vehicleClimaterActive)';

-- Prüfen
select 'tesla_ladung' tabelle, count(*) zeilen from public.tesla_ladung
union all
select 'tesla_status', count(*) from public.tesla_status;
