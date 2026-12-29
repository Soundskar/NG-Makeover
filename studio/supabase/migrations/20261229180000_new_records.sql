-- New things to record: whether a client is new to the salon, where she heard of it,
-- why a discount was given (from a fixed list), and enquiries.

-- ============================================================
-- 1. New or not, and where she heard of us
-- ============================================================

-- Asked once per client, on her first bill in the app.
alter table public.clients
  -- True = she was already a client before the app. False = her first bill here was her first visit.
  add column came_before boolean,
  add column heard_from text check (heard_from in ('instagram', 'google', 'referral', 'walkin', 'website', 'other'));

-- ============================================================
-- 2. Enquiries
-- ============================================================
create table public.enquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 100),
  phone text check (phone ~ '^[6-9][0-9]{9}$'),
  wants text not null check (wants in ('bridal', 'party', 'salon', 'course')),
  event_day date,
  price_told integer check (price_told >= 0),
  heard_from text check (heard_from in ('instagram', 'google', 'referral', 'walkin', 'website', 'other')),
  note text check (length(note) <= 1000),
  status text not null default 'open' check (status in ('open', 'booked', 'lost')),
  lost_reason text check (lost_reason in ('price', 'date', 'elsewhere', 'no_reply', 'other', 'mistake')),
  asked_on date not null default public.today_ist(),
  closed_on date,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  check (lost_reason is null or status = 'lost')
);
create index on public.enquiries (status, asked_on);
create index on public.enquiries (phone);
alter table public.enquiries enable row level security;
revoke all on public.enquiries from public, anon, authenticated;
grant select, insert, update on public.enquiries to authenticated;
grant all on public.enquiries to service_role;
create policy enquiries_owner on public.enquiries for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
create trigger audit_enquiries after insert or update or delete on public.enquiries
  for each row execute function public.audit_row();

/** Keeps the day it was closed, whoever closes it. */
create function public.enquiry_closed() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'open' then new.closed_on := null;
  elsif tg_op = 'INSERT' or old.status <> new.status then new.closed_on := today_ist(); end if;
  return new;
end $$;
create trigger enquiry_closed before insert or update on public.enquiries
  for each row execute function public.enquiry_closed();

/** Where this number said she heard of us when she first asked. */
create function public.enquiry_heard_from(p_phone text) returns text
language sql stable security definer set search_path = public as $$
  select heard_from from enquiries where phone = p_phone and heard_from is not null order by created_at limit 1
$$;
revoke execute on function public.enquiry_heard_from(text) from public, anon, authenticated;

-- ============================================================
-- 3. Bills
-- ============================================================

-- The bill keeps the reason in words, as before; this is the same reason as a code, for counting.
-- The words are what the app sends (src/features/salon/discounts.ts); the Hindi ones are from older versions.
alter table public.visits add column discount_reason text generated always as (
  case when discount > 0 then case lower(trim(discount_note))
    when 'regular client' then 'regular' when 'पुरानी क्लाइंट' then 'regular' when 'regular' then 'regular'
    when 'offer' then 'offer' when 'ऑफ़र' then 'offer'
    when 'friend or family' then 'family' when 'दोस्त या परिवार' then 'family' when 'family' then 'family'
    when 'asked for less' then 'asked' when 'asked' then 'asked'
    else 'other' end end
) stored;

-- As before; also keeps what she answered. An answer already there stays unless a new one is given.
create or replace function public.log_visit(p jsonb) returns uuid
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
  update clients c set
      came_before = coalesce((p ->> 'came_before')::boolean, c.came_before),
      heard_from = coalesce(nullif(p ->> 'heard_from', ''), c.heard_from, enquiry_heard_from(c.phone))
    where c.phone = nullif(trim(p ->> 'client_phone'), '')
      and (c.came_before, c.heard_from) is distinct from
          (coalesce((p ->> 'came_before')::boolean, c.came_before), coalesce(nullif(p ->> 'heard_from', ''), c.heard_from, enquiry_heard_from(c.phone)));
  if v_request is not null then update saved_once set result = v_id where id = v_request; end if;
  return v_id;
end $$;

