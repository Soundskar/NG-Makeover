-- Salon improvements: services done by two or more people, a reason (and an
-- optional staff limit) for discounts, and threading split into its parts.

-- ============================================================
-- Shared services. staff_id stays the first person; shared_with holds the rest.
-- Shared work is shown separately and never counted towards commission.
-- ============================================================
alter table public.visit_lines add column shared_with uuid[] not null default '{}';

-- The largest discount staff may give alone, in percent. Null = no limit.
alter table public.settings
  add column staff_discount_limit smallint check (staff_discount_limit between 0 and 100);

-- As before, plus lines[].shared_with, a required reason and the staff limit.
create or replace function public.log_visit(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_date date := coalesce((p ->> 'visit_date')::date, public.today_ist());
  v_subtotal integer;
  v_discount integer := coalesce((p ->> 'discount')::int, 0);
  v_total integer;
  v_cash integer := coalesce((p ->> 'paid_cash')::int, 0);
  v_upi integer := coalesce((p ->> 'paid_upi')::int, 0);
  v_card integer := coalesce((p ->> 'paid_card')::int, 0);
  v_udhaar integer := coalesce((p ->> 'paid_udhaar')::int, 0);
  v_advance integer := coalesce((p ->> 'paid_advance')::int, 0);
  v_appt uuid := nullif(p ->> 'appointment_id', '')::uuid;
  v_avail integer;
  v_name text := nullif(trim(p ->> 'client_name'), '');
  v_phone text := nullif(trim(p ->> 'client_phone'), '');
  a record;
  l jsonb;
  s record;
  i integer := 0;
  v_limit smallint;
  v_others uuid[];
begin
  if not (public.is_owner() or public.is_staff()) then
    raise exception 'Not allowed.';
  end if;
  if not public.is_owner() and v_date <> public.today_ist() then
    raise exception 'Entries can only be added for today.';
  end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then
    raise exception 'Add at least one service.';
  end if;
  if v_cash < 0 or v_upi < 0 or v_card < 0 or v_udhaar < 0 or v_advance < 0 then
    raise exception 'Payment amounts can''t be negative.';
  end if;

  if v_appt is not null then
    select * into a from public.appointments where id = v_appt for update;
    if not found or a.status <> 'booked' then raise exception 'This booking is already closed.'; end if;
    select coalesce(sum(amount), 0) into v_avail
      from public.appointment_advances where appointment_id = v_appt and not voided;
    if v_advance > v_avail then raise exception 'Only % was paid in advance.', v_avail; end if;
  elsif v_advance > 0 then
    raise exception 'An advance must come from a booking.';
  end if;

  select coalesce(sum((x ->> 'price')::int), 0) into v_subtotal from jsonb_array_elements(p -> 'lines') x;
  if v_discount < 0 or v_discount > v_subtotal then
    raise exception 'The discount can''t be more than the bill.';
  end if;
  v_total := v_subtotal - v_discount;
  if v_cash + v_upi + v_card + v_udhaar + v_advance <> v_total then
    raise exception 'Payment (%) does not match the total (%).', v_cash + v_upi + v_card + v_udhaar + v_advance, v_total;
  end if;
  if v_discount > 0 then
    if nullif(trim(p ->> 'discount_note'), '') is null then
      raise exception 'Write a reason for the discount.';
    end if;
    select staff_discount_limit into v_limit from public.settings;
    if v_limit is not null and not public.is_owner() and v_discount * 100::bigint > v_subtotal * v_limit::bigint then
      raise exception 'Staff can give a discount of up to %. Ask the owner for more.', v_limit || '%';
    end if;
  end if;
  if v_udhaar > 0 and (v_name is null or v_phone is null) then
    raise exception 'Udhaar needs the client''s name and phone.';
  end if;

  insert into public.visits (visit_date, client_name, client_phone, total, discount, discount_note,
                             paid_cash, paid_upi, paid_card, paid_udhaar, paid_advance, appointment_id, note, created_by)
  values (v_date, v_name, v_phone, v_total, v_discount,
          case when v_discount > 0 then nullif(trim(p ->> 'discount_note'), '') end,
          v_cash, v_upi, v_card, v_udhaar, v_advance, v_appt, nullif(trim(p ->> 'note'), ''), auth.uid())
  returning id into v_id;

  for l in select * from jsonb_array_elements(p -> 'lines') loop
    select id, name_en, price into s from public.services where id = (l ->> 'service_id')::uuid;
    if not found then
      raise exception 'Unknown service.';
    end if;
    if not exists (
      select 1 from public.profiles
      where id = (l ->> 'staff_id')::uuid and active and (is_staff or is_owner)
    ) then
      raise exception 'Unknown staff member.';
    end if;
    -- Everyone else who worked on this service (never the same person twice).
    select coalesce(array_agg(distinct x::uuid), '{}') into v_others
      from jsonb_array_elements_text(coalesce(l -> 'shared_with', '[]'::jsonb)) x
      where x::uuid <> (l ->> 'staff_id')::uuid;
    if exists (
      select 1 from unnest(v_others) o
      where not exists (select 1 from public.profiles where id = o and active and (is_staff or is_owner))
    ) then
      raise exception 'Unknown staff member.';
    end if;
    if (l ->> 'price')::int < 0 then
      raise exception 'Price can''t be negative.';
    end if;
    insert into public.visit_lines (visit_id, service_id, service_name, list_price, price, staff_id, shared_with, sort)
    values (v_id, s.id, s.name_en, s.price, (l ->> 'price')::int, (l ->> 'staff_id')::uuid, v_others, i);
    i := i + 1;
  end loop;

  -- Share the discount across the lines by price, to the rupee (largest remainder).
  if v_discount > 0 then
    update public.visit_lines vl set discount = a2.share
    from (
      select id, base + case when rk <= leftover then 1 else 0 end as share
      from (
        select id, base,
          row_number() over (order by frac desc, sort) as rk,
          v_discount - sum(base) over () as leftover
        from (
          select id, sort,
            (v_discount::bigint * price / v_subtotal)::int as base,
            (v_discount::bigint * price % v_subtotal) as frac
          from public.visit_lines where visit_id = v_id
        ) b
      ) c
    ) a2
    where vl.id = a2.id;
  end if;

  if v_appt is not null then
    update public.appointments set status = 'done', visit_id = v_id where id = v_appt;
  end if;
  if v_phone is not null then
    perform public.remember_client(v_phone, v_name);
  end if;

  return v_id;
end $$;

-- The services I did, alone or with others. The return type changes, so drop first.
drop function public.my_work(date, date);
create function public.my_work(p_from date, p_to date)
returns table (day date, service_name text, list_price integer, price integer, discount integer,
               logged_at timestamptz, staff_ids uuid[])
language sql stable security definer set search_path = public as $$
  select v.visit_date, l.service_name, l.list_price, l.price, l.discount, v.created_at, l.staff_id || l.shared_with
  from public.visit_lines l
  join public.visits v on v.id = l.visit_id
  where public.is_member() and (l.staff_id = auth.uid() or auth.uid() = any(l.shared_with))
    and v.visit_date between p_from and p_to and not v.voided
  order by v.visit_date desc, v.created_at desc, l.sort
$$;

-- Everyone's work over a period. The first columns are work done alone (for
-- commission); shared_* is the full value of the services done with others.
drop function public.work_by_staff(date, date);
create function public.work_by_staff(p_from date, p_to date)
returns table (staff_id uuid, services bigint, menu_value bigint, charged bigint, discount bigint, net bigint,
               shared_services bigint, shared_net bigint)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  return query
    select w.person, count(*) filter (where w.alone),
           coalesce(sum(w.list_price) filter (where w.alone), 0)::bigint,
           coalesce(sum(w.price) filter (where w.alone), 0)::bigint,
           coalesce(sum(w.discount) filter (where w.alone), 0)::bigint,
           coalesce(sum(w.price - w.discount) filter (where w.alone), 0)::bigint,
           count(*) filter (where not w.alone),
           coalesce(sum(w.price - w.discount) filter (where not w.alone), 0)::bigint
    from (
      select unnest(l.staff_id || l.shared_with) as person, cardinality(l.shared_with) = 0 as alone,
             l.list_price, l.price, l.discount
      from public.visit_lines l
      join public.visits v on v.id = l.visit_id
      where v.visit_date between p_from and p_to and not v.voided
    ) w
    group by w.person;
