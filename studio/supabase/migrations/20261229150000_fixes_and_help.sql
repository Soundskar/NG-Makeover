-- 1. Nothing is saved twice when the internet drops just after Save.
-- 2. An advance that is more than the bill can be given back.
-- 3. Staff lower a price with the discount (reason and limit), not by retyping it.
-- 4. Services used from an offer count as visits in the reminders.
-- 5. A complete copy for the automatic backup.
-- 6. Help requests from Mom, and problems the app notices, for the dashboard.

-- ============================================================
-- 1. Saved once
-- ============================================================

-- Each Save button sends the same id until it hears that the save worked.
create table public.saved_once (
  id uuid primary key,
  what text not null,
  sent text not null,
  result uuid,
  saved_by uuid not null default auth.uid(),
  saved_at timestamptz not null default now()
);
alter table public.saved_once enable row level security;
revoke all on public.saved_once from public, anon, authenticated;
grant all on public.saved_once to service_role;

/** True = go on and save. False = this was saved already. Two at once wait for each other. */
create function public.first_time(p_id uuid, p_what text, p_sent text) returns boolean
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  insert into saved_once (id, what, sent) values (p_id, p_what, md5(p_sent)) on conflict (id) do nothing;
  if found then return true; end if;
  select * into r from saved_once where id = p_id;
  if r.saved_by <> auth.uid() then raise exception 'Not allowed.'; end if;
  if r.what <> p_what or r.sent <> md5(p_sent) then
    raise exception 'This was already saved before you changed it. Check the day''s entries.';
  end if;
  return false;
end $$;
revoke execute on function public.first_time(uuid, text, text) from public, anon, authenticated;

alter function public.log_visit(jsonb) rename to log_visit_now;
revoke execute on function public.log_visit_now(jsonb) from public, anon, authenticated;

