import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Cake, Check, CreditCard, MessageCircle, Pencil, Phone, Star, StickyNote } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTeamNames } from '../../auth/auth';
import { ErrorBox, Field, Loaded, Page, PhoneInput, Sheet, TopBar, useToast } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { daysUntilBirthday, formatDate, formatTime, todayIST } from '../../lib/dates';
import { formatINR, sum } from '../../lib/money';
import { must, supabase } from '../../lib/supabase';
import type { Client } from '../../lib/types';
import { formatPhone, normalizePhone, telLink, waLink } from '../../lib/whatsapp';
import { doneBy, useUdhaarStatus } from '../salon/data';
import { useClientMembership } from '../memberships/data';
import { SourceChips } from '../students/SourceChips';
import { useSettings } from '../students/data';
import { birthdayMessage, useClientProfile } from './data';
import { ReviewSheet } from './ReviewSheet';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Owner: one client's story: visits, spend, favourite services, notes, birthday, bookings. */
export default function ClientPage() {
  const { phone = '' } = useParams();
  const { t, lang } = useI18n();
  const q = useClientProfile(phone);
  const udhaar = useUdhaarStatus();
  const member = useClientMembership(phone).data;
  const settings = useSettings();
  const nameOf = useTeamNames();
  const today = todayIST();
  const studio = settings.data?.settings.studio_name ?? 'Namita Garg Makeover';
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);

  return (
    <>
      <TopBar title={q.data?.client?.name ?? formatPhone(phone)} back="/clients" />
      <Page>
        <Loaded q={q} skeleton="cards">
          {({ client, visits, bookings }) => {
            const name = client?.name ?? visits.find((v) => v.client_name)?.client_name ?? null;
            const live = visits.filter((v) => !v.voided);
            const spent = sum(live.map((v) => v.total));
            const owed = sum((udhaar.data ?? []).filter((u) => u.client_phone === phone).map((u) => u.outstanding));
            const upcoming = bookings.filter((b) => b.status === 'booked' && b.day >= today).sort((a, b) => a.day.localeCompare(b.day));
            // Favourite services: the ones she comes back for most.
            const counts = new Map<string, number>();
            for (const v of live) for (const l of v.visit_lines) counts.set(l.service_name, (counts.get(l.service_name) ?? 0) + 1);
            const favourites = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
            const bdayIn = client?.birth_day && client.birth_month ? daysUntilBirthday(client.birth_day, client.birth_month, today) : null;
            const call = telLink(phone);
            const wa = waLink(phone, '');
            const wish = waLink(phone, birthdayMessage({ t, studio, name }));

            return (
              <>
                {/* Who she is to the studio, in one card: visits and spend, what she comes for, how to reach her. */}
                <div className="card stack" style={{ gap: 6 }}>
                  <strong className="num">
                    {[
                      t('callback_visits', { n: live.length }),
                      spent > 0 ? `${t('client_spent')} ${formatINR(spent)}` : null,
                      live.length > 1 ? t('client_avg', { amount: formatINR(Math.round(spent / live.length)) }) : null,
                    ].filter(Boolean).join(' · ')}
                  </strong>
                  {favourites.length > 0 && (
                    <span className="small">{t('client_favourites')}: {favourites.map(([s]) => s).join(', ')}</span>
                  )}
                  {live.length > 0 && (
                    <span className="muted small">{t('client_since', { date: formatDate(live[live.length - 1]!.visit_date, lang, false) })}</span>
                  )}
                  {client?.heard_from && <span className="muted small">{t('bill_heard')} {t(`source_${client.heard_from}`)}</span>}
                  <div className="row" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 4 }}>
                    <span className="grow muted num">{formatPhone(phone)}</span>
                    {call && <a className="icon-btn icon-btn-fill" href={call} aria-label={t('call')}><Phone /></a>}
                    {wa && <a className="icon-btn icon-btn-wa" href={wa} target="_blank" rel="noopener" aria-label="WhatsApp"><MessageCircle /></a>}
                  </div>
                </div>

                {member && (
                  <Link to="/memberships" className="notice notice-info"><CreditCard />
                    <span className="grow">{[member.card_type, member.card_no, member.ends_on ? t('offer_till', { date: formatDate(member.ends_on, lang) }) : null].filter(Boolean).join(' · ')}</span></Link>
                )}

                {owed > 0 && (
                  <Link to="/salon/udhaar" className="notice notice-warning"><span className="grow">{t('udhaar_owed', { amount: formatINR(owed) })}</span></Link>
                )}

                {/* ----- what to remember about her ----- */}
                <section className="card stack" style={{ gap: 10 }}>
                  <div className="row-between">
                    <h2 className="card-title row" style={{ gap: 8 }}><StickyNote size={20} /> {t('client_notes')}</h2>
                    <button className="btn btn-sm btn-soft" onClick={() => setEditing(true)}><Pencil /> {t('edit')}</button>
                  </div>
                  <p style={{ whiteSpace: 'pre-wrap' }} className={client?.notes ? undefined : 'muted'}>{client?.notes || t('client_notes_empty')}</p>
                  <div className="row-between">
                    <span className="row" style={{ gap: 8 }}>
                      <Cake size={20} className="muted" />
                      {client?.birth_day && client.birth_month
                        ? <span>{formatDate(`2000-${String(client.birth_month).padStart(2, '0')}-${String(client.birth_day).padStart(2, '0')}`, lang, false)}
                          {bdayIn != null && bdayIn <= 7 && <span className="badge badge-primary" style={{ marginLeft: 8 }}>{bdayIn === 0 ? t('birthday_today') : t('birthday_in', { n: bdayIn })}</span>}</span>
                        : <span className="muted">{t('client_no_birthday')}</span>}
                    </span>
                    {bdayIn != null && bdayIn <= 7 && wish && (
                      <a className="btn btn-sm btn-whatsapp" href={wish} target="_blank" rel="noopener"><Cake /> {t('birthday_wish')}</a>
                    )}
                  </div>
                </section>

                <div className="stack" style={{ gap: 6 }}>
                  <div className="btn-pair">
                    <Link to={`/bookings/new?phone=${phone}`} className="btn btn-primary"><CalendarPlus /> {t('booking_new')}</Link>
                    <button className="btn btn-secondary" onClick={() => setAsking(true)}><Star /> {t('review_short')}</button>
                  </div>
                  {client?.review_asked_on && (
                    <span className="muted small center">{t('review_asked_on', { date: formatDate(client.review_asked_on, lang, false) })}</span>
                  )}
                </div>

                {upcoming.length > 0 && (
                  <section className="stack">
                    <h2 className="section-title">{t('client_upcoming')}</h2>
                    <div className="list">
                      {upcoming.map((b) => (
                        <Link key={b.id} to={`/bookings?d=${b.day}`} className="list-item">
                          <span className="grow">
                            <span className="title" style={{ display: 'block' }}>{formatDate(b.day, lang)} · {formatTime(b.start_time, lang)}</span>
                            <span className="sub">{b.services_text ?? ''}</span>
                          </span>
                        </Link>
                      ))}
                    </div>
                  </section>
                )}

                <section className="stack">
                  <h2 className="section-title">{t('client_history')}</h2>
                  {visits.length === 0 ? <p className="muted">{t('client_no_visits')}</p> : (
                    <div className="list">
                      {visits.map((v) => (
                        <div key={v.id} className="list-item" style={{ alignItems: 'flex-start', opacity: v.voided ? 0.55 : 1 }}>
                          <span className="grow">
                            <span className="title" style={{ display: 'block', textDecoration: v.voided ? 'line-through' : undefined }}>
                              {[...v.visit_lines].sort((a, b) => a.sort - b.sort).map((l) => l.service_name).join(', ')}
                            </span>
                            <span className="sub">
                              {formatDate(v.visit_date, lang)} · {[...new Set(v.visit_lines.flatMap((l) => doneBy(l).map(nameOf)))].join(', ')}
                              {v.discount > 0 ? ` · ${t('entry_discount_badge', { amount: formatINR(v.discount) })}` : ''}
                            </span>
                          </span>
                          <span className="end num title">{formatINR(v.total)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {editing && <EditClientSheet phone={phone} client={client} fallbackName={name} onClose={() => setEditing(false)} />}
                {asking && <ReviewSheet phone={phone} name={name} onClose={() => setAsking(false)} />}
              </>
            );
          }}
        </Loaded>
      </Page>
    </>
  );
}

/** Changes a client's details, or adds a new client when no phone is given. */
export function EditClientSheet({ phone: fixed, known = [], client, fallbackName, onClose }: {
  phone?: string; known?: string[]; client: Client | null; fallbackName: string | null; onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [typed, setTyped] = useState('');
  const phone = fixed ?? normalizePhone(typed);
  // Saving over someone already on the list would wipe her notes.
  const taken = !fixed && !!phone && known.includes(phone);
  const [name, setName] = useState(client?.name ?? fallbackName ?? '');
  const [notes, setNotes] = useState(client?.notes ?? '');
  const [day, setDay] = useState(client?.birth_day ? String(client.birth_day) : '');
  const [month, setMonth] = useState(client?.birth_month ? String(client.birth_month) : '');
  const [heard, setHeard] = useState(client?.heard_from ?? null);
  const [before, setBefore] = useState(client?.came_before ?? null);
  const bdayOk = (day === '') === (month === '');
  const m = useMutation({
    mutationFn: async () => must(await supabase.from('clients').upsert({
      phone, name: name.trim() || null, notes: notes.trim() || null,
      heard_from: heard, came_before: before,
      birth_day: day ? Number(day) : null, birth_month: month ? Number(month) : null, updated_at: new Date().toISOString(),
    })),
    onSuccess: () => {
      for (const k of ['client', 'clients', 'client-card']) qc.invalidateQueries({ queryKey: [k] });
      toast({ kind: 'success', text: t('saved') });
      onClose();
    },
  });
  const monthName = (n: number) => new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, n - 1, 1)));
  return (
    <Sheet open onClose={onClose} title={fixed ? t('client_edit') : t('client_add')}>
      <div className="stack">
        {!fixed && <Field label={t('phone')} htmlFor="cl-p" error={taken ? t('client_exists') : null}><PhoneInput id="cl-p" value={typed} onChange={setTyped} /></Field>}
        <Field label={t('name')} htmlFor="cl-n"><input id="cl-n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('client_notes')} htmlFor="cl-no" hint={t('client_notes_hint')}>
          <textarea id="cl-no" className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <span className="field-label">{t('client_birthday')} ({t('optional')})</span>
        <div className="row" style={{ gap: 8 }}>
          <select className="select" aria-label={t('client_birthday_day')} value={day} onChange={(e) => setDay(e.target.value)} style={{ maxWidth: 110 }}>
            <option value="">—</option>
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <select className="select grow" aria-label={t('client_birthday_month')} value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">—</option>
            {MONTHS.map((mo) => <option key={mo} value={mo}>{monthName(mo)}</option>)}
          </select>
        </div>
        <span className="field-label">{t('client_first_here')} ({t('optional')})</span>
        <div className="chips">
          {([false, true] as const).map((v) => (
            <button key={String(v)} type="button" className="chip" aria-pressed={before === v} onClick={() => setBefore(before === v ? null : v)}>{t(v ? 'bill_before' : 'bill_first')}</button>
          ))}
        </div>
        <span className="field-label">{t('bill_heard')} ({t('optional')})</span>
        <SourceChips value={heard} onChange={setHeard} />
        {!bdayOk && <div className="field"><p className="error">{t('client_birthday_both')}</p></div>}
        {m.error && <ErrorBox error={m.error} />}
        <button className="btn btn-primary btn-lg btn-block" disabled={!bdayOk || !phone || taken || (!fixed && !name.trim()) || m.isPending} aria-busy={m.isPending} onClick={() => m.mutate()}>
          <Check /> {t('save')}
        </button>
      </div>
    </Sheet>
  );
}