end $$;

revoke execute on function public.my_work(date, date), public.work_by_staff(date, date) from public, anon;
grant execute on function public.my_work(date, date), public.work_by_staff(date, date) to authenticated, service_role;

-- As before; work per person leaves out shared services, which get their own total.
create or replace function public.studio_report(p_from date, p_to date) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare r jsonb;
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'Choose a shorter period.'; end if;

  with v as (
    select * from public.visits where visit_date between p_from and p_to and not voided
  ), l as (
    select vl.* from public.visit_lines vl join v on v.id = vl.visit_id
  ), pay as (
    select * from public.payments where paid_on between p_from and p_to and not voided
  ), col as (
    select * from public.udhaar_collections where collected_on between p_from and p_to and not voided
  ), first_seen as (
    select client_phone, min(visit_date) as first_day
    from public.visits where not voided and client_phone is not null group by client_phone
  ), days as (
    select d::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
  )
  select jsonb_build_object(
    'salon', (select jsonb_build_object(
        'billed', coalesce(sum(total), 0), 'visits', count(*), 'discount', coalesce(sum(discount), 0),
        'cash', coalesce(sum(paid_cash), 0), 'upi', coalesce(sum(paid_upi), 0),
        'card', coalesce(sum(paid_card), 0), 'udhaar', coalesce(sum(paid_udhaar), 0),
        'advance', coalesce(sum(paid_advance), 0),
        'clients', count(distinct client_phone), 'no_phone', count(*) filter (where client_phone is null))
      from v),
    'services', (select count(*) from l),
    'clients_new', (select count(distinct v.client_phone) from v join first_seen f using (client_phone) where f.first_day >= p_from),
    'clients_returning', (select count(distinct v.client_phone) from v join first_seen f using (client_phone) where f.first_day < p_from),
    'by_day', (select jsonb_agg(jsonb_build_object('day', d.day, 'salon', coalesce(s.amount, 0),
                 'fees', coalesce(f.amount, 0), 'visits', coalesce(s.n, 0)) order by d.day)
               from days d
               left join (select visit_date, sum(total) as amount, count(*) as n from v group by visit_date) s on s.visit_date = d.day
               left join (select paid_on, sum(amount) as amount from pay group by paid_on) f on f.paid_on = d.day),
    'by_hour', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'visits', n, 'amount', amount) order by h), '[]'::jsonb)
                from (select extract(hour from created_at at time zone 'Asia/Kolkata')::int as h, count(*) as n, sum(total) as amount
                      from v group by 1) x),
    'top_services', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'count', n, 'amount', amount) order by amount desc, name), '[]'::jsonb)
                     from (select service_name as name, count(*) as n, sum(price - discount) as amount
                           from l group by service_name order by sum(price - discount) desc, service_name limit 8) x),
    'by_staff', (select coalesce(jsonb_agg(jsonb_build_object('staff_id', staff_id, 'count', n, 'amount', amount) order by amount desc), '[]'::jsonb)
                 from (select staff_id, count(*) as n, sum(price - discount) as amount from l where cardinality(shared_with) = 0 group by staff_id) x),
    'shared', (select jsonb_build_object('count', count(*), 'amount', coalesce(sum(price - discount), 0))
               from l where cardinality(shared_with) > 0),
    'fees', (select jsonb_build_object('collected', coalesce(sum(amount), 0), 'payments', count(*)) from pay),
    'admissions', (select count(*) from public.enrollments
                   where (created_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
    'attendance', (select jsonb_build_object(
        'present', count(*) filter (where status = 'present'),
        'absent', count(*) filter (where status = 'absent'),
        'leave', count(*) filter (where status = 'leave'))
      from public.attendance where day between p_from and p_to),
    'udhaar', jsonb_build_object(
        'given', (select coalesce(sum(paid_udhaar), 0) from v),
        'collected', (select coalesce(sum(amount), 0) from col)),
    'advances', (select coalesce(sum(amount), 0) from public.appointment_advances
                 where paid_on between p_from and p_to and not voided),
    'bookings', (select jsonb_build_object(
        'total', count(*),
        'done', count(*) filter (where status = 'done'),
        'no_show', count(*) filter (where status = 'no_show'),
        'cancelled', count(*) filter (where status = 'cancelled'))
      from public.appointments where day between p_from and p_to)
  ) into r;
  return r;
end $$;

-- As before; names everyone who did a service, and keeps shared work apart.
create or replace function public.sheet_feed(p_tab text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_header jsonb;
  v_rows jsonb;
  v_month date := date_trunc('month', public.today_ist())::date;
begin
  if p_tab = 'students' then
    v_header := jsonb_build_array('Student', 'Phone', 'WhatsApp', 'Course', 'Batch', 'Days', 'Started', 'Ends',
      'Status', 'Agreed fee', 'Paid', 'Balance', 'Overdue', 'Next due date', 'Next due amount', 'Last paid',
      'Joined', 'Source');
    select coalesce(jsonb_agg(r order by sort_name, started), '[]') into v_rows from (
      select s.full_name as sort_name, e.start_date as started, jsonb_build_array(
        s.full_name, sheet_phone(s.phone), sheet_phone(s.whatsapp), c.name_en,
        case when t.id is null then null
          else to_char(t.start_time, 'FMHH12:MI AM') || ' to ' || to_char(t.end_time, 'FMHH12:MI AM') end,
        (select string_agg((array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[d + 1], ', '
                           order by case when d = 0 then 7 else d end)
           from unnest(e.days_of_week) d),
        e.start_date, coalesce(e.completed_on, e.expected_end_date), coalesce(e.status, s.status),
        f.agreed_fee, f.paid, f.balance, f.overdue_amount, f.next_due_date, f.next_due_amount, f.last_paid_on,
        s.joined_on, s.source) as r
      from students s
      left join enrollments e on e.student_id = s.id
      left join courses c on c.id = e.course_id
      left join time_slots t on t.id = e.slot_id
      left join enrollment_fee_status f on f.enrollment_id = e.id
    ) x;

  elsif p_tab = 'daily' then
    -- Every salon entry, fee payment, udhaar collection and booking advance, newest first.
    v_header := jsonb_build_array('Date', 'Time', 'Type', 'Name', 'Phone', 'Details', 'Amount', 'Discount',
      'Cash', 'UPI', 'Card', 'Bank', 'Udhaar given', 'Advance used', 'Receipt no', 'Entered by', 'Status');
    select coalesce(jsonb_agg(r order by day desc, at desc), '[]') into v_rows from (
      select v.visit_date as day, v.created_at as at, jsonb_build_array(
        v.visit_date, to_char(v.created_at at time zone 'Asia/Kolkata', 'HH24:MI'), 'Salon',
        v.client_name, sheet_phone(v.client_phone),
        (select string_agg(l.service_name || ' (' || coalesce(p.display_name, '?')
             || coalesce((select string_agg(' + ' || o.display_name, '' order by o.display_name)
                          from profiles o where o.id = any(l.shared_with)), '') || ')', ', ' order by l.sort)
           from visit_lines l left join profiles p on p.id = l.staff_id where l.visit_id = v.id),
        v.total, v.discount, v.paid_cash, v.paid_upi, v.paid_card, 0, v.paid_udhaar, v.paid_advance, null,
        cb.display_name, case when v.voided then 'Cancelled: ' || v.void_reason else 'OK' end) as r
      from visits v left join profiles cb on cb.id = v.created_by
      union all
      select pm.paid_on, pm.created_at, jsonb_build_array(
        pm.paid_on, to_char(pm.created_at at time zone 'Asia/Kolkata', 'HH24:MI'), 'Fee',
        s.full_name, sheet_phone(s.phone), c.name_en, pm.amount, 0,
        case when pm.mode = 'cash' then pm.amount else 0 end, case when pm.mode = 'upi' then pm.amount else 0 end,
        case when pm.mode = 'card' then pm.amount else 0 end, case when pm.mode = 'bank' then pm.amount else 0 end,
        0, 0, pm.receipt_no, rb.display_name,
        case when pm.voided then 'Cancelled: ' || pm.void_reason else 'OK' end)
      from payments pm
      join enrollments e on e.id = pm.enrollment_id
      join students s on s.id = e.student_id
      join courses c on c.id = e.course_id
      left join profiles rb on rb.id = pm.received_by
      union all
      select u.collected_on, u.created_at, jsonb_build_array(
        u.collected_on, to_char(u.created_at at time zone 'Asia/Kolkata', 'HH24:MI'), 'Udhaar collected',
        v.client_name, sheet_phone(v.client_phone), 'For the visit on ' || to_char(v.visit_date, 'DD Mon YYYY'),
        u.amount, 0,
        case when u.mode = 'cash' then u.amount else 0 end, case when u.mode = 'upi' then u.amount else 0 end,
        case when u.mode = 'card' then u.amount else 0 end, 0, 0, 0, null, cb.display_name,
        case when u.voided then 'Cancelled: ' || u.void_reason else 'OK' end)
      from udhaar_collections u
      join visits v on v.id = u.visit_id
      left join profiles cb on cb.id = u.collected_by
      union all
      select a.paid_on, a.created_at, jsonb_build_array(
        a.paid_on, to_char(a.created_at at time zone 'Asia/Kolkata', 'HH24:MI'), 'Booking advance',
        ap.client_name, sheet_phone(ap.client_phone),
        'Booking on ' || to_char(ap.day, 'DD Mon YYYY') || coalesce(': ' || ap.services_text, ''),
        a.amount, 0,
        case when a.mode = 'cash' then a.amount else 0 end, case when a.mode = 'upi' then a.amount else 0 end,
        case when a.mode = 'card' then a.amount else 0 end, case when a.mode = 'bank' then a.amount else 0 end,
        0, 0, null, rb.display_name,
        case when a.voided then 'Cancelled: ' || a.void_reason else 'OK' end)
      from appointment_advances a
      join appointments ap on ap.id = a.appointment_id
      left join profiles rb on rb.id = a.received_by
    ) x(day, at, r);

  elsif p_tab = 'monthly' then
    -- One row per month, newest first; cancelled entries left out.
    v_header := jsonb_build_array('Month', 'Salon billed', 'Salon entries', 'Discounts', 'Cash', 'UPI', 'Card',
      'Udhaar given', 'Udhaar collected', 'Booking advances', 'Fees collected', 'Admissions', 'New clients');
    select coalesce(jsonb_agg(jsonb_build_array(
      to_char(m, 'Mon YYYY'),
      (select coalesce(sum(total), 0) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select count(*) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select coalesce(sum(discount), 0) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select coalesce(sum(paid_cash), 0) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select coalesce(sum(paid_upi), 0) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select coalesce(sum(paid_card), 0) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select coalesce(sum(paid_udhaar), 0) from visits where not voided and visit_date >= m and visit_date < m_next),
      (select coalesce(sum(amount), 0) from udhaar_collections where not voided and collected_on >= m and collected_on < m_next),
      (select coalesce(sum(amount), 0) from appointment_advances where not voided and paid_on >= m and paid_on < m_next),
      (select coalesce(sum(amount), 0) from payments where not voided and paid_on >= m and paid_on < m_next),
      (select count(*) from enrollments where start_date >= m and start_date < m_next),
      (select count(*) from (select client_phone from visits where not voided and client_phone is not null
         group by client_phone having min(visit_date) >= m and min(visit_date) < m_next) n)
    ) order by m desc), '[]') into v_rows
    from (
      select gs::date as m, (gs + interval '1 month')::date as m_next
      from generate_series(
        date_trunc('month', least(v_month, coalesce((select min(d) from (
          select min(visit_date) d from visits union all select min(paid_on) from payments
          union all select min(start_date) from enrollments) f), v_month))::timestamp),
        v_month::timestamp, interval '1 month') gs
    ) months;

  elsif p_tab = 'clients' then
    v_header := jsonb_build_array('Phone', 'Name', 'Visits', 'Total spent', 'Average bill', 'First visit',
      'Last visit', 'Udhaar owed', 'Next booking', 'Birthday', 'Notes', 'Review asked on');
    select coalesce(jsonb_agg(jsonb_build_array(
      sheet_phone(c.phone), c.name, coalesce(v.n, 0), coalesce(v.spent, 0),
      case when coalesce(v.n, 0) > 0 then round(v.spent::numeric / v.n) else 0 end,
      v.first_visit, v.last_visit, coalesce(u.owed, 0),
      (select min(day) from appointments where client_phone = c.phone and status = 'booked' and day >= public.today_ist()),
      case when c.birth_day is null then null
        else c.birth_day || ' ' || (array['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'])[c.birth_month] end,
      c.notes, c.review_asked_on
    ) order by v.last_visit desc nulls last, c.name), '[]') into v_rows
    from clients c
    left join (select client_phone, count(*) n, sum(total) spent, min(visit_date) first_visit, max(visit_date) last_visit
               from visits where not voided group by client_phone) v on v.client_phone = c.phone
    left join (select client_phone, sum(outstanding) owed from udhaar_status group by client_phone) u on u.client_phone = c.phone;

  elsif p_tab = 'employees' then
    -- No PINs or passwords here: those are never stored in readable form.
    v_header := jsonb_build_array('Name', 'Username', 'Roles', 'Login', 'Phone', 'Added on',
      'Services this month', 'Work this month', 'Services last month', 'Work last month', 'Shared services this month');
    select coalesce(jsonb_agg(jsonb_build_array(
      p.display_name, p.username,
      concat_ws(', ', case when p.is_owner then 'Owner' end, case when p.is_trainer then 'Trainer' end,
                case when p.is_staff then 'Salon staff' end),
      case when p.active then 'On' else 'Off' end, sheet_phone(p.phone),
      (p.created_at at time zone 'Asia/Kolkata')::date,
      coalesce(w.n_this, 0), coalesce(w.net_this, 0), coalesce(w.n_last, 0), coalesce(w.net_last, 0),
      (select count(*) from visit_lines l join visits v on v.id = l.visit_id
        where not v.voided and v.visit_date >= v_month and cardinality(l.shared_with) > 0
          and (l.staff_id = p.id or p.id = any(l.shared_with)))
    ) order by p.active desc, p.display_name), '[]') into v_rows
    from profiles p
    left join (
      select l.staff_id,
        count(*) filter (where v.visit_date >= v_month) n_this,
        sum(l.price - l.discount) filter (where v.visit_date >= v_month) net_this,
        count(*) filter (where v.visit_date < v_month) n_last,
        sum(l.price - l.discount) filter (where v.visit_date < v_month) net_last
      from visit_lines l join visits v on v.id = l.visit_id
      where not v.voided and v.visit_date >= (v_month - interval '1 month') and cardinality(l.shared_with) = 0
      group by l.staff_id
    ) w on w.staff_id = p.id;

  else
    raise exception 'Unknown tab: %', p_tab;
  end if;

  return jsonb_build_array(v_header) || v_rows;
end $$;

-- ============================================================
-- Threading: one item becomes four, each at the price range it had together.
-- The old item is hidden, not deleted, so past entries keep their name.
-- ============================================================
update public.services s set sort = s.sort + 3
  from public.services old
  where old.name_en = 'Threading (eyebrows, forehead, upper lip, chin)'
    and s.category_id = old.category_id and s.sort > old.sort;

insert into public.services (category_id, name_en, name_hi, price, price_min, price_max, is_variable, rebook_days, active, sort)
select old.category_id, x.en, x.hi, old.price, old.price_min, old.price_max, old.is_variable, old.rebook_days, old.active, old.sort + x.n
from public.services old
cross join (values
  ('Threading · Eyebrows', 'थ्रेडिंग · आइब्रो', 0),
  ('Threading · Forehead', 'थ्रेडिंग · माथा', 1),
  ('Threading · Upper lip', 'थ्रेडिंग · अपर लिप', 2),
  ('Threading · Chin', 'थ्रेडिंग · ठुड्डी', 3)
) x(en, hi, n)
where old.name_en = 'Threading (eyebrows, forehead, upper lip, chin)';

update public.services set active = false where name_en = 'Threading (eyebrows, forehead, upper lip, chin)';
