import { Camera, CheckCircle2, ChevronLeft, ChevronRight, Info, RefreshCw, Send } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMe, useTeamNames } from '../../auth/auth';
import { Confirm, ErrorBox, Loaded, Page, TopBar, useToast } from '../../components/ui';
import { errorText, useI18n, type TFn } from '../../i18n/i18n';
import { addDays, formatClock, formatDate, formatWeekday, todayIST } from '../../lib/dates';
import { formatINR } from '../../lib/money';
import { notebookPhoto, useNotebook, useNotebookChange, useSendPage, useSentPages, type Diff, type Item, type NotebookPage as PageRow } from './notebook';

const GROUPS = ['only_book', 'only_app', 'different', 'unsure'] as const;

export default function NotebookPage() {
  return useMe().is_owner ? <CheckPage /> : <SendPhoto />;
}

/** Employees: take the photo and send it. What is in it is for the owner. */
function SendPhoto() {
  const { t } = useI18n();
  const today = todayIST();
  const sent = useSentPages(today).data?.sent ?? 0;
  const send = useSendPage(today);
  const camera = useRef<HTMLInputElement>(null);
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);
  return (
    <>
      <TopBar title={t('book_title_send')} back="/my-day" />
      <Page>
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) { send.reset(); setShot({ file, url: URL.createObjectURL(file) }); }
        }} />
        {shot ? (
          <>
            <img src={shot.url} alt={t('book_photos')} style={{ width: '100%', maxHeight: '60vh', objectFit: 'contain', borderRadius: 12 }} />
            {send.error && <ErrorBox error={send.error} />}
            <button className="btn btn-gold btn-lg btn-block" aria-busy={send.isPending} disabled={send.isPending}
              onClick={() => send.mutate(shot.file, { onSuccess: () => setShot(null) })}><Send /> {t('book_send')}</button>
            <button className="btn btn-secondary btn-block" disabled={send.isPending} onClick={() => camera.current?.click()}><Camera /> {t('book_again')}</button>
          </>
        ) : (
          <>
            {sent > 0
              ? <div className="notice notice-success"><CheckCircle2 /><span className="grow">{t('book_sent', { n: sent })}</span></div>
              : <p className="muted">{t('book_send_help')}</p>}
            <button className="btn btn-gold btn-lg btn-block" onClick={() => camera.current?.click()}><Camera /> {sent > 0 ? t('book_more') : t('book_take')}</button>
          </>
        )}
      </Page>
    </>
  );
}

/** Owner, in the evening: photograph the notebook page and see where it differs from the app. */
function CheckPage() {
  const { t, lang } = useI18n();
  const nameOf = useTeamNames();
  const [params, setParams] = useSearchParams();
  const today = todayIST();
  const day = params.get('day') ?? today;
  const q = useNotebook(day);
  const change = useNotebookChange(day);
  const camera = useRef<HTMLInputElement>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [showMatches, setShowMatches] = useState(false);
  const go = (d: string) => { change.reset(); setParams(d === today ? {} : { day: d }, { replace: true }); };

  return (
    <>
      <TopBar title={t('book_title')} back="/salon" />
      <Page>
        <div className="row-between">
          <button className="icon-btn" aria-label={t('prev_day')} disabled={change.isPending} onClick={() => go(addDays(day, -1))}><ChevronLeft /></button>
          <div className="center">
            <div style={{ fontWeight: 700 }}>{day === today ? t('today') : formatWeekday(day, lang)}</div>
            <div className="muted small">{formatDate(day, lang)}</div>
          </div>
          <button className="icon-btn" aria-label={t('next_day')} disabled={day >= today || change.isPending} style={{ visibility: day >= today ? 'hidden' : 'visible' }} onClick={() => go(addDays(day, 1))}><ChevronRight /></button>
        </div>

        <input ref={camera} type="file" accept="image/*" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) change.mutate({ file });
        }} />
        <button className="btn btn-gold btn-lg btn-block" aria-busy={change.isPending} disabled={change.isPending} onClick={() => camera.current?.click()}>
          <Camera /> {q.data?.pages.length ? t('book_more') : t('book_take')}
        </button>
        {change.isPending && <p className="muted center" role="status">{t('book_reading')}</p>}
        {change.error && <ErrorBox error={change.error} />}

        <Loaded q={q}>
          {(d) => {
            const wrongDay = d.pages.find((p) => p.page_day && p.page_day !== day);
            const matched = d.items.filter((i) => i.state === 'match');
            const rest = d.items.length - matched.length;
            return (
              <>
                {!d.pages.length && <p className="muted">{t('book_help')}</p>}
                {wrongDay && <div className="notice notice-warning"><Info /><span className="grow">{t('book_wrong_day', { date: formatDate(wrongDay.page_day!, lang) })}</span></div>}
                {d.checked && (rest === 0 && d.items.length > 0
                  ? <div className="notice notice-success"><CheckCircle2 /><span className="grow">{t('book_all_match', { n: matched.length })}</span></div>
                  : <div className="notice notice-info"><Info /><span className="grow">{d.items.length ? t('book_some', { n: matched.length, rest }) : t('book_no_rows')}</span></div>)}

                {GROUPS.map((state) => {
                  const list = d.items.filter((i) => i.state === state);
                  return list.length > 0 && (
                    <Fragment key={state}>
                      <Group title={t(`book_${state}`)} sub={t(`book_${state}_sub`)}>
                        {list.map((i, n) => <Row key={i.bill ?? n} item={i} nameOf={nameOf} t={t} />)}
                      </Group>
                      {state === 'only_book' && (
                        <Link to={day === today ? '/salon/new' : `/salon/new?date=${day}`} className="btn btn-secondary btn-block">{t('salon_new_bill')}</Link>
                      )}
                    </Fragment>
                  );
                })}
                {matched.length > 0 && (showMatches
                  ? <Group title={t('book_match')}>{matched.map((i) => <Row key={i.bill} item={i} nameOf={nameOf} t={t} />)}</Group>
                  : <button className="btn btn-link" onClick={() => setShowMatches(true)}>{t('book_show_matches', { n: matched.length })}</button>)}

                {d.pages.length > 0 && (
                  <Group title={t('book_photos')}>
                    {d.pages.map((p) => (
                      <Photo key={p.id} p={p} by={nameOf(p.taken_by)} busy={change.isPending}
                        onRead={() => change.mutate({ read: p.id })} onRemove={() => setRemoving(p.id)} />
                    ))}
                  </Group>
                )}
              </>
            );
          }}
        </Loaded>
        <Confirm open={!!removing} title={t('book_remove_q')} body={t('book_remove_body')} confirmLabel={t('book_remove')} busy={change.isPending}
          onClose={() => setRemoving(null)} onConfirm={() => change.mutate({ remove: removing! }, { onSettled: () => setRemoving(null) })} />
      </Page>
    </>
  );
}

