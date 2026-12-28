-- Two more tabs for the business sheet: each service done, and each day's turnover.
create function public.sheet_work(p_tab text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_rows jsonb;
  v_header jsonb;
  v_people uuid[];
begin
  if p_tab = 'work' then
    -- One row per service, newest first; cancelled bills left out.
    v_header := jsonb_build_array('Date', 'Time', 'Employee', 'Done with', 'Service', 'Client', 'Phone', 'Price', 'Discount', 'Amount', 'Bill paid by', 'Entered by');
    select coalesce(jsonb_agg(jsonb_build_array(
        v.visit_date, to_char(v.created_at at time zone 'Asia/Kolkata', 'HH24:MI'), p.display_name,
        (select string_agg(o.display_name, ', ' order by o.display_name) from profiles o where o.id = any(l.shared_with)),
        l.service_name, v.client_name, sheet_phone(v.client_phone), l.price, l.discount, l.price - l.discount,
        concat_ws(' + ', case when v.paid_cash > 0 then 'Cash' end, case when v.paid_upi > 0 then 'UPI' end, case when v.paid_card > 0 then 'Card' end,
          case when v.paid_udhaar > 0 then 'Udhaar' end, case when v.paid_advance > 0 then 'Advance' end),
        cb.display_name) order by v.visit_date desc, v.created_at desc, l.sort), '[]') into v_rows
    from visit_lines l
    join visits v on v.id = l.visit_id
    left join profiles p on p.id = l.staff_id
    left join profiles cb on cb.id = v.created_by
    where not v.voided;

  elsif p_tab = 'turnover' then
    -- One row per day with any money in it. Each person who has done salon work gets
    -- a column at the end, in the order they joined, so older columns never move.
    -- As in the app, a service done together counts for neither and has its own column.
    select coalesce(array_agg(p.id order by p.created_at, p.id), '{}') into v_people from profiles p
      where exists (select 1 from visit_lines l join visits v on v.id = l.visit_id
                    where not v.voided and cardinality(l.shared_with) = 0 and l.staff_id = p.id);
    v_header := jsonb_build_array('Date', 'Day', 'Bills', 'Salon sales', 'Discounts', 'Udhaar given', 'Advance used', 'Udhaar collected', 'Booking advances', 'Academy fees',
        'Cash', 'UPI', 'Card', 'Bank', 'Total received', 'Work done together')
      || coalesce((select jsonb_agg('Work: ' || p.display_name order by x.n) from unnest(v_people) with ordinality x(id, n) join profiles p on p.id = x.id), '[]');
    with money as (
      select visit_date as day, 'sale' as kind, paid_cash as cash, paid_upi as upi, paid_card as card, 0 as bank, 0 as amount from visits where not voided
      union all select collected_on, 'udhaar', case when mode = 'cash' then amount else 0 end, case when mode = 'upi' then amount else 0 end, case when mode = 'card' then amount else 0 end, 0, amount
        from udhaar_collections where not voided
      union all select paid_on, 'advance', case when mode = 'cash' then amount else 0 end, case when mode = 'upi' then amount else 0 end, case when mode = 'card' then amount else 0 end, case when mode = 'bank' then amount else 0 end, amount
        from appointment_advances where not voided
      union all select paid_on, 'fee', case when mode = 'cash' then amount else 0 end, case when mode = 'upi' then amount else 0 end, case when mode = 'card' then amount else 0 end, case when mode = 'bank' then amount else 0 end, amount
        from payments where not voided
    ), days as (
      select day, sum(cash) cash, sum(upi) upi, sum(card) card, sum(bank) bank, sum(amount) filter (where kind = 'udhaar') udhaar,
        sum(amount) filter (where kind = 'advance') advance, sum(amount) filter (where kind = 'fee') fee
      from money group by day
    ), bills as (
      select visit_date as day, count(*) n, sum(total) total, sum(discount) discount, sum(paid_udhaar) udhaar, sum(paid_advance) advance from visits where not voided group by visit_date
    ), work as (
      select v.visit_date as day, l.staff_id, cardinality(l.shared_with) > 0 as shared, sum(l.price - l.discount) amount
      from visit_lines l join visits v on v.id = l.visit_id where not v.voided group by 1, 2, 3
    )
    select coalesce(jsonb_agg(jsonb_build_array(d.day, to_char(d.day, 'Dy'), coalesce(b.n, 0), coalesce(b.total, 0), coalesce(b.discount, 0), coalesce(b.udhaar, 0), coalesce(b.advance, 0),
        coalesce(d.udhaar, 0), coalesce(d.advance, 0), coalesce(d.fee, 0), d.cash, d.upi, d.card, d.bank, d.cash + d.upi + d.card + d.bank,
        coalesce((select sum(w.amount) from work w where w.day = d.day and w.shared), 0))
      || coalesce((select jsonb_agg(coalesce((select sum(w.amount) from work w where w.day = d.day and w.staff_id = x.id and not w.shared), 0) order by x.n)
                   from unnest(v_people) with ordinality x(id, n)), '[]') order by d.day desc), '[]') into v_rows
    from days d left join bills b on b.day = d.day;
  else
    raise exception 'Unknown tab: %', p_tab;
  end if;
  return jsonb_build_array(v_header) || v_rows;
end $$;
revoke execute on function public.sheet_work(text) from public, anon, authenticated;
grant execute on function public.sheet_work(text) to service_role;
