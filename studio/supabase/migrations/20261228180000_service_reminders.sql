-- Reminders for each service, not each visit: eyebrows every week and a facial
-- every month are followed separately. Once a client has come for something three
-- times, her own usual gap is used in place of the one set for the service.

-- Eyebrows need doing sooner than the rest of threading. Left alone if already changed.
update public.services set rebook_days = 7 where name_en = 'Threading · Eyebrows' and rebook_days = 21;

-- Things that stand in for one another: whoever had a Hydra facial last week isn't
-- due for a Gold one, and full arms in Rica wax are full arms.
create or replace function public.service_kind(p_name text, p_category text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_category = 'Facials & Cleanups' then 'facial'
    when p_category = 'Hair' and (p_name ilike '%cut%' or p_name ilike '%trim%') then 'haircut'
    when p_category = 'Hair' and (p_name ilike '%spa%' or p_name ilike '%conditioning%') then 'hair spa'
    when p_name ilike '% wax · %' then 'wax ' || lower(split_part(p_name, ' · ', 2))
    else lower(p_name)
  end
$$;

-- The new column "due" lists what she is due for; the rest is as before.
drop function public.clients_due();
create function public.clients_due()
returns table (client_phone text, client_name text, last_visit date, last_services text,
               visit_count integer, due_on date, last_reminded date, due jsonb)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  return query
  with came as (
    select v.id, v.client_phone, v.client_name, v.visit_date, v.created_at
    from public.visits v where not v.voided and v.client_phone is not null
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
    from came c
    join public.visit_lines vl on vl.visit_id = c.id
    join public.services s on s.id = vl.service_id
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
         (select string_agg(distinct vl.service_name, ', ') from public.visit_lines vl where vl.visit_id = lv.id),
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

revoke execute on function public.clients_due(), public.service_kind(text, text) from public, anon;
grant execute on function public.clients_due(), public.service_kind(text, text) to authenticated, service_role;
