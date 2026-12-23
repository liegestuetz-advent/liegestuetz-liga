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
