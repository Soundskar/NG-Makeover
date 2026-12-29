import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, GraduationCap, MessageCircle, Pencil, Phone, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ErrorBox, Field, Loaded, MoneyInput, Page, PhoneInput, Sheet, TopBar, useToast } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { formatDate, todayIST } from '../../lib/dates';
import { formatINR } from '../../lib/money';
import { must, supabase } from '../../lib/supabase';
import { formatPhone, normalizePhone, telLink, waLink } from '../../lib/whatsapp';
import { SourceChips } from '../students/SourceChips';
import { LOST, useEnquiries, WANTS, type Enquiry, type EnquiryStatus, type Lost, type Wants } from './data';

const STATES: EnquiryStatus[] = ['open', 'booked', 'lost'];

/** Owner: everyone who asked, what for, and what became of it. */
export default function EnquiriesPage() {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<EnquiryStatus>('open');
  const [editing, setEditing] = useState<Enquiry | 'new' | null>(null);
  const q = useEnquiries(tab);

  return (
    <>
      <TopBar title={t('enq_title')} back />
      <Page>
        <button className="btn btn-primary btn-lg btn-block" onClick={() => setEditing('new')}><Plus /> {t('enq_new')}</button>
        <div className="tabs" role="tablist">
          {STATES.map((s) => <button key={s} role="tab" className="tab" aria-selected={tab === s} onClick={() => setTab(s)}>{t(`enq_${s}`)}</button>)}
        </div>
        <Loaded q={q} skeleton="cards">
          {(rows) => rows.length === 0 ? <Empty title={t('enq_none')} /> : (
            <>
              {rows.map((e) => {
                const call = e.phone && telLink(e.phone);
                const wa = e.phone && waLink(e.phone, '');
                return (
                  <section key={e.id} className="card stack" style={{ gap: 8 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <span className="grow">
                        <strong style={{ display: 'block' }}>{e.name}</strong>
                        <span className="sub">{[t(`enq_wants_${e.wants}`), e.event_day && formatDate(e.event_day, lang)].filter(Boolean).join(' · ')}</span>
                      </span>
                      {call && <a className="icon-btn icon-btn-fill" href={call} aria-label={t('call')}><Phone /></a>}
                      {wa && <a className="icon-btn icon-btn-wa" href={wa} target="_blank" rel="noopener" aria-label="WhatsApp"><MessageCircle /></a>}
                    </div>
                    {e.note && <p style={{ whiteSpace: 'pre-wrap' }}>{e.note}</p>}
                    <span className="muted small num">
                      {[t('enq_asked_on', { date: formatDate(e.asked_on, lang, false) }),
                        e.price_told != null && t('enq_told', { amount: formatINR(e.price_told) }),
                        e.heard_from && t(`source_${e.heard_from}`),
                        e.lost_reason && t(`enq_lost_${e.lost_reason}`)].filter(Boolean).join(' · ')}
                    </span>
                    <div className={e.status === 'open' ? 'btn-pair' : undefined}>
                      {e.status === 'open' && (e.wants === 'course'
                        ? <Link className="btn btn-primary" to={`/students/new?enquiry=${e.id}`}><GraduationCap /> {t('enq_admit')}</Link>
                        : <Link className="btn btn-primary" to={`/bookings/new?enquiry=${e.id}`}><CalendarPlus /> {t('booking_new')}</Link>)}
                      <button className="btn btn-secondary" onClick={() => setEditing(e)}><Pencil /> {t('enq_change')}</button>
                    </div>
                  </section>
                );
              })}
            </>
          )}
        </Loaded>
      </Page>
      {editing && <EnquirySheet old={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function EnquirySheet({ old, onClose }: { old: Enquiry | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  // Fixed for this form, so trying again after a lost connection can't add her twice.
  const [id] = useState(() => old?.id ?? crypto.randomUUID());
  const [name, setName] = useState(old?.name ?? '');
  const [phone, setPhone] = useState(old?.phone ? formatPhone(old.phone) : '');
  const [wants, setWants] = useState<Wants | null>(old?.wants ?? null);
  const [day, setDay] = useState(old?.event_day ?? '');
  const [price, setPrice] = useState<number | null>(old?.price_told ?? null);
  const [heard, setHeard] = useState(old?.heard_from ?? null);
  const [note, setNote] = useState(old?.note ?? '');
  const [status, setStatus] = useState<EnquiryStatus>(old?.status ?? 'open');
  const [lost, setLost] = useState<Lost | null>(old?.lost_reason ?? null);
  const ten = normalizePhone(phone);
  const badPhone = !!phone.trim() && !ten;
  const hasDay = wants === 'bridal' || wants === 'party';
  const missing = !name.trim() ? t('enq_need_name') : badPhone ? t('phone_invalid') : !wants ? t('enq_need_wants')
    : status === 'lost' && !lost ? t('enq_need_why') : null;

  const save = useMutation({
    mutationFn: async () => must(await supabase.from('enquiries').upsert({
      id, name: name.trim(), phone: ten, wants, event_day: hasDay && day ? day : null, price_told: price, heard_from: heard,
      note: note.trim() || null, status, lost_reason: status === 'lost' ? lost : null,
    })),
    onSuccess: () => {
      for (const k of ['enquiries', 'client-card', 'report']) qc.invalidateQueries({ queryKey: [k] });
      toast({ kind: 'success', text: t('saved') });
      onClose();
    },
  });

  return (
    <Sheet open onClose={onClose} title={t(old ? 'enq_change' : 'enq_new')}>
      <div className="stack">
        {old && (
          <>
            <span className="field-label">{t('enq_what_happened')}</span>
            <div className="chips" style={{ flexWrap: 'wrap' }}>
              {STATES.map((s) => <button key={s} type="button" className="chip" aria-pressed={status === s} onClick={() => setStatus(s)}>{t(`enq_${s}`)}</button>)}
            </div>
            {status === 'lost' && (
              <>
                <span className="field-label">{t('enq_why')}</span>
                <div className="chips" style={{ flexWrap: 'wrap' }}>
                  {LOST.map((r) => <button key={r} type="button" className="chip" aria-pressed={lost === r} onClick={() => setLost(r)}>{t(`enq_lost_${r}`)}</button>)}
                </div>
              </>
            )}
          </>
        )}
        <Field label={t('name')} htmlFor="eq-n"><input id="eq-n" className="input" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
        <Field label={`${t('phone')} (${t('optional')})`} htmlFor="eq-p" error={badPhone && phone.replace(/\D/g, '').length >= 10 ? t('phone_invalid') : null}>
          <PhoneInput id="eq-p" value={phone} onChange={setPhone} />
        </Field>
        <span className="field-label">{t('enq_wants')}</span>
        <div className="chips" style={{ flexWrap: 'wrap' }}>
          {WANTS.map((w) => <button key={w} type="button" className="chip" aria-pressed={wants === w} onClick={() => setWants(w)}>{t(`enq_wants_${w}`)}</button>)}
        </div>
        {hasDay && (
          <Field label={`${t('enq_event_day')} (${t('optional')})`} htmlFor="eq-d">
            <input id="eq-d" type="date" className="input" min={old ? undefined : todayIST()} value={day} onChange={(e) => setDay(e.target.value)} />
          </Field>
        )}
        <Field label={`${t('enq_price')} (${t('optional')})`} htmlFor="eq-m"><MoneyInput id="eq-m" value={price} onChange={setPrice} /></Field>
        <span className="field-label">{t('bill_heard')} ({t('optional')})</span>
        <SourceChips value={heard} onChange={setHeard} />
        <Field label={`${t('note')} (${t('optional')})`} htmlFor="eq-t">
          <textarea id="eq-t" className="textarea" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {save.error && <ErrorBox error={save.error} />}
        {missing && (name || wants) && <p className="save-hint">{missing}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={!!missing || save.isPending} aria-busy={save.isPending} onClick={() => save.mutate()}>
          <Check /> {t('save')}
        </button>
      </div>
    </Sheet>
  );
}
