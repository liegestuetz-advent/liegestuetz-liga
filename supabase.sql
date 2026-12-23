-- Liegestütz-Liga: Datenbank einrichten.
-- Läuft im selben Supabase-Projekt wie der Advent, aber mit eigenen Tabellen (liga_...).
-- Supabase → SQL Editor → New query → alles einfügen → Run. Mehrfaches Ausführen schadet nicht.

-- Teilnehmer mit Tageszielen (Kniebeugen und Klimmzüge optional)
create table if not exists public.liga_participants (
  id         uuid primary key default gen_random_uuid(),
  nick       text not null check (char_length(btrim(nick)) between 1 and 24),
  goal_push  integer not null default 100 check (goal_push in (50, 100, 200)),
  goal_squat integer check (goal_squat in (20, 50, 100)),
  goal_pull  integer check (goal_pull in (5, 10, 20)),
  joined_at  timestamptz not null default now()
);
create unique index if not exists liga_participants_nick_unique on public.liga_participants (lower(btrim(nick)));

-- Geräte: ein Teilnehmer kann mehrere Handys/Browser haben
create table if not exists public.liga_devices (
  auth_id        uuid primary key,
  participant_id uuid not null references public.liga_participants(id) on delete cascade
);

-- Einträge je Übung und Tag; goal = Tagesziel, das an diesem Tag galt
create table if not exists public.liga_entries (
  participant_id uuid not null references public.liga_participants(id) on delete cascade,
  exercise   text not null check (exercise in ('push', 'squat', 'pull')),
  day        date not null check (day >= '2026-12-01' and day <= current_date + 1),
  count      integer not null check (count between 0 and 3000),
  goal       integer not null check (goal between 1 and 200),
  updated_at timestamptz not null default now(),
  primary key (participant_id, exercise, day)
);

-- Admins (an das Gerät gebunden, nicht an den Namen)
create table if not exists public.liga_admins (auth_id uuid primary key);
insert into public.liga_admins (auth_id) values ('ccfca98b-c4bd-4414-9694-c85bca64250f') on conflict do nothing;

-- Funktionen
create or replace function public.liga_my_participant() returns uuid
language sql stable security definer set search_path = public
as $$ select participant_id from public.liga_devices where auth_id = auth.uid() $$;

create or replace function public.liga_is_admin() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.liga_admins where auth_id = auth.uid()) $$;

-- Name eingeben = anmelden. Gibt es den Namen schon, macht man als diese Person weiter
-- (die mitgeschickten Ziele werden dann ignoriert).
create or replace function public.liga_join(p_nick text, p_push integer, p_squat integer, p_pull integer) returns json
language plpgsql security definer set search_path = public
as $$
declare
  n text := btrim(coalesce(p_nick, ''));
  pid uuid; existing boolean := true;
begin
  if auth.uid() is null then raise exception 'nicht angemeldet'; end if;
  if char_length(n) < 1 or char_length(n) > 24 then raise exception 'Name muss 1 bis 24 Zeichen haben'; end if;
  select id into pid from public.liga_participants where lower(btrim(nick)) = lower(n);
  if pid is null then
    insert into public.liga_participants (nick, goal_push, goal_squat, goal_pull)
      values (n, coalesce(p_push, 100), p_squat, p_pull)
      on conflict ((lower(btrim(nick)))) do nothing
      returning id into pid;
    if pid is null then
      select id into pid from public.liga_participants where lower(btrim(nick)) = lower(n);
    else
      existing := false;
    end if;
  end if;
  insert into public.liga_devices (auth_id, participant_id) values (auth.uid(), pid)
    on conflict (auth_id) do update set participant_id = excluded.participant_id;
  return json_build_object('id', pid, 'existing', existing);
end $$;

-- Regeln
alter table public.liga_participants enable row level security;
alter table public.liga_devices      enable row level security;
alter table public.liga_entries      enable row level security;
alter table public.liga_admins       enable row level security;

