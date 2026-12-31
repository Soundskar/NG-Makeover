import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Banknote, CalendarCheck, Check, ChevronDown, CreditCard, HandCoins, Minus, Pencil, Plus, Smartphone, Split, StickyNote, Tag, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMe, useTeam } from '../../auth/auth';
import { LanguageButton } from '../../components/LanguageButton';
import {
  CheckRow, Choices, Confirm, Empty, ErrorBox, Field, Initials, Loaded, Money, MoneyInput, Page, PhoneInput, SearchInput, Sheet, TopBar, useToast, type Tone,
} from '../../components/ui';
import { errorText, useI18n } from '../../i18n/i18n';
import { formatDate, todayIST } from '../../lib/dates';
import { haptic } from '../../lib/haptics';
import { discountFrom, formatINR, payParts, shareOut, sum, type PayParts } from '../../lib/money';
import { must, supabase } from '../../lib/supabase';
import { nameOf, type CollectMode, type Profile, type Service } from '../../lib/types';
import { normalizePhone } from '../../lib/whatsapp';
import { iconFor, picturesHelp, ServiceIcon, type ServiceIconName } from '../../components/ServiceIcon';
import { advancePaid, useBooking } from '../bookings/data';
import { useClientCard } from '../clients/data';
import { useClientMembership } from '../memberships/data';
import { ReviewSheet, shouldAskReview } from '../clients/ReviewSheet';
import { SourceChips } from '../students/SourceChips';
import { useSettings, type Source } from '../students/data';
import { DISCOUNT_NOTES, DISCOUNT_REASONS, type DiscountReason } from './discounts';
import { needsPrice, priceLabel, useFrequentServices, useServiceCatalog, useUdhaarForPhone, useVisit } from './data';
import { CollectSheet } from './UdhaarSheets';

interface Line {
  key: number;
  service: Service;
  price: number;
  /** Who did it; two or more = shared. */
  staffIds: string[];
}

type PayKind = keyof PayParts;
type DiscountKind = 'amount' | 'percent';
type Split = Record<PayKind, number | null>;
/** What she said about herself, kept with the number it is about. */
interface Answers { phone: string; before: boolean | null; heard: Source | null }
const NO_SPLIT: Split = { cash: null, upi: null, card: null, udhaar: null };

// Each part of the menu keeps one colour, on the picker and on the bill.
const TONES: Tone[] = ['rose', 'blue', 'peach', 'green', 'lilac', 'gold'];

let nextKey = 1;

interface Draft {
  /** Sent with every try to save this bill, so it can never be saved twice. */
  requestId: string;
  step: 'pick' | 'review';
  lines: Line[];
  phone: string;
  client: string;
  pay: PayKind | null;
  billStaff: string[] | null;
  splitOn: boolean;
  split: Split;
  discountOn: boolean;
  discountKind: DiscountKind;
  discountValue: number | null;
  discountNote: string;
  discountWhy: DiscountReason | null;
  answers: Answers | null;
}

// A client walks up mid-entry, or the phone closes the app: the half-done
// entry is kept on this phone until it's saved or discarded. One per person per day.
const DRAFT_PREFIX = 'ngstudio-draft:';
const draftKey = (userId: string, date: string) => `${DRAFT_PREFIX}${userId}:${date}`;

function loadDraft(key: string): Partial<Draft> | null {
  try {
    // Drafts left from earlier days are stale: drop them.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(DRAFT_PREFIX) && k !== key && k.slice(k.lastIndexOf(':') + 1) < todayIST()) localStorage.removeItem(k);
    }
    const d = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Draft> | null;
    if (!d?.lines?.length) return null;
    // A draft from before services could be shared has one staffId per line.
    d.lines = d.lines.map((l) => ({ ...l, staffIds: l.staffIds ?? [(l as unknown as { staffId: string }).staffId] }));
    nextKey = Math.max(nextKey, ...d.lines.map((l) => l.key + 1));
    return d;
  } catch {
    return null;
  }
}

/** A new bill, or a saved one being corrected (?edit=). Each starts from nothing, so one never leaks into the other. */
export default function LogVisitPage() {
  const [params] = useSearchParams();
  return <BillPage key={params.toString()} />;
}