create function public.log_visit(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_request uuid := nullif(p ->> 'request_id', '')::uuid;
  v_id uuid;
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  if v_request is not null and not first_time(v_request, 'bill', (p - 'request_id')::text) then
    select result into v_id from saved_once where id = v_request;
    return v_id;
  end if;
  -- A lower price is a discount: it needs a reason and keeps to the limit.
  if not public.is_owner() and jsonb_typeof(p -> 'lines') = 'array' and exists (
    select 1 from jsonb_array_elements(p -> 'lines') l
    join services s on s.id = (l ->> 'service_id')::uuid
    where (l ->> 'price')::int < coalesce(s.price_min, s.price)
  ) then
    raise exception 'The price is below the menu. Use Discount instead.';
  end if;
  v_id := log_visit_now(p);
  if v_request is not null then update saved_once set result = v_id where id = v_request; end if;
  return v_id;
end $$;
revoke execute on function public.log_visit(jsonb) from public, anon;
grant execute on function public.log_visit(jsonb) to authenticated;

alter function public.add_advance(uuid, integer, text) rename to add_advance_now;
revoke execute on function public.add_advance_now(uuid, integer, text) from public, anon, authenticated;

create function public.add_advance(p_appointment uuid, p_amount integer, p_mode text, p_request uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_request is not null and not first_time(p_request, 'advance', concat_ws('|', p_appointment, p_amount, p_mode)) then
    select result into v_id from saved_once where id = p_request;
    return v_id;
  end if;
  v_id := add_advance_now(p_appointment, p_amount, p_mode);
  if p_request is not null then update saved_once set result = v_id where id = p_request; end if;
  return v_id;
end $$;
revoke execute on function public.add_advance(uuid, integer, text, uuid) from public, anon;
grant execute on function public.add_advance(uuid, integer, text, uuid) to authenticated;

alter function public.collect_udhaar_for_phone(text, integer, text) rename to collect_udhaar_for_phone_now;
revoke execute on function public.collect_udhaar_for_phone_now(text, integer, text) from public, anon, authenticated;

create function public.collect_udhaar_for_phone(p_phone text, p_amount integer, p_mode text, p_request uuid default null) returns integer
language plpgsql security definer set search_path = public as $$
begin
  if p_request is not null and not first_time(p_request, 'udhaar', concat_ws('|', p_phone, p_amount, p_mode)) then
    return p_amount;
  end if;
  return collect_udhaar_for_phone_now(p_phone, p_amount, p_mode);
end $$;
revoke execute on function public.collect_udhaar_for_phone(text, integer, text, uuid) from public, anon;
grant execute on function public.collect_udhaar_for_phone(text, integer, text, uuid) to authenticated;

-- ============================================================
-- 2. Giving an advance back
-- ============================================================

-- Money given back is a minus entry on the day it leaves the drawer, so every
-- total (closing, reports, sheets) already counts it.
alter table public.appointment_advances drop constraint appointment_advances_amount_check;
alter table public.appointment_advances add constraint appointment_advances_amount_check check (amount <> 0);

create function public.return_advance(p_appointment uuid, p_amount integer, p_mode text, p_request uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_left integer;
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  if p_request is not null and not first_time(p_request, 'return', concat_ws('|', p_appointment, p_amount, p_mode)) then
    select result into v_id from saved_once where id = p_request;
    return v_id;
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount.'; end if;
  if p_mode is null or p_mode not in ('cash', 'upi', 'card', 'bank') then raise exception 'Choose how it was paid.'; end if;
  perform 1 from appointments where id = p_appointment for update;
  if not found then raise exception 'Entry not found.'; end if;
  select coalesce((select sum(amount) from appointment_advances where appointment_id = p_appointment and not voided), 0)
       - coalesce((select sum(paid_advance) from visits where appointment_id = p_appointment and not voided), 0) into v_left;
  if p_amount > v_left then raise exception 'Only % of the advance is left.', v_left; end if;
  insert into appointment_advances (appointment_id, amount, mode, received_by)
  values (p_appointment, -p_amount, p_mode, auth.uid()) returning id into v_id;
  if p_request is not null then update saved_once set result = v_id where id = p_request; end if;
  return v_id;
end $$;
revoke execute on function public.return_advance(uuid, integer, text, uuid) from public, anon;
grant execute on function public.return_advance(uuid, integer, text, uuid) to authenticated;

/** An advance can't be cancelled once it has been given back. */
create function public.advance_not_below_zero() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select coalesce(sum(amount), 0) from appointment_advances where appointment_id = new.appointment_id and not voided) < 0 then
    raise exception 'This advance was already given back.';
  end if;
  return null;
end $$;
create trigger advance_not_below_zero after update of voided on public.appointment_advances
  for each row when (new.voided and not old.voided) execute function public.advance_not_below_zero();

-- ============================================================
-- 4. Reminders know about services used from an offer
-- ============================================================

create or replace function public.clients_due()
returns table (client_phone text, client_name text, last_visit date, last_services text,
               visit_count integer, due_on date, last_reminded date, due jsonb)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  return query
  with used as (
    select co.client_phone, co.client_name, u.done_on, u.created_at, u.id, i.service_id, coalesce(s.name_en, i.label) as service_name
    from public.client_offer_uses u
    join public.client_offer_items i on i.id = u.item_id
    join public.client_offers co on co.id = i.client_offer_id
    left join public.services s on s.id = i.service_id
    where not u.voided
  ), came as (
    select v.id, v.client_phone, v.client_name, v.visit_date, v.created_at
    from public.visits v where not v.voided and v.client_phone is not null
    union all
    -- One visit a day, however many services of the offer she had, and none if there is a bill too.
    select * from (
      select distinct on (u.client_phone, u.done_on) u.id, u.client_phone, u.client_name, u.done_on, u.created_at
      from used u
      where not exists (select 1 from public.visits v where v.client_phone = u.client_phone and v.visit_date = u.done_on and not v.voided)
      order by u.client_phone, u.done_on, u.created_at desc) o
  ), had as (
    select v.client_phone, v.visit_date, vl.service_id, vl.service_name
    from public.visits v join public.visit_lines vl on vl.visit_id = v.id
    where not v.voided and v.client_phone is not null
    union all
    select u.client_phone, u.done_on, u.service_id, u.service_name from used u
  ), last_visit as (
    select distinct on (c.client_phone) c.id, c.client_phone, c.visit_date,
      count(*) over (partition by c.client_phone)::int as n
    from came c order by c.client_phone, c.visit_date desc, c.created_at desc
  ), latest_name as (
    select distinct on (c.client_phone) c.client_phone, c.client_name
    from came c where c.client_name is not null
    order by c.client_phone, c.visit_date desc, c.created_at desc
  ), done as (
    -- One row for each day she had each kind of service.
    select distinct on (c.client_phone, k.kind, c.visit_date)
      c.client_phone, k.kind, c.visit_date, s.name_en, s.name_hi, s.rebook_days::int as usual
    from had c
    join public.services s on s.id = c.service_id
    join public.service_categories sc on sc.id = s.category_id
    cross join lateral (select public.service_kind(s.name_en, sc.name_en) as kind) k
    where s.rebook_days is not null
    order by c.client_phone, k.kind, c.visit_date, s.rebook_days, s.name_en
  ), gaps as (
    select d.*, d.visit_date - lag(d.visit_date) over (partition by d.client_phone, d.kind order by d.visit_date) as gap
    from done d
  ), habits as (
    select g.client_phone, g.kind, count(g.gap) as n,
      percentile_cont(0.5) within group (order by g.gap) as middle
    from gaps g group by g.client_phone, g.kind
  ), latest as (
    select distinct on (d.client_phone, d.kind) d.*
    from done d order by d.client_phone, d.kind, d.visit_date desc
  ), waits as (
    select l.client_phone, l.name_en, l.name_hi, l.visit_date, h.n >= 2 as own_gap,
      case when h.n >= 2 then least(greatest(round(h.middle)::int, 5), 180) else l.usual end as days
    from latest l join habits h on h.client_phone = l.client_phone and h.kind = l.kind
  ), due as (
    select w.client_phone, min(w.visit_date + w.days) as first_due,
      jsonb_agg(jsonb_build_object('name_en', w.name_en, 'name_hi', w.name_hi, 'done_on', w.visit_date,
        'due_on', w.visit_date + w.days, 'days', w.days, 'own_gap', w.own_gap) order by w.visit_date + w.days, w.name_en) as list
    from waits w join last_visit lv on lv.client_phone = w.client_phone
    where w.visit_date + w.days <= public.today_ist()
      -- She has been coming without it for a long time: she no longer wants it.
      and not (lv.visit_date > w.visit_date and w.visit_date + 3 * w.days < public.today_ist())
    group by w.client_phone
  ), followups as (
    select f.client_phone,
      max(f.noted_on) filter (where f.kind = 'reminded') as reminded,
      bool_or(f.kind = 'stop') as stopped
    from public.client_followups f group by f.client_phone
  )
  select d.client_phone, coalesce(cl.name, ln.client_name), lv.visit_date,
         (select string_agg(distinct h.service_name, ', ') from had h where h.client_phone = lv.client_phone and h.visit_date = lv.visit_date),
         lv.n, d.first_due, fu.reminded, d.list
  from due d
  join last_visit lv on lv.client_phone = d.client_phone
  left join latest_name ln on ln.client_phone = d.client_phone
  left join public.clients cl on cl.phone = d.client_phone
  left join followups fu on fu.client_phone = d.client_phone
  where not coalesce(fu.stopped, false)
    -- She was here in the last two days: too soon to write to her.
    and lv.visit_date <= public.today_ist() - 3
    and (fu.reminded is null or fu.reminded < lv.visit_date or fu.reminded <= public.today_ist() - 14)
    and not exists (select 1 from public.appointments ap
                    where ap.client_phone = d.client_phone and ap.status = 'booked' and ap.day >= public.today_ist())
  order by d.first_due desc, d.client_phone;
end $$;

-- ============================================================
-- 5. The automatic backup
-- ============================================================

/** Every table as it stands, except the employees' PINs. Server only. */
create function public.backup_all() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t record; r jsonb; v_all jsonb := '{}';
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename not in ('staff_logins', 'saved_once') order by 1 loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from public.%I x', t.tablename) into r;
    v_all := v_all || jsonb_build_object(t.tablename, r);
  end loop;
  return v_all;
end $$;
revoke execute on function public.backup_all() from public, anon, authenticated;
grant execute on function public.backup_all() to service_role;

-- A private place for the copies. (The test database has no storage.)
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do nothing;
  end if;
end $$;

-- ============================================================
-- 6. Help
-- ============================================================

-- The WhatsApp number help requests are sent to.
alter table public.settings add column helper_phone text check (helper_phone ~ '^[6-9][0-9]{9}$');

create table public.help_requests (
  id uuid primary key default gen_random_uuid(),
  -- ask = Mom asked. auto = the app noticed a problem by itself.
  kind text not null check (kind in ('ask', 'auto')),
  text text not null check (length(trim(text)) between 1 and 1000),
  place text,
  times integer not null default 1,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  done_at timestamptz
);
create index on public.help_requests (created_at);
alter table public.help_requests enable row level security;
revoke all on public.help_requests from public, anon, authenticated;
grant select on public.help_requests to authenticated;
grant all on public.help_requests to service_role;
create policy help_read on public.help_requests for select to authenticated using (public.is_owner());

create function public.ask_help(p_text text, p_request uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_text text := trim(p_text);
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  if p_request is not null and not first_time(p_request, 'help', coalesce(v_text, '')) then
    select result into v_id from saved_once where id = p_request;
    return v_id;
  end if;
  insert into help_requests (kind, text) values ('ask', left(v_text, 1000)) returning id into v_id;
  if p_request is not null then update saved_once set result = v_id where id = p_request; end if;
  return v_id;
end $$;

create function public.set_help_done(p_id uuid, p_done boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  update help_requests set done_at = case when p_done then now() end where id = p_id and kind = 'ask';
  if not found then raise exception 'Entry not found.'; end if;
end $$;

/** A problem the app noticed. Long numbers and quoted values are taken out, so no client details are kept. */
create function public.report_problem(p_text text, p_place text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_text text := left(regexp_replace(regexp_replace(trim(coalesce(p_text, '')), ':\s*"[^"]*"', ': …', 'g'), '\d{4,}', '…', 'g'), 300);
  v_place text := left(regexp_replace(coalesce(p_place, ''), '[0-9a-f]{8}-[0-9a-f-]{27}|\d{4,}|\?.*$', '…', 'g'), 100);
begin
  if not public.is_member() or v_text = '' then return; end if;
  update help_requests set times = times + 1, last_at = now()
    where kind = 'auto' and done_at is null and text = v_text and place = v_place;
  if found then return; end if;
  -- One broken phone can't fill the list.
  if (select count(*) from help_requests where kind = 'auto' and created_at > now() - interval '1 day') >= 20 then return; end if;
  insert into help_requests (kind, text, place) values ('auto', v_text, v_place);
end $$;

revoke execute on function public.ask_help(text, uuid), public.set_help_done(uuid, boolean), public.report_problem(text, text) from public, anon;
grant execute on function public.ask_help(text, uuid), public.set_help_done(uuid, boolean), public.report_problem(text, text) to authenticated;

/** For the dashboard: what is open, what was finished in the last 30 days, and problems seen in the last 14. Server only. */
create function public.help_feed() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'kind', kind, 'text', text, 'place', place, 'times', times,
    'at', created_at, 'date', to_char(created_at at time zone 'Asia/Kolkata', 'DD Mon YYYY'),
    'status', case when done_at is null then 'Open' else 'Done' end) order by created_at), '[]')
  from (select * from help_requests where case kind when 'auto' then last_at > now() - interval '14 days' else done_at is null or done_at > now() - interval '30 days' end order by created_at desc limit 100) h
$$;
revoke execute on function public.help_feed() from public, anon, authenticated;
grant execute on function public.help_feed() to service_role;