-- As before, with the two answers.
create or replace function public.client_card(p_phone text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (public.is_owner() or public.is_staff()) then null else (
    select jsonb_build_object(
      'phone', p_phone,
      'name', coalesce(c.name, (select client_name from public.visits where client_phone = p_phone and client_name is not null and not voided order by created_at desc limit 1)),
      'notes', c.notes,
      'birth_day', c.birth_day,
      'birth_month', c.birth_month,
      'review_asked_on', c.review_asked_on,
      'came_before', c.came_before,
      'heard_from', coalesce(c.heard_from, public.enquiry_heard_from(p_phone)),
      'visits', (select count(*) from public.visits where client_phone = p_phone and not voided),
      'last_visit', (select max(visit_date) from public.visits where client_phone = p_phone and not voided),
      'last_services', (select string_agg(vl.service_name, ', ' order by vl.sort) from public.visit_lines vl
                        where vl.visit_id = (select id from public.visits where client_phone = p_phone and not voided
                                             order by visit_date desc, created_at desc limit 1)),
      'next_booking', case when public.is_owner() then
                        (select jsonb_build_object('id', id, 'day', day, 'time', start_time, 'services', services_text)
                         from public.appointments where client_phone = p_phone and status = 'booked' and day >= public.today_ist()
                         order by day, start_time limit 1) end
    )
    from (select 1) one left join public.clients c on c.phone = p_phone
  ) end
$$;

-- The bill fills in her name from the number. Also when she is only a saved client, or has only asked.
create or replace function public.client_name_for_phone(p_phone text) returns text
language sql stable security definer set search_path = public as $$
  select case when public.is_owner() or public.is_staff() then coalesce(
    (select client_name from visits where client_phone = p_phone and client_name is not null and not voided order by created_at desc limit 1),
    -- Not after a cancelled bill: the name kept from it may be the mistake.
    (select name from clients where phone = p_phone and not exists (select 1 from visits where client_phone = p_phone)),
    (select name from enquiries where phone = p_phone order by created_at desc limit 1)) end
$$;

-- ============================================================
-- 4. Reports
-- ============================================================

-- A regular from before the app is not a new client on her first bill here.
do $$
declare
  v_def text := pg_get_functiondef('public.studio_report(date, date)'::regprocedure);
  v_old text := 'select client_phone, min(visit_date) as first_day';
  v_new text := 'select client_phone, case when exists (select 1 from public.clients c where c.phone = client_phone and c.came_before) then ''-infinity''::date else min(visit_date) end as first_day';
begin
  if position(v_old in v_def) = 0 then raise exception 'studio_report has changed'; end if;
  execute replace(v_def, v_old, v_new);
end $$;

/** Where new clients came from, why discounts were given, and what became of the enquiries. */
create function public.growth_report(p_from date, p_to date) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  return jsonb_build_object(
    'heard_from', (select coalesce(jsonb_agg(jsonb_build_object('from', h, 'count', n) order by h is null, n desc, h), '[]')
      from (select c.heard_from h, count(*) n from clients c
            join (select client_phone, min(visit_date) d from visits where not voided group by client_phone) f on f.client_phone = c.phone
            where f.d between p_from and p_to and c.came_before is not true group by 1) x),
    'discounts', (select coalesce(jsonb_agg(jsonb_build_object('reason', r, 'count', n, 'amount', a) order by a desc, r), '[]')
      from (select discount_reason r, count(*) n, sum(discount) a from visits
            where visit_date between p_from and p_to and not voided and discount > 0 group by 1) x),
    'enquiries', (select jsonb_build_object('asked', count(*), 'booked', count(*) filter (where status = 'booked'),
        'lost', count(*) filter (where status = 'lost'), 'open', count(*) filter (where status = 'open'))
      from enquiries where asked_on between p_from and p_to and lost_reason is distinct from 'mistake'),
    'lost', (select coalesce(jsonb_agg(jsonb_build_object('reason', r, 'count', n) order by n desc, r), '[]')
      from (select lost_reason r, count(*) n from enquiries
            where asked_on between p_from and p_to and status = 'lost' and lost_reason is distinct from 'mistake' group by 1) x));
end $$;
revoke execute on function public.growth_report(date, date) from public, anon;
grant execute on function public.growth_report(date, date) to authenticated;