function Group({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="section-title">{title}</h2>
      {sub && <p className="muted small">{sub}</p>}
      <div className="list">{children}</div>
    </section>
  );
}

function Row({ item: i, nameOf, t }: { item: Item; nameOf: (id: string) => string; t: TFn }) {
  return (
    <div className="list-item">
      <div className="grow">
        <div className="title">{i.client || t('book_no_name')}</div>
        <div className="sub">{[i.services.join(', '), i.staff.map(nameOf).join(' + ')].filter(Boolean).join(' · ')}</div>
        {i.diffs.map((d) => <div key={d.what} className="sub" style={{ color: 'var(--danger)' }}>{diffLine(d, nameOf, t)}</div>)}
      </div>
      <span className="end title num">{i.amount == null ? '?' : formatINR(i.amount)}</span>
    </div>
  );
}

function diffLine(d: Diff, nameOf: (id: string) => string, t: TFn): string {
  switch (d.what) {
    case 'amount': return t('book_d_two', { book: formatINR(d.book), app: formatINR(d.app) });
    case 'client': return t('book_d_two', d);
    case 'staff': return t('book_d_two', { book: d.book.map(nameOf).join(', '), app: d.app.map(nameOf).join(', ') });
    case 'service_missing_in_app': return t('book_d_not_app', { what: d.names.join(', ') });
    case 'service_missing_in_book': return t('book_d_not_book', { what: d.names.join(', ') });
    case 'paid': return t('book_d_paid', { mode: t(d.book) });
  }
}

function Photo({ p, by, busy, onRead, onRemove }: { p: PageRow; by: string; busy: boolean; onRead: () => void; onRemove: () => void }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [url, setUrl] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    try { setUrl(await notebookPhoto(p.id)); } catch (e) { toast({ kind: 'error', text: errorText(e, t) }); } finally { setOpening(false); }
  };
  return (
    <div className="list-item" style={{ flexWrap: 'wrap' }}>
      <div className="grow">
        <div className="title">{by} · {formatClock(p.taken_at, lang)}</div>
        <div className="sub">{p.repeat ? t('book_repeat') : p.status === 'read' ? t('book_rows', { n: p.rows }) : p.can_retry ? t('book_waiting') : t('book_failed')}</div>
      </div>
      {!url && <button className="btn btn-secondary btn-sm" disabled={opening} onClick={open}>{t('book_see')}</button>}
      {p.can_retry && <button className="btn btn-secondary btn-sm btn-block" disabled={busy} onClick={onRead}><RefreshCw /> {t('book_retry')}</button>}
      {url && <img src={url} alt={t('book_photos')} style={{ width: '100%', borderRadius: 12 }} />}
      {url && <button className="btn btn-link" disabled={busy} onClick={onRemove}>{t('book_remove')}</button>}
    </div>
  );
}
