import { ChevronRight, Mic, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ErrorBox, Page, Skeleton, TopBar } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { addDays, formatDate, formatTime, formatWeekday, todayIST } from '../../lib/dates';
import { formatINR, sum } from '../../lib/money';
import { useBookings } from '../bookings/data';
import { groupByClient, summarizeDay, useUdhaarStatus, useVisits } from '../salon/data';
import { DueClients, useClientsDue } from '../salon/DueClients';
import { useFeeStatus, useStudents } from '../students/data';
import { useConversation } from '../voice/Assistant';

/** How many of each to show here; the rest are one tap away. */
const SHOW = 5;

function Part({ title, amount, more, children }: { title: string; amount?: string; more?: { to: string; text: string }; children: ReactNode }) {
  return (
    <section className="stack" style={{ gap: 8 }}>
      <div className="row-between"><h2 className="section-title">{title}</h2>{amount && <strong className="num">{amount}</strong>}</div>
      {children}
      {more && <Link to={more.to} className="btn btn-link" style={{ alignSelf: 'flex-start' }}>{more.text}</Link>}
    </section>
  );
}

function Owes({ to, name, sub, amount }: { to: string; name: string; sub: string; amount: number }) {
  return (
    <Link to={to} className="list-item">
      <span className="grow">
        <span className="title" style={{ display: 'block' }}>{name}</span>
        <span className="sub num">{sub}</span>
      </span>
      <strong className="num text-warning">{formatINR(amount)}</strong>
      <ChevronRight className="chev" />
    </Link>
  );
}

/** Owner: the day on one page. Who is coming, who to write to, and who owes money. */
export default function MorningPage() {
  const { t, lang } = useI18n();
  const today = todayIST();
  const yesterday = addDays(today, -1);
  const talk = useConversation();
  const bookings = useBookings(today, today);
  const due = useClientsDue();
  const udhaar = useUdhaarStatus();
  const fees = useFeeStatus(true);
  const students = useStudents();
  const visits = useVisits(yesterday);
  const all = [bookings, due, udhaar, fees, students, visits];

  if (all.some((q) => q.isPending)) return <><TopBar title={t('morning_title')} back="/" /><Page><Skeleton variant="cards" rows={4} /></Page></>;
  const failed = all.find((q) => q.error);
  if (failed) {
    return <><TopBar title={t('morning_title')} back="/" /><Page><ErrorBox error={failed.error} retry={() => all.forEach((q) => void q.refetch())} /></Page></>;
  }

  const coming = bookings.data!.bookings.filter((b) => b.status === 'booked');
  const owes = groupByClient(udhaar.data!).sort((a, b) => b.owed - a.owed);
  const late = fees.data!.filter((f) => f.enrollment_status !== 'left' && f.overdue_amount > 0).sort((a, b) => b.overdue_amount - a.overdue_amount);
  const y = summarizeDay(visits.data!);
  const rest = (n: number, to: string) => (n > SHOW ? { to, text: t('home_show_all', { n }) } : undefined);

  return (
    <>
      <TopBar title={t('morning_title')} back="/" />
      <Page>
        <div className="card hero stack" style={{ gap: 2 }}>
          <span className="stat-label">{formatWeekday(today, lang)}, {formatDate(today, lang, false)}</span>
          <span className="stat-sub num">{y.count ? t('morning_yesterday', { amount: formatINR(y.total), n: y.count }) : t('morning_yesterday_none')}</span>
          {talk.state === 'off' && (
            <button className="btn btn-secondary btn-block" style={{ marginTop: 12 }} onClick={() => talk.start(t('ask_eg_day'))}>
              <Mic /> {t('morning_listen')}
            </button>
          )}
        </div>

        <Part title={t('morning_bookings', { n: coming.length })} more={rest(coming.length, `/bookings?d=${today}`)}>
          {coming.length === 0 ? <p className="muted">{t('morning_no_bookings')}</p> : (
            <div className="list">
              {coming.slice(0, SHOW).map((b) => (
                <Link key={b.id} to={`/bookings?d=${today}`} className="list-item">
                  <strong className="num home-time">{formatTime(b.start_time, lang)}</strong>
                  <span className="grow">
                    <span className="title" style={{ display: 'block' }}>{b.client_name}</span>
                    {b.services_text && <span className="sub">{b.services_text}</span>}
                  </span>
                  <ChevronRight className="chev" />
                </Link>
              ))}
            </div>
          )}
        </Part>

        {due.data!.length > 0 && (
          <Part title={t('morning_due', { n: due.data!.length })} more={rest(due.data!.length, '/salon/callback')}>
            <DueClients rows={due.data!.slice(0, SHOW)} />
          </Part>
        )}

        {owes.length > 0 && (
          <Part title={t('udhaar_title')} amount={formatINR(sum(owes.map((c) => c.owed)))} more={rest(owes.length, '/salon/udhaar')}>
            <div className="list">
              {owes.slice(0, SHOW).map((c) => (
                <Owes key={c.phone} to="/salon/udhaar" name={c.name ?? c.phone} sub={t('since', { date: formatDate(c.since, lang, false) })} amount={c.owed} />
              ))}
            </div>
          </Part>
        )}

        {late.length > 0 && (
          <Part title={t('home_overdue')} amount={formatINR(sum(late.map((f) => f.overdue_amount)))} more={rest(late.length, '/fees')}>
            <div className="list">
              {late.slice(0, SHOW).map((f) => (
                <Owes key={f.enrollment_id} to={`/students/${f.student_id}`} name={students.data!.find((s) => s.id === f.student_id)?.full_name ?? ''}
                  sub={f.oldest_overdue_date ? t('since', { date: formatDate(f.oldest_overdue_date, lang, false) }) : ''} amount={f.overdue_amount} />
              ))}
            </div>
          </Part>
        )}

        {!coming.length && !due.data!.length && !owes.length && !late.length && <Empty icon={<Sun />} title={t('home_all_clear')} />}
      </Page>
    </>
  );
}