function BillPage() {
  const me = useMe();
  const { t, lang } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const today = todayIST();
  // The owner can add a missed entry for an earlier day (from the salon day screen).
  const editId = params.get('edit');
  const editQ = useVisit(editId);
  const editing = editQ.data;
  const date = editing?.visit_date ?? (me.is_owner && params.get('date') ? params.get('date')! : today);
  // Started from a booking: services, client and advance come from it.
  const bookingId = params.get('booking') ?? editing?.appointment_id ?? null;
  const bookingQ = useBooking(bookingId);
  const navigate = useNavigate();
  const settings = useSettings();
  const [prefilled, setPrefilled] = useState(false);
  const [reviewFor, setReviewFor] = useState<{ phone: string; name: string | null; then?: string } | null>(null);

  const catalog = useServiceCatalog();
  // A booking may hold a service that has since been hidden; it must still reach the bill.
  const fullCatalog = useServiceCatalog(true, !!bookingId || !!editId);
  const frequent = useFrequentServices();
  const team = useTeam();

  const storeKey = draftKey(me.id, date);
  const [draft] = useState(() => (bookingId || editId ? null : loadDraft(storeKey)));
  const [step, setStep] = useState<'pick' | 'review'>(draft?.step ?? 'pick');
  const [lines, setLines] = useState<Line[]>(draft?.lines ?? []);
  const [requestId, setRequestId] = useState(() => draft?.requestId ?? crypto.randomUUID());
  const [backBy, setBackBy] = useState<CollectMode | null>(null);
  const [search, setSearch] = useState('');
  const [openCat, setOpenCat] = useState<string | null>(null);
  const [priceFor, setPriceFor] = useState<{ service: Service; lineKey?: number; current?: number } | null>(null);
  const [staffFor, setStaffFor] = useState<number | 'all' | null>(null);
  // Chosen for the whole bill: services added later get the same people.
  const [billStaff, setBillStaff] = useState<string[] | null>(draft?.billStaff ?? null);
  const [clearing, setClearing] = useState(false);
  // An emptied bill starts fresh: the next client may have someone else.
  const emptied = lines.length === 0;
  useEffect(() => {
    if (emptied) setBillStaff(null);
  }, [emptied]);
  const [phone, setPhone] = useState(draft?.phone ?? '');
  const [client, setClient] = useState(draft?.client ?? '');
  const [pay, setPay] = useState<PayKind | null>(draft?.pay ?? null);
  const [splitOn, setSplitOn] = useState(draft?.splitOn ?? false);
  // Merged over the defaults: a draft saved by an older version may lack some parts.
  const [split, setSplit] = useState<Split>({ ...NO_SPLIT, ...draft?.split });
  const [discountOn, setDiscountOn] = useState(draft?.discountOn ?? false);
  const [discountKind, setDiscountKind] = useState<DiscountKind>(draft?.discountKind ?? 'amount');
  const [discountValue, setDiscountValue] = useState<number | null>(draft?.discountValue ?? null);
  const [discountNote, setDiscountNote] = useState(draft?.discountNote ?? '');
  const [discountWhy, setDiscountWhy] = useState<DiscountReason | null>(draft?.discountWhy ?? null);
  const [answers, setAnswers] = useState<Answers | null>(draft?.answers ?? null);
  const [collectOpen, setCollectOpen] = useState(false);
  const [bump, setBump] = useState(0);

  useEffect(() => {
    if (bookingId || editId) return; // a booking or a saved bill is its own draft
    try {
      if (lines.length) {
        const d: Draft = { requestId, step, lines, phone, client, pay, billStaff, splitOn, split, discountOn, discountKind, discountValue, discountNote, discountWhy, answers };
        localStorage.setItem(storeKey, JSON.stringify(d));
      } else localStorage.removeItem(storeKey);
    } catch {
      // No storage: the entry just isn't kept between visits.
    }
  }, [bookingId, editId, storeKey, requestId, step, lines, phone, client, pay, billStaff, splitOn, split, discountOn, discountKind, discountValue, discountNote, discountWhy, answers]);

  const doers = useMemo(
    () => (team.data ?? []).filter((p) => p.active && (p.is_staff || p.is_owner)),
    [team.data],
  );
  const defaultStaff = me.is_staff || me.is_owner ? me.id : doers[0]?.id ?? me.id;

  const subtotal = sum(lines.map((l) => l.price));
  const discount = discountOn ? discountFrom(subtotal, discountKind, discountValue) : 0;
  const total = subtotal - discount;
  // An advance taken at booking counts as already paid.
  const advanceAvail = bookingQ.data && bookingId ? advancePaid(bookingQ.data.advances, bookingId) : 0;
  const advanceUsed = Math.min(advanceAvail, total);
  const toCollect = total - advanceUsed;
  // She paid more in advance than the bill came to: the rest goes back to her.
  const advanceLeft = advanceAvail - advanceUsed;
  const payChosen = splitOn || pay != null || toCollect === 0;
  const parts = payParts(splitOn || !pay ? 'split' : pay, toCollect, splitOn ? split : NO_SPLIT);
  const partsSum = parts.cash + parts.upi + parts.card + parts.udhaar;

  // Each step starts at the top, so the services just picked are in view.
  // Save sits where Next was: a quick second tap on Next must not save the bill.
  const shownAt = useRef(0);
  useEffect(() => {
    window.scrollTo({ top: 0 });
    shownAt.current = Date.now();
  }, [step]);

  // Known client: fill in her name from the phone number.
  const tenDigits = normalizePhone(phone);
  const badPhone = !!phone.trim() && !tenDigits;
  const filledName = useRef('');
  useEffect(() => {
    // A name filled in for another number must not stay on when the number is corrected.
    const typed = client && client !== filledName.current;
    if (typed) return;
    if (client) setClient('');
    if (!tenDigits) return;
    let live = true;
    supabase.rpc('client_name_for_phone', { p_phone: tenDigits }).then(({ data }) => {
      if (live && typeof data === 'string' && data) { filledName.current = data; setClient((c) => c || data); }
    });
    return () => {
      live = false;
    };
    // Only look up when the number changes, not when the name is edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenDigits]);

  useEffect(() => {
    const b = bookingQ.data?.booking;
    const all = fullCatalog.data?.services;
    if (!b || !all || prefilled || editId) return;
    const picked = b.service_ids.map((id) => all.find((s) => s.id === id)).filter(Boolean) as Service[];
    // An agreed price is the price of the whole booking, shared over its services.
    const prices = b.quoted != null && picked.length ? shareOut(b.quoted, picked.map((s) => s.price)) : picked.map((s) => s.price);
    setLines(picked.map((s, i) => ({
      key: nextKey++, service: s, price: prices[i]!, staffIds: [b.staff_id ?? defaultStaff],
    })));
    setPhone(b.client_phone);
    setClient(b.client_name);
    if (picked.length) setStep('review');
    setPrefilled(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingQ.data, fullCatalog.data, prefilled]);

  // Correcting a saved bill: everything starts as it was saved.
  useEffect(() => {
    const all = fullCatalog.data?.services;
    if (!editing || !all || prefilled) return;
    setLines([...editing.visit_lines].sort((a, b) => a.sort - b.sort).flatMap((l) => {
      const service = all.find((s) => s.id === l.service_id);
      return service ? [{ key: nextKey++, service, price: l.price, staffIds: [l.staff_id, ...l.shared_with] }] : [];
    }));
    setPhone(editing.client_phone ?? '');
    setClient(editing.client_name ?? '');
    const was = { cash: editing.paid_cash, upi: editing.paid_upi, card: editing.paid_card, udhaar: editing.paid_udhaar };
    const used = (Object.keys(was) as PayKind[]).filter((k) => was[k] > 0);
    if (used.length > 1) { setSplitOn(true); setSplit(was); } else setPay(used[0] ?? null);
    if (editing.discount > 0) {
      setDiscountOn(true);
      setDiscountValue(editing.discount);
      setDiscountWhy(editing.discount_reason ?? 'other');
      setDiscountNote(editing.discount_note ?? '');
    }
    setStep('review');
    setPrefilled(true);
  }, [editing, fullCatalog.data, prefilled]);

  // Notes about her (allergies, preferences) and when she last asked for a review.
  const card = useClientCard(phone);
  const member = useClientMembership(phone).data;
  // Asked once, on her first bill here. An answer about another number doesn't count.
  const askFirst = !!tenDigits && !!card.data?.first_bill && card.data.came_before == null;
  const said: Answers = answers && answers.phone === tenDigits ? answers : { phone: tenDigits ?? '', before: null, heard: null };
  const heard = said.heard ?? card.data?.heard_from ?? null;
  const why = discountWhy === 'other' ? discountNote.trim() : discountWhy ? DISCOUNT_NOTES[discountWhy] : '';

  // Does this client already owe udhaar from an earlier visit?
  const owedRows = useUdhaarForPhone(phone).data ?? [];
  const owed = sum(owedRows.map((r) => r.outstanding));

  function addService(s: Service, price: number) {
    haptic();
    setLines((ls) => [...ls, { key: nextKey++, service: s, price, staffIds: billStaff ?? [defaultStaff] }]);
    setSearch('');
    setBump((n) => n + 1);
  }

  function tapService(s: Service) {
    if (needsPrice(s)) setPriceFor({ service: s });
    else addService(s, s.price);
  }

  /** Minus on a card: takes away the one added last. */
  function removeOne(s: Service) {
    haptic();
    setLines((ls) => {
      const i = ls.findLastIndex((l) => l.service.id === s.id);
      return ls.filter((_, n) => n !== i);
    });
  }

  function setStaff(ids: string[]) {
    if (staffFor === 'all') setBillStaff(ids);
    setLines((ls) => ls.map((l) => (staffFor === 'all' || l.key === staffFor ? { ...l, staffIds: ids } : l)));
    setStaffFor(null);
  }

  function reset() {
    setRequestId(crypto.randomUUID());
    setBackBy(null);
    setLines([]);
    setPhone('');
    setClient('');
    setPay(null);
    setBillStaff(null);
    setSplitOn(false);
    setSplit(NO_SPLIT);
    setDiscountOn(false);
    setDiscountKind('amount');
    setDiscountValue(null);
    setDiscountNote('');
    setDiscountWhy(null);
    setAnswers(null);
    setStep('pick');
  }

  const leaveTo = me.is_owner ? `/salon?day=${date}` : '/my-day';
  const [backId] = useState(() => crypto.randomUUID());
  const save = useMutation({
    mutationFn: async () => {
      const bill = {
        request_id: requestId,
        paid_cash: parts.cash,
        paid_upi: parts.upi,
        paid_card: parts.card,
        paid_udhaar: parts.udhaar,
        paid_advance: advanceUsed,
        appointment_id: bookingId,
        discount,
        discount_note: discount > 0 ? why || null : null,
        came_before: askFirst ? said.before : null,
        heard_from: askFirst && said.before === false ? heard : null,
        visit_date: date,
        client_name: client.trim() || null,
        client_phone: tenDigits ?? (phone.trim() || null),
        lines: lines.map((l) => ({ service_id: l.service.id, price: l.price, staff_id: l.staffIds[0], shared_with: l.staffIds.slice(1) })),
      };
      const id = editId ?? must(await supabase.rpc('log_visit', { p: bill })) as string;
      if (editId) must(await supabase.rpc('edit_visit', { p_id: editId, p: bill }));
      if (advanceLeft > 0) must(await supabase.rpc('return_advance', { p_appointment: bookingId, p_amount: advanceLeft, p_mode: backBy, p_request: backId }));
      return id;
    },
    onSuccess: (id) => {
      // Saved while another screen was open: the draft must not come back.
      try { localStorage.removeItem(storeKey); } catch { /* nothing kept */ }
      const amount = formatINR(total);
      // A happy client with a phone number, not asked lately: offer the Google review request.
      const ask = !editId && tenDigits && settings.data?.settings.google_review_url && shouldAskReview(card.data?.review_asked_on, today)
        ? { phone: tenDigits, name: client.trim() || null } : null;
      const back = editId ? leaveTo : bookingId ? `/bookings?d=${bookingQ.data?.booking.day ?? today}` : undefined;
      reset();
      for (const k of ['visits', 'work', 'udhaar', 'bookings', 'booking', 'client', 'clients', 'client-card', 'clients-due', 'report', 'visit']) {
        qc.invalidateQueries({ queryKey: [k] });
      }
      if (ask) setReviewFor({ ...ask, then: back });
      else if (back) navigate(back, { replace: true });
      if (editId) { toast({ kind: 'success', text: t('entry_edit_saved') }); return; }
      toast({
        kind: 'success',
        text: t('log_saved', { amount }),
        action: {
          label: t('undo'),
          run: async () => {
            const { error } = await supabase.rpc('void_visit', { p_id: id, p_reason: 'Undo' });
            if (error) toast({ kind: 'error', text: errorText(error, t) });
            else {
              toast({ kind: 'info', text: t('log_undone') });
              for (const k of ['visits', 'work', 'udhaar']) qc.invalidateQueries({ queryKey: [k] });
            }
          },
        },
      });
    },
  });

  // What still stands between Mom's staff and the Save button, in words.
  const needsClient = parts.udhaar > 0 && (!client.trim() || !tenDigits);
  const limit = me.is_owner ? null : settings.data?.settings.staff_discount_limit ?? null;
  const blocker = limit != null && discount * 100 > subtotal * limit ? t('discount_over_limit', { n: limit })
    : discount > 0 && !why ? t(discountWhy === 'other' ? 'discount_reason_needed' : 'discount_reason_choose')
      : !payChosen ? t('log_choose_pay')
        : partsSum !== toCollect ? t('log_split_left', { amount: formatINR(toCollect - partsSum) })
          : needsClient ? t('udhaar_needs_client')
            : badPhone ? t('phone_invalid')
              : advanceLeft > 0 && !backBy ? t('advance_back_choose') : null;
  const canSave = lines.length > 0 && !blocker && !save.isPending;
  /** Save with something missing: go to it, instead of a grey button that does nothing. */
  function onSave() {
    if (Date.now() - shownAt.current < 700) return;
    if (canSave) { save.mutate(); return; }
    haptic();
    const at = limit != null && discount * 100 > subtotal * limit ? 'discount'
      : discount > 0 && !why ? 'discount' : !payChosen || partsSum !== toCollect ? 'pay' : needsClient || badPhone ? 'client' : 'back';
    const el = document.getElementById(`bill-${at}`);
    el?.scrollIntoView({ block: 'center' });
    el?.classList.remove('shake');
    requestAnimationFrame(() => el?.classList.add('shake'));
  }
  const toneOf = (s: Service): Tone => {
    const i = catalog.data?.categories.findIndex((c) => c.id === s.category_id) ?? 0;
    return TONES[Math.max(i, 0) % TONES.length]!;
  };

  const dateBanner = date !== today && (
    <div className="notice notice-warning">{t('log_for_date', { date: formatDate(date, lang) })}</div>
  );
  const countOf = (id: string) => lines.filter((l) => l.service.id === id).length;
  // Shown after saving, on whichever step the screen is back on.
  const reviewPrompt = reviewFor && (
    <ReviewPrompt r={reviewFor} onDone={() => { const to = reviewFor.then; setReviewFor(null); if (to) navigate(to, { replace: true }); }} />
  );

  if (editId && !prefilled) {
    return (
      <>
        <TopBar title={t('entry_edit')} back={me.is_owner ? '/salon' : '/my-day'} />
        <Page><Loaded q={editQ}>{() => <Loaded q={fullCatalog}>{() => null}</Loaded>}</Loaded></Page>
      </>
    );
  }

  // ---------- step 1: pick services ----------
  if (step === 'pick') {
    return (
      <>
        <TopBar title={editId ? t('entry_edit') : t('log_title')} back={lines.length > 0 ? undefined : editId ? leaveTo : me.is_owner ? '/salon' : undefined}
          actions={!me.is_owner && <LanguageButton />} />
        <Page>
          {dateBanner}
          {bookingQ.data && <BookingBanner name={bookingQ.data.booking.client_name} services={bookingQ.data.booking.services_text} quoted={bookingQ.data.booking.quoted} />}
          <SearchInput value={search} onChange={setSearch} placeholder={t('log_search')} />
          <Loaded q={catalog}>
            {({ categories, services }) => {
              const q = search.trim().toLowerCase();
              if (q) {
                const hits = services.filter((s) =>
                  s.name_en.toLowerCase().includes(q) || (s.name_hi ?? '').includes(search.trim()));
                return hits.length
                  ? <ServiceGrid items={hits} countOf={countOf} toneOf={toneOf} onAdd={tapService} onRemove={removeOne} />
                  : <Empty title={t('log_no_match')} />;
              }
              const freq = (frequent.data ?? []).map((id) => services.find((s) => s.id === id)).filter(Boolean) as Service[];
              // The bar along the top: most-used first, then each category of the menu.
              const groups: { id: string; label: string; icon: ServiceIconName; items: Service[] }[] = [
                ...(freq.length ? [{ id: 'freq', label: t('log_frequent'), icon: 'star' as const, items: freq }] : []),
                ...categories
                  .map((c) => ({ id: c.id, label: nameOf(c, lang), icon: iconFor(c.name_en), items: services.filter((s) => s.category_id === c.id) }))
                  .filter((g) => g.items.length > 0),
              ];
              const current = groups.find((g) => g.id === openCat) ?? groups[0];
              return (
                <>
                  <div className="cat-strip" role="tablist" aria-label={t('log_categories')}>
                    {groups.map((g) => {
                      const tone = g.id === 'freq' ? 'gold' : TONES[categories.findIndex((c) => c.id === g.id) % TONES.length];
                      const picked = g.id === 'freq' ? 0 : g.items.reduce((n, s) => n + countOf(s.id), 0);
                      return (
                        <button key={g.id} role="tab" className="cat" data-tone={tone} aria-selected={g.id === current?.id}
                          onClick={() => { haptic(); setOpenCat(g.id); }}>
                          <span className="cat-icon">
                            <ServiceIcon name={g.icon} size={30} />
                            {picked > 0 && <span className="cat-badge num" key={picked}>{picked}</span>}
                          </span>
                          <span className="cat-label">{g.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  {current && (
                    <section className="stack" aria-label={current.label}>
                      <ServiceGrid key={current.id} items={current.items} countOf={countOf} toneOf={toneOf} onAdd={tapService} onRemove={removeOne} />
                    </section>
                  )}
                </>
              );
            }}
          </Loaded>
          {lines.length > 0 ? (
            <div className="sticky-actions">
              <button key={bump} className="btn btn-primary btn-lg btn-block bump" onClick={() => setStep('review')}>
                {t('log_continue', { n: lines.length, amount: formatINR(subtotal) })}
              </button>
            </div>
          ) : (
            <p className="muted small center">{t('log_tap_to_add')}</p>
          )}
        </Page>
        <PriceSheet
          target={priceFor}
          onClose={() => setPriceFor(null)}
          onDone={(s, price) => {
            if (priceFor?.lineKey != null) {
              setLines((ls) => ls.map((l) => (l.key === priceFor.lineKey ? { ...l, price } : l)));
            } else addService(s, price);
            setPriceFor(null);
          }}
        />
        {reviewPrompt}
      </>
    );
  }

  // ---------- step 2: the bill ----------
  const pctShown = subtotal > 0 && discount > 0 ? Math.round((discount / subtotal) * 100) : 0;
  return (
    <>
      <TopBar title={editId ? t('entry_edit') : t('log_bill')} back={false} actions={
        <button className="icon-btn" aria-label={editId ? t('entry_edit_leave') : t('log_discard')} onClick={() => { if (editId) navigate(leaveTo, { replace: true }); else setClearing(true); }}><X /></button>
      } />
      <Page>
        {dateBanner}
        {bookingQ.data && <BookingBanner name={bookingQ.data.booking.client_name} services={bookingQ.data.booking.services_text} quoted={bookingQ.data.booking.quoted} />}
        {/* ----- client ----- */}
        <section className="stack" id="bill-client">
          <h2 className="section-title">
            {t('log_client')}{' '}
            <span style={{ textTransform: 'none', fontWeight: 500 }}>({parts.udhaar > 0 ? t('needed_for_udhaar') : t('optional')})</span>
          </h2>
          <div className="card stack">
            <Field label={t('phone')} htmlFor="cp" error={badPhone && phone.replace(/\D/g, '').length >= 10 ? t('phone_invalid') : null}>
              <PhoneInput id="cp" value={phone} onChange={setPhone} />
            </Field>
            <Field label={t('name')} htmlFor="cn">
              <input id="cn" className="input" value={client} onChange={(e) => setClient(e.target.value)} autoComplete="off"
                aria-invalid={needsClient && !client.trim() ? true : undefined} />
            </Field>
            {card.data && (card.data.visits && card.data.last_visit
              ? <p className="muted small">{t('bill_known', { n: card.data.visits, date: formatDate(card.data.last_visit, lang, false) })}</p>
              : <p className="muted small">{t(card.data.known ? 'bill_in_list' : 'bill_new_client')}</p>)}
            {askFirst && (
              <div className="stack" style={{ gap: 8, animation: 'row-in 0.25s' }}>
                <Choices<'first' | 'before'> label={t('bill_first')} value={said.before == null ? null : said.before ? 'before' : 'first'}
                  onChange={(v) => setAnswers({ ...said, before: v === 'before' })}
                  options={[{ value: 'first', label: t('bill_first') }, { value: 'before', label: t('bill_before') }]} />
                {said.before === false && (
                  <>
                    <span className="field-label">{t('bill_heard')}</span>
                    <SourceChips value={heard} onChange={(x) => setAnswers({ ...said, heard: x })} />
                  </>
                )}
              </div>
            )}
            {member && (
              <div className="notice notice-info" style={{ animation: 'row-in 0.25s' }}><CreditCard />
                <span>{[member.card_type, member.card_no, member.discount_percent != null ? t('card_off', { n: member.discount_percent }) : null, member.benefits].filter(Boolean).join(' · ')}</span></div>
            )}
            {card.data?.notes && (
              <div className="notice notice-info" style={{ animation: 'row-in 0.25s' }}><StickyNote /><span>{card.data.notes}</span></div>
            )}
            {owed > 0 && (
              <div className="notice notice-warning" style={{ alignItems: 'center', animation: 'row-in 0.25s' }}>
                <AlertCircle />
                <span className="grow">
                  {t('udhaar_owed', { amount: formatINR(owed) })}
                  <span className="small" style={{ display: 'block' }}>{t('since', { date: formatDate(owedRows[0]!.visit_date, lang, false) })}</span>
                  {!me.is_owner && <span className="small" style={{ display: 'block' }}>{t('udhaar_owner_collects')}</span>}
                </span>
                {me.is_owner && <button className="btn btn-sm btn-secondary" onClick={() => setCollectOpen(true)}>{t('udhaar_collect')}</button>}
              </div>
            )}
          </div>
        </section>

        <section className="stack">
          <h2 className="section-title">{t('log_services')}</h2>
          {lines.length > 1 && (
            <button className="btn btn-soft btn-block" onClick={() => setStaffFor('all')}>
              <Users /> {t('log_staff_all')} <ChevronDown />
            </button>
          )}
          <div className="list">
            {lines.map((l) => (
              <div key={l.key} className="list-item" style={{ alignItems: 'flex-start' }}>
                <span className="svc-icon" data-tone={toneOf(l.service)} style={{ margin: 0 }}><ServiceIcon name={iconFor(l.service.name_en)} size={26} /></span>
                <div className="grow stack" style={{ gap: 6 }}>
                  <span className="title">{nameOf(l.service, lang)}</span>
                  {l.price < l.service.price && (
                    <span className="badge badge-warning" style={{ alignSelf: 'flex-start' }}>{t('log_menu_price', { price: formatINR(l.service.price) })}</span>
                  )}
                  <button className="btn btn-soft btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setStaffFor(l.key)}>
                    {t('log_done_by')}: {l.staffIds.map((id) => doers.find((d) => d.id === id)?.display_name ?? '—').join(' + ')} <ChevronDown />
                  </button>
                </div>
                <div className="end stack" style={{ gap: 4, alignItems: 'flex-end' }}>
                  <button className="btn btn-secondary btn-sm num" onClick={() => setPriceFor({ service: l.service, lineKey: l.key, current: l.price })}
                    aria-label={t('log_change_price')}>
                    {formatINR(l.price)} <Pencil />
                  </button>
                </div>
                <button className="icon-btn" aria-label={t('remove')}
                  onClick={() => setLines((ls) => {
                    const rest = ls.filter((x) => x.key !== l.key);
                    if (rest.length === 0) setStep('pick');
                    return rest;
                  })}>
                  <X />
                </button>
              </div>
            ))}
          </div>
          <button className="btn btn-secondary btn-block" onClick={() => setStep('pick')}>
            <Plus /> {t('log_add_another')}
          </button>
        </section>

        <div className="card bill">
          {discount > 0 && (
            <>
              <div className="row-between"><span className="muted">{t('subtotal')}</span><Money n={subtotal} /></div>
              <div className="row-between text-success" style={{ animation: 'row-in 0.2s' }}>
                <span>{t('discount')}{pctShown ? ` (${pctShown}%)` : ''}</span>
                <span className="num">−{formatINR(discount)}</span>
              </div>
            </>
          )}
          <div className={`row-between${discount > 0 ? ' bill-total' : ''}`}>
            <span className="stat-label">{t('total')}</span>
            <Money n={total} className="stat-value" animate />
          </div>
          {advanceUsed > 0 && (
            <>
              <div className="row-between text-success"><span>{t('log_advance_paid')}</span><span className="num">−{formatINR(advanceUsed)}</span></div>
              <div className="bill-total row-between"><span className="stat-label">{t('log_to_collect')}</span><Money n={toCollect} className="stat-value" animate /></div>
            </>
          )}
        </div>

        {/* ----- payment ----- */}
        <section className="stack" id="bill-pay">
          <h2 className="section-title">{t('log_payment')}</h2>
          {!splitOn && (
            <div className="pay-modes">
              <Choices<PayKind>
                label={t('log_payment')}
                value={pay}
                onChange={setPay}
                options={[
                  { value: 'cash', label: t('cash'), icon: <Banknote /> },
                  { value: 'upi', label: t('upi'), icon: <Smartphone /> },
                  { value: 'card', label: t('card'), icon: <CreditCard /> },
                  { value: 'udhaar', label: t('udhaar'), icon: <HandCoins /> },
                ]}
              />
            </div>
          )}
          <button className="btn btn-link" style={{ alignSelf: 'flex-start' }} onClick={() => {
            haptic();
            if (!splitOn) setSplit(pay ? { ...NO_SPLIT, [pay]: toCollect } : NO_SPLIT);
            setSplitOn(!splitOn);
          }}>
            <Split size={18} /> {splitOn ? t('split_off') : t('split_on')}
          </button>
          {splitOn && (
            <div className="card stack" style={{ animation: 'row-in 0.25s' }}>
              {(['cash', 'upi', 'card', 'udhaar'] as const).map((k) => (
                <Field key={k} label={t(k)} htmlFor={`sp-${k}`}>
                  <MoneyInput id={`sp-${k}`} value={split[k]} onChange={(n) => setSplit((s) => ({ ...s, [k]: n }))} />
                </Field>
              ))}
              <p className={partsSum === toCollect ? 'text-success' : 'text-warning'} style={{ fontWeight: 700 }}>
                {partsSum === toCollect
                  ? <><Check size={18} style={{ verticalAlign: '-3px' }} /> {t('log_split_ok')}</>
                  : partsSum < toCollect ? t('log_split_left', { amount: formatINR(toCollect - partsSum) })
                    : t('log_split_over', { amount: formatINR(partsSum - toCollect) })}
              </p>
            </div>
          )}
          {parts.udhaar > 0 && (
            <div className="notice notice-warning" style={{ animation: 'row-in 0.25s' }}>
              <HandCoins />
              <span>{client.trim()
                ? t('udhaar_note', { amount: formatINR(parts.udhaar), name: client.trim() })
                : t('udhaar_note_noname', { amount: formatINR(parts.udhaar) })}</span>
            </div>
          )}
        </section>

        {/* ----- discount ----- */}
        {!discountOn ? (
          <button className="btn btn-soft btn-block" onClick={() => { setDiscountOn(true); haptic(); }}>
            <Tag /> {t('discount_add')}
          </button>
        ) : (
          <section className="card stack" id="bill-discount" style={{ animation: 'row-in 0.25s' }}>
            <div className="row-between">
              <span className="field-label row" style={{ gap: 8 }}><Tag size={20} /> {t('discount')}</span>
              <button className="btn btn-link" style={{ minHeight: 36 }}
                onClick={() => { setDiscountOn(false); setDiscountValue(null); setDiscountNote(''); setDiscountWhy(null); }}>
                {t('discount_remove')}
              </button>
            </div>
            <div className="row" style={{ gap: 8, alignItems: 'stretch' }}>
              <div className="tabs" role="tablist" style={{ flexShrink: 0 }}>
                {(['amount', 'percent'] as const).map((k) => (
                  <button key={k} role="tab" className="tab" style={{ minWidth: 52 }} aria-selected={discountKind === k}
                    onClick={() => { setDiscountKind(k); setDiscountValue(null); }}>
                    {k === 'amount' ? '₹' : '%'}
                  </button>
                ))}
              </div>
              <div className="grow">
                {discountKind === 'amount'
                  ? <MoneyInput aria-label={t('discount')} value={discountValue} onChange={setDiscountValue} autoFocus />
                  : (
                    <div className="money-input pct-input">
                      <input className="input num" inputMode="numeric" aria-label={t('discount')} autoFocus
                        value={discountValue ?? ''} placeholder="0"
                        onChange={(e) => {
                          const d = e.target.value.replace(/\D/g, '').slice(0, 3);
                          setDiscountValue(d === '' ? null : Math.min(100, Number(d)));
                        }} />
                      <span className="rupee" aria-hidden="true">%</span>
                    </div>
                  )}
              </div>
            </div>
            <div className="chips">
              {(discountKind === 'amount' ? [50, 100, 200, 500].filter((n) => n < subtotal) : [5, 10, 15, 20]).map((n) => (
                <button key={n} type="button" className="chip num" aria-pressed={discountValue === n}
                  onClick={() => { haptic(); setDiscountValue(n); }}>
                  {discountKind === 'amount' ? formatINR(n) : `${n}%`}
                </button>
              ))}
            </div>
            <span className="field-label">{t('discount_note')}</span>
            <div className="chips" style={{ flexWrap: 'wrap' }}>
              {DISCOUNT_REASONS.map((k) => (
                <button key={k} type="button" className="chip" aria-pressed={discountWhy === k}
                  onClick={() => { haptic(); setDiscountWhy(k); }}>{t(`discount_reason_${k}`)}</button>
              ))}
            </div>
            {discountWhy === 'other' && (
              <input className="input" aria-label={t('discount_note')} value={discountNote} onChange={(e) => setDiscountNote(e.target.value)}
                placeholder={t('discount_other_example')} autoFocus />
            )}
          </section>
        )}

        {advanceLeft > 0 && (
          <section className="card stack" id="bill-back">
            <p>{t('advance_back_note', { amount: formatINR(advanceLeft) })}</p>
            <Choices<CollectMode> label={t('advance_back_how')} value={backBy as CollectMode} onChange={setBackBy} options={[
              { value: 'cash', label: t('cash'), icon: <Banknote /> },
              { value: 'upi', label: t('upi'), icon: <Smartphone /> },
            ]} />
          </section>
        )}

        {/* ----- the bill ----- */}
        {save.error && <ErrorBox error={save.error} />}

        <div className="sticky-actions stack" style={{ gap: 8 }}>
          {blocker && lines.length > 0 && <p className="save-hint">{blocker}</p>}
          <button className={`btn btn-lg btn-block ${blocker ? 'btn-wait' : 'btn-primary'}`} disabled={lines.length === 0 || save.isPending}
            aria-busy={save.isPending} onClick={onSave}>
            <Check /> {editId ? t('entry_edit_save') : advanceUsed > 0 ? t('log_save_collect', { amount: formatINR(toCollect) }) : t('log_save', { amount: formatINR(total) })}
          </button>
        </div>
      </Page>

      <PriceSheet
        target={priceFor}
        onClose={() => setPriceFor(null)}
        onDone={(_, price) => {
          setLines((ls) => ls.map((l) => (l.key === priceFor?.lineKey ? { ...l, price } : l)));
          setPriceFor(null);
        }}
      />

      {staffFor != null && (
        <StaffSheet doers={doers} meId={me.id} title={staffFor === 'all' ? t('log_staff_all') : t('log_done_by')}
          value={staffFor === 'all' ? lines[0]?.staffIds ?? [] : lines.find((l) => l.key === staffFor)?.staffIds ?? []}
          onDone={setStaff} onClose={() => setStaffFor(null)} />
      )}

      <Confirm open={clearing} onClose={() => setClearing(false)} danger title={t('log_clear_title')} body={t('log_clear_body')}
        confirmLabel={t('log_clear_yes')} onConfirm={() => { setClearing(false); reset(); }} />

      {collectOpen && tenDigits && (
        <CollectSheet phone={tenDigits} name={client.trim() || owedRows[0]?.client_name || null} owed={owed}
          onClose={() => setCollectOpen(false)} />
      )}
      {reviewPrompt}
    </>
  );
}

/** Who did it: one tap picks one person; the switch at the bottom allows several. */
function StaffSheet({ doers, meId, title, value, onDone, onClose }: {
  doers: Profile[]; meId: string; title: string; value: string[]; onDone: (ids: string[]) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [many, setMany] = useState(value.length > 1);
  const [ids, setIds] = useState(value);
  const tap = (id: string) => {
    haptic();
    if (!many) onDone([id]);
    else setIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  };
  return (
    <Sheet open onClose={onClose} title={title}>
      <div className="stack">
        <div className="list">
          {doers.map((d) => (
            <button key={d.id} className="list-item" aria-pressed={ids.includes(d.id)} onClick={() => tap(d.id)}>
              <Initials name={d.display_name} />
              <span className="grow title">{d.display_name}{d.id === meId ? ` (${t('me')})` : ''}</span>
              {ids.includes(d.id) && <Check className="text-success" />}
            </button>
          ))}
        </div>
        {doers.length > 1 && (
          <CheckRow checked={many} label={t('log_staff_many')} sub={t('log_staff_many_sub')}
            onChange={(v) => { setMany(v); if (!v) setIds(ids.slice(0, 1)); }} />
        )}
        {many && (
          <button className="btn btn-primary btn-lg btn-block" disabled={ids.length === 0} onClick={() => onDone(ids)}>
            <Check /> {t('done')}
          </button>
        )}
      </div>
    </Sheet>
  );
}

function BookingBanner({ name, services, quoted }: { name: string; services: string | null; quoted: number | null }) {
  const { t } = useI18n();
  return (
    <div className="notice notice-info"><CalendarCheck /><span>{t('log_from_booking', { name })}{services ? ` · ${services}` : ''}{quoted != null ? ` · ${t('booking_quoted')} ${formatINR(quoted)}` : ''}</span></div>
  );
}

/** Straight after saving: "Ask her for a Google review?" */
function ReviewPrompt({ r, onDone }: { r: { phone: string; name: string | null }; onDone: () => void }) {
  const { t } = useI18n();
  return <ReviewSheet phone={r.phone} name={r.name} title={t('review_after_title', { name: r.name || t('client') })} onClose={onDone} />;
}

/** The services of one category (or search) as tap-to-add cards with their own icons. */
function ServiceGrid({ items, countOf, toneOf, onAdd, onRemove }: {
  items: Service[]; countOf: (id: string) => number; toneOf: (s: Service) => Tone; onAdd: (s: Service) => void; onRemove: (s: Service) => void;
}) {
  const { t, lang } = useI18n();
  const pictures = picturesHelp(items);
  return (
    <div className="svc-grid stagger">
      {items.map((s) => {
        const n = countOf(s.id);
        // 'Rica wax · Full arms': the kind on a small line, the part in bold.
        const [kind, part] = nameOf(s, lang).split(' · ');
        const face = (
          <>
            {pictures && <span className="svc-icon"><ServiceIcon name={iconFor(s.name_en)} size={28} /></span>}
            {part && <span className="svc-kicker">{kind}</span>}
            <span className="svc-name">{part ?? kind}</span>
          </>
        );
        // Chosen: minus and plus, so a second tap can't quietly add it twice.
        if (n > 0) {
          const name = nameOf(s, lang);
          return (
            <div key={s.id} className="svc-card picked" data-tone={toneOf(s)} role="group" aria-label={name}>
              {face}
              <div className="svc-step">
                <button type="button" aria-label={`${t('log_one_less')}: ${name}`} onClick={() => onRemove(s)}><Minus /></button>
                <strong className="num">{n}</strong>
                <button type="button" aria-label={`${t('log_one_more')}: ${name}`} onClick={() => onAdd(s)}><Plus /></button>
              </div>
            </div>
          );
        }
        return (
          <button key={s.id} className="svc-card" data-tone={toneOf(s)} onClick={() => onAdd(s)}>
            {face}
            <span className="svc-price num">{priceLabel(s, t('from'))}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Ask for (or change) the price of one service. */
function PriceSheet({ target, onClose, onDone }: {
  target: { service: Service; lineKey?: number; current?: number } | null;
  onClose: () => void;
  onDone: (s: Service, price: number) => void;
}) {
  const me = useMe();
  const { t, lang } = useI18n();
  const [value, setValue] = useState<number | null>(null);
  useEffect(() => {
    if (target) setValue(target.current ?? (target.service.price || null));
  }, [target]);
  if (!target) return null;
  const s = target.service;
  const ranged = s.price_min != null && s.price_max != null;
  const low = value != null && value < (ranged ? s.price_min! : s.price);
  return (
    <Sheet open onClose={onClose} title={nameOf(s, lang)}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (value != null) onDone(s, value); }}>
        <Field
          label={t('price')}
          htmlFor="ps"
          hint={s.is_variable && s.price === 0 ? undefined : s.is_variable ? t('log_from_hint', { price: formatINR(s.price) })
            : ranged ? t('log_range_hint', { min: formatINR(s.price_min!), max: formatINR(s.price_max!) })
              : t('log_menu_price', { price: formatINR(s.price) })}
        >
          <MoneyInput id="ps" value={value} onChange={setValue} autoFocus />
        </Field>
        {ranged && (
          <div className="chips">
            {[...new Set([s.price_min!, Math.round((s.price_min! + s.price_max!) / 2 / 10) * 10, s.price_max!])].map((p) => (
              <button key={p} type="button" className="chip num" aria-pressed={value === p} onClick={() => setValue(p)}>{formatINR(p)}</button>
            ))}
          </div>
        )}
        {low && <div className="notice notice-warning">{t(me.is_owner ? 'log_price_low' : 'log_price_low_staff')}</div>}
        <button className="btn btn-primary btn-lg btn-block" disabled={value == null || (low && !me.is_owner)}>
          <Check /> {t('done')}
        </button>
      </form>
    </Sheet>
  );
}