drop policy if exists "liga lesen" on public.liga_participants;
drop policy if exists "liga eigene ziele" on public.liga_participants;
drop policy if exists "liga admin loescht" on public.liga_participants;
drop policy if exists "liga eintraege lesen" on public.liga_entries;
drop policy if exists "liga eigene eintraege anlegen" on public.liga_entries;
drop policy if exists "liga eigene eintraege aendern" on public.liga_entries;
drop policy if exists "liga eigene eintraege loeschen" on public.liga_entries;

create policy "liga lesen" on public.liga_participants for select using (true);
create policy "liga eigene ziele" on public.liga_participants for update to authenticated
  using (id = public.liga_my_participant()) with check (id = public.liga_my_participant());
create policy "liga admin loescht" on public.liga_participants for delete to authenticated
  using (public.liga_is_admin());
create policy "liga eintraege lesen" on public.liga_entries for select using (true);
create policy "liga eigene eintraege anlegen" on public.liga_entries for insert to authenticated
  with check (participant_id = public.liga_my_participant());
create policy "liga eigene eintraege aendern" on public.liga_entries for update to authenticated
  using (participant_id = public.liga_my_participant()) with check (participant_id = public.liga_my_participant());
create policy "liga eigene eintraege loeschen" on public.liga_entries for delete to authenticated
  using (participant_id = public.liga_my_participant());

grant usage on schema public to anon, authenticated;
grant select on public.liga_participants, public.liga_entries to anon, authenticated;
grant update (nick, goal_push, goal_squat, goal_pull), delete on public.liga_participants to authenticated;
grant insert, update, delete on public.liga_entries to authenticated;
grant execute on function public.liga_my_participant(), public.liga_is_admin(),
  public.liga_join(text, integer, integer, integer) to authenticated;

-- Live-Updates
do $$ begin
  alter publication supabase_realtime add table public.liga_participants, public.liga_entries;
exception when duplicate_object then null; end $$;


-- =====================================================================
-- Teil 2: Aktionen (zeitlich begrenzt), MFP der Woche (Most Fit Person), Erinnerungen
-- =====================================================================

-- Aktionen, z. B. Liegestütz-Advent. Gezählt wird mit den normalen Einträgen.
--   daily = Tagesziele in Phasen, z. B. [{"from":"2027-11-21","to":"2027-11-21","goal":10}, …]
--   total = Gesamtziel pro Person im Zeitraum (target)
--   team  = gemeinsames Ziel aller Mitmachenden (target)
create table if not exists public.liga_events (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(btrim(title)) between 1 and 40),
  description text check (char_length(description) <= 240),
  exercise    text not null check (exercise in ('push', 'squat', 'pull')),
  kind        text not null check (kind in ('daily', 'total', 'team')),
  start_day   date not null,
  end_day     date not null,
  phases      jsonb,
  target      integer check (target between 1 and 10000000),
  created_at  timestamptz not null default now(),
  check (end_day >= start_day and end_day - start_day <= 366),
  check (case when kind = 'daily' then jsonb_typeof(phases) = 'array' else target is not null end)
);
create table if not exists public.liga_event_members (
  event_id       uuid not null references public.liga_events(id) on delete cascade,
  participant_id uuid not null references public.liga_participants(id) on delete cascade,
  joined_at      timestamptz not null default now(),
  primary key (event_id, participant_id)
);

alter table public.liga_events        enable row level security;
alter table public.liga_event_members enable row level security;
drop policy if exists "liga aktionen lesen" on public.liga_events;
drop policy if exists "liga aktionen admin" on public.liga_events;
drop policy if exists "liga mitglieder lesen" on public.liga_event_members;
drop policy if exists "liga mitmachen" on public.liga_event_members;
drop policy if exists "liga austreten" on public.liga_event_members;
create policy "liga aktionen lesen" on public.liga_events for select using (true);
create policy "liga aktionen admin" on public.liga_events for all to authenticated
  using (public.liga_is_admin()) with check (public.liga_is_admin());
create policy "liga mitglieder lesen" on public.liga_event_members for select using (true);
create policy "liga mitmachen" on public.liga_event_members for insert to authenticated
  with check (participant_id = public.liga_my_participant());
create policy "liga austreten" on public.liga_event_members for delete to authenticated
  using (participant_id = public.liga_my_participant() or public.liga_is_admin());
