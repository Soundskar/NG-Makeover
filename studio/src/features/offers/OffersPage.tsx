import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, FileSpreadsheet, Minus, Pencil, Plus, Tag, Undo2, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useMe, useTeam } from '../../auth/auth';
import { CheckRow, Confirm, Empty, ErrorBox, Field, Loaded, MoneyInput, Page, PhoneInput, SearchInput, Sheet, TopBar, useToast } from '../../components/ui';
import { errorText, useI18n, type TFn } from '../../i18n/i18n';
import { formatDate, todayIST } from '../../lib/dates';
import { downloadWorkbook } from '../../lib/export';
import { formatINR } from '../../lib/money';
import { must, supabase } from '../../lib/supabase';
import { nameOf } from '../../lib/types';
import { normalizePhone } from '../../lib/whatsapp';
import { useServiceCatalog } from '../salon/data';
import { isCurrent, isOpen, leftOf, offerRows, useOffers, type ClientItem, type Offer, type OfferClient, type OfferPay } from './data';

const PAYS: OfferPay[] = ['start', 'visits', 'other'];
/** "₹2,000 to pay", or what she has paid when there is no fixed price. */
function moneyText(c: OfferClient, t: TFn): string | null {
  if (c.state !== 'cancelled' && c.due) return t('offer_due', { due: formatINR(c.due) });
  if (c.price) return c.due === 0 ? t('offer_all_paid') : null;
  return c.paid ? t('offer_paid', { paid: formatINR(c.paid) }) : null;
}

