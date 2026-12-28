-- Membership cards: the kinds of card, and which client holds which. Like offers,
-- the money is taken with a normal bill, so nothing here changes the day's total.
-- Below that: what the business Google Sheet reads.

create table public.card_types (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  price integer not null check (price >= 0),
  -- Null = never ends.
  valid_days integer check (valid_days between 1 and 3650),
  discount_percent smallint check (discount_percent between 1 and 100),
  -- What else it gives, in her own words.
  benefits text check (length(benefits) <= 1000),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create sequence public.member_card_no;

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  card_type_id uuid not null references public.card_types (id),
  -- The number on her card. A renewed card keeps it.
  card_no text not null check (length(trim(card_no)) between 1 and 30),
  client_phone text not null check (client_phone ~ '^[6-9][0-9]{9}$'),
  client_name text not null check (length(trim(client_name)) > 0),
  -- Copied when she took it: changing the kind of card later doesn't change hers.
  price integer not null check (price >= 0),
  discount_percent smallint,
  benefits text,
  starts_on date not null,
  ends_on date,
  cancelled boolean not null default false,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now()
);
create index on public.memberships (client_phone);
create index on public.memberships (card_type_id);

do $$
declare t text;
begin
  foreach t in array array['card_types', 'memberships'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
       for each row execute function public.audit_row()', t);
  end loop;
end $$;

/* Owner: a new kind of card, or changes to one. */
create function public.save_card_type(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  if nullif(trim(p ->> 'name'), '') is null then raise exception 'Please enter a name.'; end if;
  if v_id is null then
    insert into card_types (name, price, valid_days, discount_percent, benefits)
    values (trim(p ->> 'name'), (p ->> 'price')::int, (p ->> 'valid_days')::int, (p ->> 'discount_percent')::int, nullif(trim(p ->> 'benefits'), ''))
    returning id into v_id;
  else
    update card_types set name = trim(p ->> 'name'), price = (p ->> 'price')::int, valid_days = (p ->> 'valid_days')::int,
      discount_percent = (p ->> 'discount_percent')::int, benefits = nullif(trim(p ->> 'benefits'), ''),
      active = coalesce((p ->> 'active')::boolean, active)
    where id = v_id;
    if not found then raise exception 'This card no longer exists.'; end if;
  end if;
  return v_id;
end $$;

/* Gives a client a card, or renews hers. A renewal starts when the old one ends, so no days are lost. */
create function public.give_membership(p_type uuid, p_phone text, p_name text, p_price integer default null,
                                       p_card_no text default null, p_renew boolean default false) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  c card_types;
  v_last memberships;
  v_no text := nullif(trim(p_card_no), '');
  v_start date := public.today_ist();
  v_id uuid;
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  -- One at a time, so two taps can't give two cards or the same number twice.
  perform pg_advisory_xact_lock(hashtext('give_membership'));
  select * into c from card_types where id = p_type;
  if not found or not c.active then raise exception 'This card is not being given now.'; end if;
  if p_price is not null and p_price <> c.price and not public.is_owner() then
    raise exception 'Only the owner can change the price.';
  end if;
  select * into v_last from memberships where client_phone = p_phone and not cancelled
    order by starts_on desc, created_at desc limit 1;
  if found then
    if v_last.starts_on > public.today_ist() or (v_last.ends_on is null) then
      raise exception 'This client already has a card.';
    elsif v_last.ends_on >= public.today_ist() then
      if not p_renew then raise exception 'This client already has a card.'; end if;
      v_start := v_last.ends_on + 1;
    end if;
    v_no := coalesce(v_no, v_last.card_no);
  end if;
  if v_no is null then
    loop
      v_no := 'NG-' || lpad(nextval('member_card_no')::text, 4, '0');
      exit when not exists (select 1 from memberships where card_no = v_no);
    end loop;
  elsif exists (select 1 from memberships where lower(card_no) = lower(v_no) and client_phone <> p_phone) then
    raise exception 'This card number belongs to another client.';
  end if;
  insert into memberships (card_type_id, card_no, client_phone, client_name, price, discount_percent, benefits, starts_on, ends_on)
  values (c.id, v_no, p_phone, trim(p_name), coalesce(p_price, c.price), c.discount_percent, c.benefits, v_start, v_start + c.valid_days - 1)
  returning id into v_id;
  perform public.remember_client(p_phone, p_name);
  return v_id;
end $$;

create function public.cancel_membership(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  update memberships set cancelled = true where id = p_id;
end $$;

/* Each card a client has or had. state: active, upcoming, expired or cancelled. renewed = a later one follows it. */
create function public.membership_rows()
returns table (id uuid, card_type_id uuid, card_type text, card_no text, client_phone text, client_name text, price integer,
               discount_percent smallint, benefits text, starts_on date, ends_on date, state text, renewed boolean)
language sql stable security definer set search_path = public as $$
  select m.id, m.card_type_id, t.name, m.card_no, m.client_phone, coalesce(k.name, m.client_name), m.price,
    m.discount_percent, m.benefits, m.starts_on, m.ends_on,
    case when m.cancelled then 'cancelled' when m.starts_on > public.today_ist() then 'upcoming'
      when m.ends_on < public.today_ist() then 'expired' else 'active' end,
    exists (select 1 from memberships n where n.client_phone = m.client_phone and not n.cancelled and n.starts_on > m.starts_on)
  from memberships m
  join card_types t on t.id = m.card_type_id
  left join clients k on k.phone = m.client_phone
$$;

/* The whole page. Staff see only the end of a client's number. */
create function public.memberships_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'price', t.price, 'valid_days', t.valid_days,
      'discount_percent', t.discount_percent, 'benefits', t.benefits, 'active', t.active,
      'members', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'card_no', r.card_no, 'name', r.client_name,
          'phone', case when public.is_owner() then r.client_phone end, 'phone_end', right(r.client_phone, 4),
          'price', r.price, 'discount_percent', r.discount_percent, 'benefits', r.benefits,
          'starts_on', r.starts_on, 'ends_on', r.ends_on, 'state', r.state, 'renewed', r.renewed)
          order by r.ends_on nulls last, r.client_name)
        from membership_rows() r where r.card_type_id = t.id), '[]')
    ) order by t.active desc, t.created_at) from card_types t), '[]');