grant select on public.liga_events, public.liga_event_members to anon, authenticated;
grant insert, update, delete on public.liga_events to authenticated;
grant insert, delete on public.liga_event_members to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.liga_events, public.liga_event_members;
exception when duplicate_object then null; end $$;

-- Push-Abos (ein Eintrag pro Gerät). Nur über die Funktionen erreichbar.
create table if not exists public.liga_push_subs (
  endpoint       text primary key check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  participant_id uuid not null references public.liga_participants(id) on delete cascade,
  p256dh         text not null check (char_length(p256dh) <= 200),
  auth           text not null check (char_length(auth) <= 100),
  hour           smallint not null default 19 check (hour between 6 and 22),
  created_at     timestamptz not null default now(),
  last_sent date, last_urgent date, last_mvp date, last_test timestamptz
);
create index if not exists liga_push_subs_participant on public.liga_push_subs (participant_id);

-- Schlüssel für Web-Push (legt die Edge Function liga-push beim ersten Aufruf selbst an)
-- und ein Geheimnis, mit dem sich der stündliche Cron-Job bei der Funktion ausweist.
create table if not exists public.liga_push_config (
  id            smallint primary key default 1 check (id = 1),
  vapid_public  text,
  vapid_private jsonb,
  cron_secret   text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into public.liga_push_config (id) values (1) on conflict do nothing;

alter table public.liga_push_subs   enable row level security;
alter table public.liga_push_config enable row level security;
revoke all on public.liga_push_subs, public.liga_push_config from anon, authenticated;

create or replace function public.liga_vapid_public() returns text
language sql stable security definer set search_path = public
as $$ select vapid_public from public.liga_push_config where id = 1 $$;

create or replace function public.liga_push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_hour integer) returns void
language plpgsql security definer set search_path = public
as $$
declare pid uuid := public.liga_my_participant();
begin
  if pid is null then raise exception 'nicht angemeldet'; end if;
  insert into public.liga_push_subs as s (endpoint, participant_id, p256dh, auth, hour)
    values (p_endpoint, pid, p_p256dh, p_auth, coalesce(p_hour, 19))
    on conflict (endpoint) do update
      set participant_id = excluded.participant_id, p256dh = excluded.p256dh, auth = excluded.auth, hour = excluded.hour;
end $$;

create or replace function public.liga_push_unsubscribe(p_endpoint text) returns void
language sql security definer set search_path = public
as $$ delete from public.liga_push_subs where endpoint = p_endpoint and participant_id = public.liga_my_participant() $$;

create or replace function public.liga_push_hour(p_endpoint text) returns integer
language sql stable security definer set search_path = public
as $$ select hour from public.liga_push_subs where endpoint = p_endpoint and participant_id = public.liga_my_participant() $$;

create or replace function public.liga_fmt(x numeric) returns text
language sql immutable
as $$ select replace(to_char(round(x), 'FM999,999,990'), ',', '.') $$;

-- Wer bekommt jetzt welche Nachricht? (ändert nichts, damit man es gefahrlos testen kann)
--  * zur eigenen Uhrzeit: nur wenn die Woche (5 Tage) noch nicht voll ist und das Tagesziel fehlt,
--    oder wenn bei einer Aktion mit Tageszielen heute noch etwas fehlt
--  * um 21 Uhr eine letzte Erinnerung, aber nur, wenn es ohne heute nicht mehr reicht
--  * montags um 9 Uhr: MFP der letzten Woche (Punkte: Liegestütz 1, Kniebeuge 0,3, Klimmzug 3)
create or replace function public.liga_push_plan(p_now timestamptz default now())
returns table (ep text, key_p256dh text, key_auth text, mode text, title text, body text)
language plpgsql stable security definer set search_path = public
as $$
declare
  nb        timestamp := p_now at time zone 'Europe/Berlin';
  today     date := nb::date;
  hr        int  := extract(hour from nb)::int;
  dow       int  := extract(isodow from nb)::int;      -- 1 = Montag
  mon       date := today - (dow - 1);
  days_left int  := 8 - dow;                            -- inklusive heute
  pl jsonb := '{"push":"Liegestütze","squat":"Kniebeugen","pull":"Klimmzüge"}';
  sg jsonb := '{"push":"Liegestütz","squat":"Kniebeuge","pull":"Klimmzug"}';
  s record; ev record; ex text; m text;
  g int; gday int; cnt int; wk int; need int; r int; eg int;
  parts text[]; cparts text[]; notes text[]; wk_note text; crit_note text; crit boolean; is_c boolean;
  mvp_names text; mvp_pts numeric; my_pts numeric; my_rank int;