/** Which offers are running, who is on each, what she has had and what is left. */
export default function OffersPage() {
  const me = useMe();
  const { t, lang } = useI18n();
  const toast = useToast();
  const offers = useOffers();
  const [search, setSearch] = useState('');
  const [ended, setEnded] = useState(false);
  const [editing, setEditing] = useState<Offer | 'new' | null>(null);
  const [joining, setJoining] = useState<Offer | null>(null);
  const [opened, setOpened] = useState<string | null>(null);

  const excel = useMutation({
    mutationFn: () => downloadWorkbook(`offers-${todayIST()}.xlsx`, [{ name: 'Offers', rows: offerRows(offers.data ?? []) }]),
    onError: (e) => toast({ kind: 'error', text: errorText(e, t) }),
  });

  const words = search.trim().toLowerCase();
  const digits = words.replace(/\D/g, '');
  const matches = (c: OfferClient) => !words || c.name.toLowerCase().includes(words) || (digits.length > 2 && (c.phone ?? c.phone_end).includes(digits));
  const current = offers.data?.flatMap((o) => o.clients.map((c) => ({ offer: o, client: c }))).find((x) => x.client.id === opened);

  return (
    <>
      <TopBar title={t('offers_title')} back={me.is_owner ? '/salon' : undefined} />
      <Page>
        <Loaded q={offers} skeleton="cards">
          {(all) => {
            const shown = all.filter((o) => ended || isOpen(o));
            const anyone = all.some((o) => o.clients.length > 0);
            return (
              <>
                {anyone && <SearchInput value={search} onChange={setSearch} placeholder={t('offers_search')} />}
                {shown.length === 0 && <Empty icon={<Tag />} title={t('offers_none')} sub={me.is_owner ? t('offers_none_sub') : undefined} />}
                {shown.map((o) => {
                  const clients = o.clients.filter((c) => (ended || isCurrent(c)) && matches(c));
                  if (words && !clients.length) return null;
                  return (
                    <section key={o.id} className="card stack">
                      <div className="row-between" style={{ alignItems: 'flex-start' }}>
                        <div className="grow">
                          <h2 className="card-title">{o.name}</h2>
                          <div className="muted small num">{t('offer_clients_n', { n: o.clients.filter((c) => c.state !== 'cancelled').length })}</div>
                          <div className="muted small num">
                            {[o.price == null ? null : formatINR(o.price), o.price ? t(`offer_pay_${o.pay}`) : null, !o.live ? t('offer_not_joining') : o.ends_on ? t('offer_till', { date: formatDate(o.ends_on, lang) }) : null].filter(Boolean).join(' · ')}
                          </div>
                          <div className="muted small">{o.items.map((i) => i.qty > 1 ? `${nameOf(i, lang)} × ${i.qty}` : nameOf(i, lang)).join(', ')}</div>
                          {o.details && <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{o.details}</p>}
                        </div>
                        {me.is_owner && <button className="icon-btn icon-btn-sm" aria-label={t('offer_edit')} onClick={() => setEditing(o)}><Pencil /></button>}
                      </div>
                      {clients.length > 0 ? (
                        <div className="list">
                          {clients.map((c) => (
                            <button key={c.id} className="list-item" onClick={() => setOpened(c.id)}>
                              <span className="grow">
                                <span className="title" style={{ display: 'block' }}>{c.name}</span>
                                {c.items.map((i) => (
                                  <span key={i.id} className="sub num" style={{ display: 'block' }}>
                                    {nameOf(i, lang)}: {t('offer_done_of', { done: i.used, all: i.qty })}
                                  </span>
                                ))}
                                {moneyText(c, t) && <span className="sub num" style={{ display: 'block' }}>{moneyText(c, t)}</span>}
                              </span>
                              <span className={`badge ${c.state === 'going' ? 'badge-primary' : 'badge-neutral'}`}>
                                {c.state === 'going' ? t('offer_left', { n: leftOf(c) }) : t(`offer_${c.state}`)}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : <p className="muted small">{t('offer_no_clients')}</p>}
                      {o.live && <button className="btn btn-secondary btn-block" onClick={() => setJoining(o)}><UserPlus /> {t('offer_add_client')}</button>}
                    </section>
                  );
                })}
                {me.is_owner && <button className="btn btn-primary btn-block" onClick={() => setEditing('new')}><Plus /> {t('offer_new')}</button>}
                {(ended || all.some((o) => !isOpen(o) || o.clients.some((c) => !isCurrent(c))))
                  && <CheckRow checked={ended} onChange={setEnded} label={t('offers_show_ended')} />}
                {me.is_owner && anyone && (
                  <button className="btn btn-secondary btn-block" disabled={excel.isPending} aria-busy={excel.isPending} onClick={() => excel.mutate()}>
                    <FileSpreadsheet /> {t('offers_excel')}
                  </button>
                )}
              </>
            );
          }}
        </Loaded>
        {editing && <OfferSheet offer={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
        {joining && <JoinSheet offer={joining} onClose={() => setJoining(null)} />}
        {current && <ClientSheet offer={current.offer} client={current.client} onClose={() => setOpened(null)} />}
      </Page>
    </>
  );
}

function useOfferChange<T>(run: (x: T) => PromiseLike<unknown>, then?: () => void) {
  const qc = useQueryClient();
  const { t } = useI18n();
  const toast = useToast();
  return useMutation({
    mutationFn: async (x: T) => { await run(x); },
    onSuccess: () => {
      for (const k of ['offers', 'clients', 'client']) void qc.invalidateQueries({ queryKey: [k] });
      toast({ kind: 'success', text: t('saved') });
      then?.();
    },
  });
}

/** Owner: make or change an offer. */
function OfferSheet({ offer, onClose }: { offer: Offer | null; onClose: () => void }) {
  const { t, lang } = useI18n();
  const catalog = useServiceCatalog(true);
  const [name, setName] = useState(offer?.name ?? '');
  const [price, setPrice] = useState<number | null>(offer?.price ?? null);
  const [endsOn, setEndsOn] = useState(offer?.ends_on ?? '');
  const [days, setDays] = useState(offer?.valid_days ? String(offer.valid_days) : '');
  const [active, setActive] = useState(offer?.active ?? true);
  const [pay, setPay] = useState<OfferPay>(offer?.pay ?? 'start');
  const [details, setDetails] = useState(offer?.details ?? '');
  const [own, setOwn] = useState('');
  const [items, setItems] = useState<{ service_id: string | null; label: string | null; qty: number }[]>(offer?.items.map(({ service_id, label, qty }) => ({ service_id, label, qty })) ?? []);
  const save = useOfferChange(async () => must(await supabase.rpc('save_offer', {
    p: { id: offer?.id ?? null, name, price, pay, details, ends_on: endsOn || null, valid_days: days ? Number(days) : null, active, items },
  })), onClose);
  const services = catalog.data?.services ?? [];
  const change = (at: number, by: number) => setItems((all) => all.map((i, n) => (n === at ? { ...i, qty: Math.min(100, i.qty + by) } : i)).filter((i) => i.qty > 0));
  const addOwn = () => {
    const label = own.trim();
    if (label) { setItems((all) => [...all, { service_id: null, label, qty: 1 }]); setOwn(''); }
  };

  return (
    <Sheet open onClose={onClose} title={offer ? t('offer_edit') : t('offer_new')}>
      <div className="stack">
        <Field label={t('offer_name')} htmlFor="o-n"><input id="o-n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('offer_includes')} htmlFor="o-s">
          <select id="o-s" className="select" value="" onChange={(e) => {
            const id = e.target.value;
            if (id) setItems((all) => [...all, { service_id: id, label: null, qty: 1 }]);
          }}>
            <option value="">{t('offer_pick_service')}</option>
            {(catalog.data?.categories ?? []).map((c) => (
              <optgroup key={c.id} label={nameOf(c, lang)}>
                {services.filter((s) => s.category_id === c.id && s.active && !items.some((i) => i.service_id === s.id))
                  .map((s) => <option key={s.id} value={s.id}>{nameOf(s, lang)}</option>)}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field label={t('offer_own_item')} htmlFor="o-w" hint={t('offer_own_item_hint')}>
          <div className="row">
            <input id="o-w" className="input grow" maxLength={100} value={own} onChange={(e) => setOwn(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOwn(); } }} />
            <button type="button" className="btn btn-secondary" disabled={!own.trim()} onClick={addOwn}><Plus /> {t('offer_add_item')}</button>
          </div>
        </Field>
        {items.length > 0 && (
          <div className="list">
            {items.map((i, n) => {
              const s = services.find((x) => x.id === i.service_id);
              const label = i.label ?? (s ? nameOf(s, lang) : '');
              return (
                <div key={i.service_id ?? `own-${n}`} className="list-item">
                  <span className="grow title">{label}</span>
                  <button type="button" className="icon-btn icon-btn-sm icon-btn-fill" aria-label={`${t('offer_fewer')}: ${label}`} onClick={() => change(n, -1)}><Minus /></button>
                  <strong className="num" style={{ minWidth: 24, textAlign: 'center' }}>{i.qty}</strong>
                  <button type="button" className="icon-btn icon-btn-sm icon-btn-fill" aria-label={`${t('offer_more')}: ${label}`} onClick={() => change(n, 1)}><Plus /></button>
                </div>
              );
            })}
          </div>
        )}
        <Field label={`${t('offer_price')} (${t('optional')})`} htmlFor="o-p" hint={t('offer_price_hint')}><MoneyInput id="o-p" value={price} onChange={setPrice} /></Field>
        {!!price && (
          <Field label={t('offer_pay')} htmlFor="o-y">
            <select id="o-y" className="select" value={pay} onChange={(e) => setPay(e.target.value as OfferPay)}>
              {PAYS.map((p) => <option key={p} value={p}>{t(`offer_pay_${p}`)}</option>)}
            </select>
          </Field>
        )}
        <Field label={`${t('offer_details')} (${t('optional')})`} htmlFor="o-r" hint={price && pay === 'other' ? t('offer_details_pay') : t('offer_details_hint')}>
          <textarea id="o-r" className="input" rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
        <Field label={`${t('offer_ends')} (${t('optional')})`} htmlFor="o-e"><input id="o-e" className="input" type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></Field>
        <Field label={`${t('offer_days')} (${t('optional')})`} htmlFor="o-d" hint={t('offer_days_hint')}>
          <input id="o-d" className="input num" inputMode="numeric" maxLength={3} value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
        </Field>
        {offer && <CheckRow checked={active} onChange={setActive} label={t('offer_running')} sub={t('offer_running_sub')} />}
        {save.error && <ErrorBox error={save.error} />}
        <button className="btn btn-primary btn-lg btn-block" disabled={!name.trim() || !items.length || days === '0' || save.isPending}
          aria-busy={save.isPending} onClick={() => save.mutate(undefined)}><Check /> {t('save')}</button>
      </div>
    </Sheet>
  );
}

function JoinSheet({ offer, onClose }: { offer: Offer; onClose: () => void }) {
  const me = useMe();
  const { t } = useI18n();
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [price, setPrice] = useState<number | null>(offer.price);
  const [paid, setPaid] = useState<number | null>(offer.pay === 'start' ? offer.price : null);
  const ten = normalizePhone(phone);
  // Known client: fill in her name from the phone number.
  useEffect(() => {
    if (!ten) return;
    let live = true;
    void supabase.rpc('client_name_for_phone', { p_phone: ten }).then(({ data }) => {
      if (live && typeof data === 'string' && data) setName((n) => n || data);
    });
    return () => { live = false; };
  }, [ten]);
  const join = useOfferChange(async () => must(await supabase.rpc('join_offer', { p_offer: offer.id, p_phone: ten, p_name: name, p_price: price, p_paid: paid ?? 0 })), onClose);
  return (
    <Sheet open onClose={onClose} title={offer.name}>
      <div className="stack">
        <Field label={t('phone')} htmlFor="j-p"><PhoneInput id="j-p" value={phone} onChange={setPhone} /></Field>
        <Field label={t('full_name')} htmlFor="j-n"><input id="j-n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {me.is_owner && offer.price != null && <Field label={t('offer_price')} htmlFor="j-r"><MoneyInput id="j-r" value={price} onChange={setPrice} /></Field>}
        <Field label={`${t('offer_paid_now')} (${t('optional')})`} htmlFor="j-m" hint={t('offer_money_note')}><MoneyInput id="j-m" value={paid} onChange={setPaid} /></Field>
        {join.error && <ErrorBox error={join.error} />}
        <button className="btn btn-primary btn-lg btn-block" disabled={!ten || !name.trim() || join.isPending} aria-busy={join.isPending}
          onClick={() => join.mutate(undefined)}><UserPlus /> {t('offer_add_client')}</button>
      </div>
    </Sheet>
  );
}

/** One client: tick off what she had today, or take back a mistake. */
function ClientSheet({ offer, client, onClose }: { offer: Offer; client: OfferClient; onClose: () => void }) {
  const me = useMe();
  const { t, lang } = useI18n();
  const team = (useTeam().data ?? []).filter((p) => p.active && (p.is_staff || p.is_owner));
  const [staff, setStaff] = useState(me.id);
  const [asking, setAsking] = useState(false);
  const use = useOfferChange(async (i: ClientItem) => must(await supabase.rpc('use_offer', { p_item: i.id, p_staff: staff })));
  const undo = useOfferChange(async (id: string) => must(await supabase.rpc('undo_offer_use', { p_use: id })));
  const cancel = useOfferChange(async () => must(await supabase.rpc('cancel_client_offer', { p_id: client.id })), onClose);
  const [amount, setAmount] = useState<number | null>(null);
  const pay = useOfferChange(async () => must(await supabase.rpc('pay_offer', { p_id: client.id, p_amount: amount })), () => setAmount(null));
  const unpay = useOfferChange(async (id: string) => must(await supabase.rpc('undo_offer_payment', { p_payment: id })));
  const canPay = client.state !== 'cancelled' && (client.due == null || client.due > 0);
  const canUse = client.state === 'going' || (client.state === 'expired' && me.is_owner);
  const busy = use.isPending || undo.isPending || pay.isPending || unpay.isPending;
  const moneyError = pay.error ?? unpay.error;
  const error = use.error ?? undo.error;

  if (asking) {
    return <Confirm open onClose={() => setAsking(false)} title={t('offer_remove_confirm', { name: client.name })} body={cancel.error ? <ErrorBox error={cancel.error} /> : t('offer_remove_body')}
      confirmLabel={t('offer_remove')} danger busy={cancel.isPending} onConfirm={() => cancel.mutate(undefined)} />;
  }
  return (
    <Sheet open onClose={onClose} title={client.name}>
      <div className="stack">
        <p className="muted small num">
          {[offer.name, client.price == null ? null : formatINR(client.price), t('offer_joined', { date: formatDate(client.joined_on, lang) }),
            client.valid_till && t('offer_till', { date: formatDate(client.valid_till, lang) }), client.phone ?? `•••${client.phone_end}`].filter(Boolean).join(' · ')}
        </p>
        {client.details && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{client.details}</p>}
        {canUse && (
          <Field label={t('offer_done_by')} htmlFor="c-s">
            <select id="c-s" className="select" value={staff} onChange={(e) => setStaff(e.target.value)}>
              {team.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
            </select>
          </Field>
        )}
        {error && <ErrorBox error={error} />}
        <div className="list">
          {client.items.map((i) => (
            <div key={i.id} className="list-item" style={{ alignItems: 'flex-start' }}>
              <span className="grow">
                <span className="title" style={{ display: 'block' }}>{nameOf(i, lang)}</span>
                <span className="sub num" style={{ display: 'block' }}>{t('offer_done_of', { done: i.used, all: i.qty })} · {t('offer_left', { n: i.qty - i.used })}</span>
                {i.uses.map((u) => (
                  <span key={u.id} className="sub row" style={{ gap: 4 }}>
                    <span className="grow">{formatDate(u.done_on, lang)} · {u.staff}</span>
                    {client.state !== 'cancelled' && (me.is_owner || u.done_on === todayIST()) && (
                      <button className="icon-btn icon-btn-sm" disabled={busy} aria-label={`${t('undo')}: ${nameOf(i, lang)}, ${formatDate(u.done_on, lang)}`} onClick={() => undo.mutate(u.id)}><Undo2 /></button>
                    )}
                  </span>
                ))}
              </span>
              {canUse && i.used < i.qty && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => use.mutate(i)}><Check /> {t('offer_mark')}</button>}
            </div>
          ))}
        </div>
        {(canPay || client.payments.length > 0) && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row-between"><strong>{t('offer_payments')}</strong>
              {me.is_owner && <span className="num">{client.price ? t('offer_paid_of', { paid: formatINR(client.paid ?? 0), price: formatINR(client.price) }) : formatINR(client.paid ?? 0)}</span>}</div>
            {client.payments.map((p) => (
              <div key={p.id} className="row muted small num">
                <span className="grow">{formatDate(p.paid_on, lang)} · {formatINR(p.amount)}</span>
                {client.state !== 'cancelled' && (
                  <button className="icon-btn icon-btn-sm" disabled={busy} aria-label={`${t('undo')}: ${formatINR(p.amount)}, ${formatDate(p.paid_on, lang)}`} onClick={() => unpay.mutate(p.id)}><Undo2 /></button>
                )}
              </div>
            ))}
            {canPay && (
              <Field label={client.due ? t('offer_due', { due: formatINR(client.due) }) : t('offer_note_payment')} htmlFor="c-m" hint={t('offer_money_note')}>
                <div className="row">
                  <div className="grow"><MoneyInput id="c-m" value={amount} onChange={setAmount} /></div>
                  <button className="btn btn-secondary" disabled={!amount || busy} aria-busy={pay.isPending} onClick={() => pay.mutate(undefined)}><Plus /> {t('offer_note_payment')}</button>
                </div>
              </Field>
            )}
            {moneyError && <ErrorBox error={moneyError} />}
          </div>
        )}
        {me.is_owner && client.state !== 'cancelled' && <button className="btn btn-danger btn-block" onClick={() => setAsking(true)}>{t('offer_remove')}</button>}
      </div>
    </Sheet>
  );
}
