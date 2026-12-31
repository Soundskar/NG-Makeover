import { NotebookPen, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useMe, useTeamNames } from '../../auth/auth';
import { Empty, Loaded, Page, TopBar } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { formatClock, formatDate, formatWeekday, todayIST } from '../../lib/dates';
import { formatINR, sum } from '../../lib/money';
import type { WorkLine } from '../../lib/types';
import { useMyWork, useVisits } from './data';
import { VisitCard } from './VisitCard';

/** Staff: the bills I made today, to check or correct, and my services on bills others made. No amounts. */
export default function MyDayPage() {
  const me = useMe();
  const { t } = useI18n();
  const today = todayIST();
  const work = useMyWork(today, today);
  const visits = useVisits(today);

  return (
    <>
      <TopBar title={t('my_day_title')} />
      <Page>
        <Loaded q={visits} skeleton="cards">
          {(all) => {
            const mine = all.filter((v) => v.created_by === me.id && !v.voided);
            const others = (work.data ?? []).filter((l) => !l.by_me);
            return (
              <>
                {mine.length === 0 && others.length === 0 && <Empty title={t('my_day_empty')} sub={t('my_day_empty_sub')} />}
                {mine.length > 0 && (
                  <section className="stack" style={{ gap: 8 }}>
                    <h2 className="section-title">{t('my_work_logged')}</h2>
                    <p className="muted small">{t('entry_change_window')}</p>
                    <div className="stack stagger">{mine.map((v) => <VisitCard key={v.id} v={v} money={false} />)}</div>
                  </section>
                )}
                {others.length > 0 && (
                  <section className="stack" style={{ gap: 8 }}>
                    <h2 className="section-title">{t('my_work_others')}</h2>
                    <WorkList lines={others} byDay={false} money={false} />
                  </section>
                )}
              </>
            );
          }}
        </Loaded>

        <Link to="/salon/new" className="btn btn-gold btn-block"><Plus /> {t('nav_new_entry')}</Link>
        <Link to="/salon/notebook" className="btn btn-secondary btn-block"><NotebookPen /> {t('book_title_send')}</Link>
      </Page>
    </>
  );
}

/** Services done with someone else: who, and for how much. Not part of commission. */
export function SharedWork({ lines, byDay }: { lines: WorkLine[]; byDay: boolean }) {
  const { t } = useI18n();
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="section-title">{t('work_shared')}</h2>
      <p className="muted small">{t('work_shared_note')}</p>
      <WorkList lines={lines} byDay={byDay} />
    </section>
  );
}

/** Services done, newest first; for a month, grouped under each day with its total. */
export function WorkList({ lines, byDay, money = true }: { lines: WorkLine[]; byDay: boolean; money?: boolean }) {
  const { t, lang } = useI18n();
  const nameOf = useTeamNames();
  const days = byDay ? [...new Set(lines.map((l) => l.day))] : [null];
  return (
    <div className="stack">
      {days.map((d) => {
        const rows = d ? lines.filter((l) => l.day === d) : lines;
        return (
          <div key={d ?? 'all'} className="stack" style={{ gap: 6 }}>
            {d && (
              <div className="row-between small" style={{ padding: '0 4px' }}>
                <strong>{formatWeekday(d, lang, 'short')}, {formatDate(d, lang, false)}</strong>
                <span className="muted num">{formatINR(sum(rows.map((l) => l.price - l.discount)))}</span>
              </div>
            )}
            <div className="list">
              {rows.map((l, i) => (
                <div key={i} className="list-item" style={{ minHeight: 56 }}>
                  <span className="grow">
                    <span className="title" style={{ display: 'block', fontWeight: 550 }}>{l.service_name}</span>
                    {l.staff_ids.length > 1 && <span className="small" style={{ display: 'block' }}>{l.staff_ids.map(nameOf).join(' + ')}</span>}
                    <span className="sub num">
                      {formatClock(l.logged_at, lang)}
                      {l.discount > 0 ? ` · ${t('entry_discount_badge', { amount: formatINR(l.discount) })}` : ''}
                      {l.price < l.list_price ? ` · ${t('log_menu_price', { price: formatINR(l.list_price) })}` : ''}
                    </span>
                  </span>
                  {money && <span className="end num title">{formatINR(l.price - l.discount)}</span>}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