begin
  for s in
    select ps.endpoint, ps.p256dh, ps.auth, ps.hour, ps.last_sent, ps.last_urgent, ps.last_mvp,
           p.id as pid, p.goal_push, p.goal_squat, p.goal_pull
    from public.liga_push_subs ps join public.liga_participants p on p.id = ps.participant_id
  loop
    -- Montag 9 Uhr: MFP der letzten Woche
    if dow = 1 and hr = 9 and s.last_mvp is distinct from today then
      with pts as (
        select e.participant_id, sum(e.count * case e.exercise when 'push' then 1 when 'squat' then 0.3 else 3 end) as pts
        from public.liga_entries e where e.day between mon - 7 and mon - 1
        group by e.participant_id having sum(e.count) > 0
      ), rk as (select pts.participant_id, pts.pts, rank() over (order by pts.pts desc) as rnk from pts)
      select string_agg(p.nick, ' & ' order by p.nick) filter (where rk.rnk = 1),
             max(rk.pts) filter (where rk.rnk = 1),
             max(rk.pts) filter (where rk.participant_id = s.pid),
             max(rk.rnk) filter (where rk.participant_id = s.pid)
        into mvp_names, mvp_pts, my_pts, my_rank
        from rk join public.liga_participants p on p.id = rk.participant_id;
      if mvp_names is not null then
        ep := s.endpoint; key_p256dh := s.p256dh; key_auth := s.auth; mode := 'mvp';
        if my_rank = 1 then
          title := 'Du bist MFP der Woche!';
          body  := public.liga_fmt(my_pts) || ' Punkte letzte Woche. Verteidige den Titel!';
        else
          title := 'MFP der Woche: ' || mvp_names;
          body  := public.liga_fmt(mvp_pts) || ' Punkte. ' || case when my_rank is null
            then 'Neue Woche, neue Chance: hol dir den Titel!'
            else 'Du warst auf Platz ' || my_rank || ' mit ' || public.liga_fmt(my_pts) || ' Punkten. Neue Woche, neue Chance!' end;
        end if;
        return next;
      end if;
    end if;

    if s.hour = hr and s.last_sent is distinct from today then m := 'regular';
    elsif hr = 21 and s.hour < 21 and s.last_urgent is distinct from today then m := 'urgent';
    else continue;
    end if;

    parts := '{}'; cparts := '{}'; notes := '{}'; wk_note := null; crit_note := null; crit := false;
    foreach ex in array array['push', 'squat', 'pull'] loop
      g := case ex when 'push' then s.goal_push when 'squat' then s.goal_squat else s.goal_pull end;
      select e.count, e.goal into cnt, gday from public.liga_entries e
        where e.participant_id = s.pid and e.exercise = ex and e.day = today;
      cnt := coalesce(cnt, 0);
      r := null; is_c := false;
      if g is not null then
        g := coalesce(gday, g);
        select count(*) into wk from public.liga_entries e
          where e.participant_id = s.pid and e.exercise = ex and e.day between mon and mon + 6 and e.count >= e.goal;
        if wk < 5 and cnt < g then
          r := g - cnt; need := 5 - wk;
          if need = days_left then
            is_c := true; crit_note := 'Ohne heute wird deine Woche nicht mehr voll.';
          elsif wk_note is null then
            wk_note := case
              when need > days_left then 'Die 5 Tage sind diese Woche nicht mehr drin, aber jeder Punkt zählt für die MFP-Wertung.'
              else format('Woche %s/5: noch %s %s in %s Tagen.', wk, need,
                          case when need = 1 then 'Trainingstag' else 'Trainingstage' end, days_left)
            end;
          end if;
        end if;
      end if;
      for ev in
        select e.title as t, e.phases as ph from public.liga_events e
          join public.liga_event_members mm on mm.event_id = e.id
        where mm.participant_id = s.pid and e.kind = 'daily' and e.exercise = ex
          and today between e.start_day and e.end_day
      loop
        select (x->>'goal')::int into eg from jsonb_array_elements(ev.ph) x
          where today between (x->>'from')::date and (x->>'to')::date limit 1;
        if eg is not null and cnt < eg then
          is_c := true;
          if r is null or eg - cnt > r then r := eg - cnt; end if;
          notes := notes || format('„%s“: heute %s %s.', ev.t, eg, pl->>ex);
        end if;
      end loop;
      if r is not null then
        if is_c then
          crit := true; cparts := cparts || format('%s %s', r, case when r = 1 then sg->>ex else pl->>ex end);
        else
          parts := parts || format('%s %s', r, case when r = 1 then sg->>ex else pl->>ex end);
        end if;
      end if;
    end loop;
    parts := cparts || parts;                       -- Dringendes zuerst
    wk_note := coalesce(crit_note, wk_note);

    continue when coalesce(array_length(parts, 1), 0) = 0;
    continue when m = 'urgent' and not crit;
    ep := s.endpoint; key_p256dh := s.p256dh; key_auth := s.auth; mode := m;
    if m = 'urgent' then
      title := 'Letzte Chance für heute';
      body  := concat_ws(' ', 'Noch ' || array_to_string(parts, ', ') || '.',
                         crit_note,
                         nullif(array_to_string(notes, ' '), ''));
    else
      title := case when crit then 'Heute zählt: noch ' || parts[1] else 'Noch ' || parts[1] || ' heute' end;
      body  := concat_ws(' ',
                 case when array_length(parts, 1) > 1 then 'Dazu ' || array_to_string(parts[2:], ', ') || '.' end,
                 wk_note, nullif(array_to_string(notes, ' '), ''));
      if body = '' then body := 'Du schaffst das!'; end if;
    end if;
    return next;
  end loop;