end $$;

/* The card a client can use today, for the bill. */
create function public.client_membership(p_phone text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('card_type', r.card_type, 'card_no', r.card_no, 'discount_percent', r.discount_percent,
    'benefits', r.benefits, 'ends_on', r.ends_on)
  from membership_rows() r
  where (public.is_owner() or public.is_staff()) and r.client_phone = p_phone and r.state = 'active'
  order by r.starts_on desc limit 1
$$;

/* A bill needs something to pick when the money is for a card or an offer. Any amount can be typed. */
with c as (
  insert into public.service_categories (name_en, name_hi, sort)
  select 'Cards and offers', 'कार्ड और ऑफ़र', coalesce(max(sort), 0) + 1 from public.service_categories returning id
)
insert into public.services (category_id, name_en, name_hi, price, is_variable, sort)
select c.id, x.en, x.hi, 0, true, x.n
from c, (values ('Membership card', 'मेंबरशिप कार्ड', 1), ('Offer payment', 'ऑफ़र के पैसे', 2)) x(en, hi, n);

-- ============================================================
-- The business Google Sheet. Rows of text and numbers, header first, like sheet_feed().
-- ============================================================
create function public.sheet_business(p_tab text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := public.today_ist();
  v_rows jsonb;
  v_header jsonb;
begin
  if p_tab in ('client_data', 'birthdays') then
    v_header := case p_tab when 'client_data' then
      jsonb_build_array('Name', 'Phone', 'Birthday', 'Membership card', 'Card number', 'Card valid till', 'Offers going on', 'Visits',
        'Total spent', 'First visit', 'Last visit', 'Last services', 'Next booking', 'Udhaar owed', 'Notes')
      else jsonb_build_array('Birthday', 'Days to go', 'Name', 'Phone', 'Membership card', 'Last visit') end;
    with x as (
      select c.*, v.n, v.spent, v.first_visit, v.last_visit, m.card_type, m.card_no, m.ends_on,
        case when c.birth_day is not null then c.birth_day || ' ' || (array['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'])[c.birth_month] end as bday,
        case when c.birth_day is not null then (
          select min(d) - v_today from (select make_date(extract(year from v_today)::int + y, c.birth_month, 1) + (c.birth_day - 1) as d from generate_series(0, 1) y) z
          where d >= v_today) end as days
      from clients c
      left join (select client_phone, count(*) n, sum(total) spent, min(visit_date) first_visit, max(visit_date) last_visit
                 from visits where not voided group by client_phone) v on v.client_phone = c.phone
      left join lateral (select r.card_type, r.card_no, r.ends_on from membership_rows() r
                         where r.client_phone = c.phone and r.state = 'active' order by r.starts_on desc limit 1) m on true
    )
    select coalesce(case p_tab when 'client_data' then jsonb_agg(jsonb_build_array(x.name, sheet_phone(x.phone), x.bday, x.card_type, x.card_no, x.ends_on,
        (select string_agg(o.name, ', ' order by o.name) from offer_board_rows() b join offers o on o.id = b.offer_id where b.client_phone = x.phone and b.state = 'going'),
        coalesce(x.n, 0), coalesce(x.spent, 0), x.first_visit, x.last_visit,
        (select string_agg(l.service_name, ', ' order by l.sort) from visit_lines l where l.visit_id =
          (select id from visits where client_phone = x.phone and not voided order by visit_date desc, created_at desc limit 1)),
        (select min(day) from appointments where client_phone = x.phone and status = 'booked' and day >= v_today),
        (select coalesce(sum(outstanding), 0) from udhaar_status where client_phone = x.phone), x.notes) order by x.name nulls last, x.phone)
      else jsonb_agg(jsonb_build_array(x.bday, x.days, x.name, sheet_phone(x.phone), x.card_type, x.last_visit) order by x.days, x.name)
        filter (where x.days is not null) end, '[]') into v_rows from x;

  elsif p_tab = 'prices' then
    v_header := jsonb_build_array('Category', 'Service', 'Service in Hindi', 'Price from', 'Price to', 'Price type', 'On the menu', 'Usually repeated after (days)');
    select coalesce(jsonb_agg(jsonb_build_array(c.name_en, s.name_en, s.name_hi,
      coalesce(s.price_min, s.price), case when not s.is_variable then coalesce(s.price_max, s.price) end,
      case when s.is_variable then 'Starts from' when s.price_min is distinct from s.price_max then 'Range' else 'Fixed' end,
      case when s.active then 'Yes' else 'No' end, s.rebook_days) order by c.sort, s.sort, s.name_en), '[]') into v_rows
    from services s join service_categories c on c.id = s.category_id
    where c.name_en <> 'Cards and offers';

  elsif p_tab = 'card_types' then
    v_header := jsonb_build_array('Card', 'Price', 'Valid for (days)', 'Discount %', 'Benefits', 'Members now', 'Being given');
    select coalesce(jsonb_agg(jsonb_build_array(t.name, t.price, t.valid_days, t.discount_percent, t.benefits,
      (select count(*) from membership_rows() r where r.card_type_id = t.id and r.state = 'active'),
      case when t.active then 'Yes' else 'No' end) order by t.active desc, t.created_at), '[]') into v_rows from card_types t;

  elsif p_tab = 'members' then
    v_header := jsonb_build_array('Card number', 'Client', 'Phone', 'Card', 'Price', 'Starts', 'Valid till', 'Days left', 'Status', 'Discount %', 'Benefits');
    select coalesce(jsonb_agg(jsonb_build_array(r.card_no, r.client_name, sheet_phone(r.client_phone), r.card_type, r.price, r.starts_on, r.ends_on,
      case when r.state = 'active' then r.ends_on - v_today end,
      case r.state when 'active' then 'Active' when 'upcoming' then 'Starts later' when 'cancelled' then 'Cancelled'
        else case when r.renewed then 'Renewed' else 'Ended' end end,
      r.discount_percent, r.benefits) order by r.card_no, r.starts_on desc), '[]') into v_rows from membership_rows() r;

  elsif p_tab = 'offer_list' then
    v_header := jsonb_build_array('Offer', 'What it includes', 'Price', 'How clients pay', 'Rules', 'Last day to join', 'Days to use it', 'Running', 'Clients on it now');
    select coalesce(jsonb_agg(jsonb_build_array(o.name,
      (select string_agg(coalesce(s.name_en, i.label) || ' x ' || i.qty, ', ' order by i.sort) from offer_items i left join services s on s.id = i.service_id where i.offer_id = o.id),
      o.price, case when coalesce(o.price, 0) = 0 then null when o.pay = 'start' then 'All at the start' when o.pay = 'visits' then 'A part at each visit' else 'See rules' end,
      o.details, o.ends_on, o.valid_days,
      case when o.active and o.starts_on <= v_today and coalesce(o.ends_on >= v_today, true) then 'Yes' else 'No' end,
      (select count(*) from offer_board_rows() b where b.offer_id = o.id and b.state = 'going')) order by o.active desc, o.created_at desc), '[]') into v_rows from offers o;

  elsif p_tab = 'offers' then
    return public.sheet_offers();
  else
    raise exception 'Unknown tab: %', p_tab;
  end if;
  return jsonb_build_array(v_header) || v_rows;
end $$;

revoke execute on function public.save_card_type(jsonb), public.give_membership(uuid, text, text, integer, text, boolean), public.cancel_membership(uuid),
  public.memberships_board(), public.client_membership(text), public.membership_rows(), public.sheet_business(text) from public, anon, authenticated;
grant execute on function public.save_card_type(jsonb), public.give_membership(uuid, text, text, integer, text, boolean), public.cancel_membership(uuid),
  public.memberships_board(), public.client_membership(text) to authenticated, service_role;
grant execute on function public.membership_rows(), public.sheet_business(text) to service_role;
