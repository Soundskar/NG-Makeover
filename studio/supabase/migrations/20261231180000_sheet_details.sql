-- The Google Sheet: a few details the app already keeps, but the sheet did not show.
-- Clients: average bill, days since the last visit, old or new, and how she heard of the salon.
-- Daily turnover: the cash counted when the day was closed, and any difference.
do $do$
declare
  v_def text;
  r record;
begin
  v_def := pg_get_functiondef('public.sheet_business(text)'::regprocedure);
  for r in select * from (values
    ($a$'Next booking', 'Udhaar owed', 'Notes')$a$, $b$'Next booking', 'Udhaar owed', 'Notes', 'Average bill', 'Days since last visit', 'Old or new', 'Heard from')$b$),
    ($a$where client_phone = x.phone), x.notes) order by$a$, $b$where client_phone = x.phone), x.notes,
        case when x.n > 0 then round(x.spent::numeric / x.n) end, v_today - x.last_visit,
        case when x.came_before then 'Came before' when not x.came_before then 'First time' end,
        case x.heard_from when 'instagram' then 'Instagram' when 'google' then 'Google' when 'referral' then 'Friend / referral' when 'walkin' then 'Walked in'
          when 'website' then 'Website' when 'other' then 'Other' end) order by$b$)
  ) x(old, new) loop
    if position(r.old in v_def) = 0 then raise exception 'sheet_business has changed: %', r.old; end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  execute v_def;

  v_def := pg_get_functiondef('public.sheet_work(text)'::regprocedure);
  for r in select * from (values
    ($a$'Total received', 'Work done together')$a$, $b$'Total received', 'Cash counted', 'Cash difference', 'UPI checked', 'Work done together')$b$),
    ($a$d.cash + d.upi + d.card + d.bank,$a$, $b$d.cash + d.upi + d.card + d.bank,
        k.counted_cash, k.counted_cash - k.expected_cash, case when k.upi_checked then 'Yes' when k.day is not null then 'No' end,$b$),
    ($a$from days d left join bills b on b.day = d.day$a$, $b$from days d left join bills b on b.day = d.day left join day_closings k on k.day = d.day$b$)
  ) x(old, new) loop
    if position(r.old in v_def) = 0 then raise exception 'sheet_work has changed: %', r.old; end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  execute v_def;
end $do$;