end $$;

-- Wie liga_push_plan, merkt sich aber, was verschickt wurde (ruft die Edge Function auf)
create or replace function public.liga_push_due()
returns table (ep text, key_p256dh text, key_auth text, mode text, title text, body text)
language plpgsql security definer set search_path = public
as $$
declare today date := (now() at time zone 'Europe/Berlin')::date;
begin
  for ep, key_p256dh, key_auth, mode, title, body in select * from public.liga_push_plan(now()) loop
    update public.liga_push_subs ps set
      last_mvp    = case when mode = 'mvp'     then today else ps.last_mvp end,
      last_sent   = case when mode = 'regular' then today else ps.last_sent end,
      last_urgent = case when mode = 'urgent'  then today else ps.last_urgent end
    where ps.endpoint = ep;
    return next;
  end loop;
end $$;

revoke execute on function public.liga_push_plan(timestamptz), public.liga_push_due() from public, anon, authenticated;
grant execute on function public.liga_vapid_public() to anon, authenticated;
grant execute on function public.liga_push_subscribe(text, text, text, integer),
  public.liga_push_unsubscribe(text), public.liga_push_hour(text) to authenticated;

-- Stündlich die Edge Function liga-push anstoßen (die Uhrzeit-Logik steckt in liga_push_plan)
create extension if not exists pg_net;
create extension if not exists pg_cron;
select cron.schedule('liga-erinnerung', '0 * * * *', $job$
  select net.http_post(
    url := 'https://keoziaxxgwvzaxtmkhkc.supabase.co/functions/v1/liga-push',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-liga-secret', (select cron_secret from public.liga_push_config where id = 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000)
$job$);

-- =====================================================================
-- Teil 3: Verwaltungsseite (admin.html) mit Passwort, saisonale Themes
-- =====================================================================
-- Das Passwort steht NICHT in dieser Datei (das Repository ist öffentlich). Festlegen/ändern
-- im SQL Editor mit:   select public.liga_admin_set_password('NEUES-PASSWORT');
-- Gespeichert wird nur ein bcrypt-Hash. Wer sich anmeldet, ist auf diesem Gerät 30 Tage Admin.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.liga_admin_config (id int primary key default 1 check (id = 1), pw_hash text);
create table if not exists public.liga_admin_sessions (auth_id uuid primary key, expires_at timestamptz not null);
create table if not exists public.liga_admin_fails (at timestamptz not null default now());
alter table public.liga_admin_config   enable row level security;
alter table public.liga_admin_sessions enable row level security;
alter table public.liga_admin_fails    enable row level security;
revoke all on public.liga_admin_config, public.liga_admin_sessions, public.liga_admin_fails from anon, authenticated;

-- App-weite Einstellungen (für alle lesbar): theme = 'auto' (nach Monat), 'none' oder jan … dec
create table if not exists public.liga_settings (
  id int primary key default 1 check (id = 1),
  theme text not null default 'auto' check (theme in ('auto','none','jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'))
);
insert into public.liga_settings (id) values (1) on conflict do nothing;
alter table public.liga_settings enable row level security;
drop policy if exists "liga einstellungen lesen" on public.liga_settings;
create policy "liga einstellungen lesen" on public.liga_settings for select using (true);
grant select on public.liga_settings to anon, authenticated;
do $$ begin
  alter publication supabase_realtime add table public.liga_settings;
exception when duplicate_object then null; end $$;

-- Admin = festes Gerät (liga_admins) ODER gültige Anmeldung über die Verwaltungsseite
create or replace function public.liga_is_admin() returns boolean
language sql stable security definer set search_path = public
as $$ select auth.uid() is not null and (
  exists (select 1 from public.liga_admins where auth_id = auth.uid())
  or exists (select 1 from public.liga_admin_sessions where auth_id = auth.uid() and expires_at > now())) $$;

create or replace function public.liga_admin_set_password(p_password text) returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if char_length(coalesce(p_password, '')) < 6 then raise exception 'Passwort zu kurz'; end if;
  insert into public.liga_admin_config (id, pw_hash) values (1, crypt(p_password, gen_salt('bf', 10)))
    on conflict (id) do update set pw_hash = excluded.pw_hash;
  delete from public.liga_admin_sessions;            -- neues Passwort: alle abmelden
end $$;
revoke execute on function public.liga_admin_set_password(text) from public, anon, authenticated;

-- Ergebnis: 'ok' | 'wrong' | 'locked' | 'unset'
create or replace function public.liga_admin_login(p_password text) returns text
language plpgsql volatile security definer set search_path = public, extensions
as $$
declare h text;
begin
  if auth.uid() is null then raise exception 'nicht angemeldet'; end if;
  delete from public.liga_admin_fails where at < now() - interval '1 hour';
  if (select count(*) from public.liga_admin_fails) >= 20 then return 'locked'; end if;
  select pw_hash into h from public.liga_admin_config where id = 1;
  if h is null then return 'unset'; end if;
  if crypt(coalesce(p_password, ''), h) = h then
    insert into public.liga_admin_sessions (auth_id, expires_at) values (auth.uid(), now() + interval '30 days')
      on conflict (auth_id) do update set expires_at = excluded.expires_at;
    delete from public.liga_admin_sessions where expires_at < now();
    return 'ok';
  end if;
  insert into public.liga_admin_fails default values;
  return 'wrong';
end $$;

create or replace function public.liga_admin_logout() returns void
language sql security definer set search_path = public
as $$ delete from public.liga_admin_sessions where auth_id = auth.uid() $$;

-- Ist dieses Gerät fest eingetragen (dann gibt es nichts abzumelden)?
create or replace function public.liga_admin_fixed() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.liga_admins where auth_id = auth.uid()) $$;

create or replace function public.liga_set_theme(p_theme text) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.liga_is_admin() then raise exception 'Nur für Admins'; end if;
  update public.liga_settings set theme = p_theme where id = 1;
end $$;

revoke execute on function public.liga_admin_login(text), public.liga_admin_logout(), public.liga_admin_fixed(),
  public.liga_set_theme(text) from public, anon;
grant execute on function public.liga_admin_login(text), public.liga_admin_logout(), public.liga_admin_fixed(),
  public.liga_set_theme(text) to authenticated;
