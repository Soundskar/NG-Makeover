import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, CreditCard, FileSpreadsheet, Pencil, Plus, RefreshCw, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useMe } from '../../auth/auth';
import { CheckRow, Confirm, Empty, ErrorBox, Field, Loaded, MoneyInput, Page, PhoneInput, SearchInput, Sheet, TopBar, useToast } from '../../components/ui';
import { errorText, useI18n, type TFn } from '../../i18n/i18n';
import { addDays, formatDate, todayIST } from '../../lib/dates';
import { downloadWorkbook } from '../../lib/export';
import { formatINR } from '../../lib/money';
import { must, supabase } from '../../lib/supabase';
import { normalizePhone } from '../../lib/whatsapp';
import { isCurrent, memberRows, useMemberships, type CardType, type Member } from './data';

/** The kinds of membership card, who holds each, and whose is about to end. */
export default function MembershipsPage() {
  const me = useMe();
  const { t, lang } = useI18n();
  const toast = useToast();
  const cards = useMemberships();
  const [search, setSearch] = useState('');
  const [ended, setEnded] = useState(false);
  const [editing, setEditing] = useState<CardType | 'new' | null>(null);
  const [giving, setGiving] = useState<{ card: CardType; renew?: Member } | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const soon = addDays(todayIST(), 30);

  const excel = useMutation({
    mutationFn: () => downloadWorkbook(`memberships-${todayIST()}.xlsx`, [{ name: 'Members', rows: memberRows(cards.data ?? []) }]),
    onError: (e) => toast({ kind: 'error', text: errorText(e, t) }),
  });
  const words = search.trim().toLowerCase();
  const digits = words.replace(/\D/g, '');
  const matches = (m: Member) => !words || m.name.toLowerCase().includes(words) || m.card_no.toLowerCase().includes(words)
    || (digits.length > 2 && (m.phone ?? m.phone_end).includes(digits));
  const current = cards.data?.flatMap((c) => c.members.map((m) => ({ card: c, member: m }))).find((x) => x.member.id === opened);

  return (
    <>
      <TopBar title={t('cards_title')} back={me.is_owner ? '/salon' : undefined} />
      <Page>
        <Loaded q={cards} skeleton="cards">
          {(all) => {
            const shown = all.filter((c) => ended || c.active || c.members.some(isCurrent));
            const anyone = all.some((c) => c.members.length > 0);
            return (
              <>
                {anyone && <SearchInput value={search} onChange={setSearch} placeholder={t('cards_search')} />}
                {shown.length === 0 && <Empty icon={<CreditCard />} title={t('cards_none')} sub={me.is_owner ? t('cards_none_sub') : undefined} />}
                {shown.map((c) => {
                  const members = c.members.filter((m) => (ended || isCurrent(m)) && matches(m));
                  if (words && !members.length) return null;
                  return (
                    <section key={c.id} className="card stack">
                      <div className="row-between" style={{ alignItems: 'flex-start' }}>
                        <div className="grow">
                          <h2 className="card-title">{c.name}</h2>
                          <div className="muted small num">
                            {[formatINR(c.price), c.valid_days ? t('card_days_n', { n: c.valid_days }) : t('card_no_end'), c.active ? null : t('card_stopped')].filter(Boolean).join(' · ')}
                          </div>
                          <Gives card={c} t={t} />
                        </div>
                        {me.is_owner && <button className="icon-btn icon-btn-sm" aria-label={`${t('card_edit')}: ${c.name}`} onClick={() => setEditing(c)}><Pencil /></button>}
                      </div>
                      {members.length > 0 ? (
                        <div className="list">
                          {members.map((m) => {
                            const ending = m.state === 'active' && !m.renewed && m.ends_on !== null && m.ends_on <= soon;
                            return (
                              <button key={m.id} className="list-item" onClick={() => setOpened(m.id)}>
                                <span className="grow">
                                  <span className="title" style={{ display: 'block' }}>{m.name}</span>
                                  <span className="sub num" style={{ display: 'block' }}>
                                    {m.card_no}{m.state === 'upcoming' ? ` · ${t('card_from', { date: formatDate(m.starts_on, lang) })}` : m.ends_on ? ` · ${t('offer_till', { date: formatDate(m.ends_on, lang) })}` : ''}
                                  </span>
                                </span>
                                <span className={`badge ${ending ? 'badge-warning' : m.state === 'active' ? 'badge-primary' : 'badge-neutral'}`}>
                                  {ending ? t('card_ending') : m.state === 'expired' && m.renewed ? t('card_renewed') : t(`card_${m.state}`)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : <p className="muted small">{t('card_no_members')}</p>}
                      {c.active && <button className="btn btn-secondary btn-block" onClick={() => setGiving({ card: c })}><UserPlus /> {t('card_give')}</button>}
                    </section>
                  );
                })}
                {me.is_owner && <button className="btn btn-primary btn-block" onClick={() => setEditing('new')}><Plus /> {t('card_new')}</button>}
                {(ended || all.some((c) => (!c.active && !c.members.some(isCurrent)) || c.members.some((m) => !isCurrent(m))))
                  && <CheckRow checked={ended} onChange={setEnded} label={t('cards_show_old')} />}
                {me.is_owner && anyone && (
                  <button className="btn btn-secondary btn-block" disabled={excel.isPending} aria-busy={excel.isPending} onClick={() => excel.mutate()}>
                    <FileSpreadsheet /> {t('offers_excel')}
                  </button>
                )}
              </>
            );
          }}
        </Loaded>
        {editing && <CardSheet card={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
        {giving && <GiveSheet card={giving.card} renew={giving.renew} cards={(cards.data ?? []).filter((c) => c.active)} onClose={() => setGiving(null)} />}
        {current && <MemberSheet card={current.card} member={current.member} onClose={() => setOpened(null)}
          onRenew={me.is_owner && (cards.data ?? []).some((c) => c.active) ? () => { setOpened(null); setGiving({ card: current.card.active ? current.card : cards.data!.find((c) => c.active)!, renew: current.member }); } : undefined} />}
      </Page>
    </>
  );
}

function Gives({ card, t }: { card: { discount_percent: number | null; benefits: string | null }; t: TFn }) {
  return (
    <>
      {card.discount_percent != null && <div className="small">{t('card_off', { n: card.discount_percent })}</div>}
      {card.benefits && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{card.benefits}</p>}
    </>
  );
}

function useCardChange(run: () => PromiseLike<unknown>, then: () => void) {
  const qc = useQueryClient();
  const { t } = useI18n();
  const toast = useToast();
  return useMutation({
    mutationFn: async () => { await run(); },
    onSuccess: () => {
      for (const k of ['memberships', 'clients', 'client']) void qc.invalidateQueries({ queryKey: [k] });
      toast({ kind: 'success', text: t('saved') });
      then();
    },
  });
}

/** Owner: make or change a kind of card. */
function CardSheet({ card, onClose }: { card: CardType | null; onClose: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(card?.name ?? '');
  const [price, setPrice] = useState<number | null>(card?.price ?? null);
  const [days, setDays] = useState(card ? String(card.valid_days ?? '') : '365');
  const [off, setOff] = useState(String(card?.discount_percent ?? ''));
  const [benefits, setBenefits] = useState(card?.benefits ?? '');
  const [active, setActive] = useState(card?.active ?? true);
  const save = useCardChange(async () => must(await supabase.rpc('save_card_type', {
    p: { id: card?.id ?? null, name, price, valid_days: days ? Number(days) : null, discount_percent: off ? Number(off) : null, benefits, active },
  })), onClose);
  const bad = Number(days) > 3650 || days === '0' || Number(off) > 100 || off === '0';
  return (
    <Sheet open onClose={onClose} title={card ? t('card_edit') : t('card_new')}>
      <div className="stack">
        <Field label={t('card_name')} htmlFor="m-n" hint={t('card_name_hint')}><input id="m-n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('offer_price')} htmlFor="m-p"><MoneyInput id="m-p" value={price} onChange={setPrice} /></Field>
        <Field label={t('card_days')} htmlFor="m-d" hint={t('card_days_hint')}>
          <input id="m-d" className="input num" inputMode="numeric" maxLength={4} value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label={`${t('card_discount')} (${t('optional')})`} htmlFor="m-o">
          <input id="m-o" className="input num" inputMode="numeric" maxLength={3} value={off} onChange={(e) => setOff(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label={`${t('card_benefits')} (${t('optional')})`} htmlFor="m-b" hint={t('card_benefits_hint')}>
          <textarea id="m-b" className="input" rows={3} maxLength={1000} value={benefits} onChange={(e) => setBenefits(e.target.value)} />
        </Field>
        {card && <CheckRow checked={active} onChange={setActive} label={t('card_giving')} sub={t('card_giving_sub')} />}
        {save.error && <ErrorBox error={save.error} />}
        <button className="btn btn-primary btn-lg btn-block" disabled={!name.trim() || price == null || bad || save.isPending} aria-busy={save.isPending}
          onClick={() => save.mutate()}><Check /> {t('save')}</button>
      </div>
    </Sheet>
  );
}

function GiveSheet({ card, renew, cards, onClose }: { card: CardType; renew?: Member; cards: CardType[]; onClose: () => void }) {
  const me = useMe();
  const { t, lang } = useI18n();
  const [type, setType] = useState(card);
  const [phone, setPhone] = useState(renew?.phone ?? '');
  const [name, setName] = useState(renew?.name ?? '');
  const [price, setPrice] = useState<number | null>(card.price);
  const [no, setNo] = useState('');
  const ten = normalizePhone(phone);
  // Known client: fill in her name from the phone number.
  useEffect(() => {
    if (!ten || renew) return;
    let live = true;
    void supabase.rpc('client_name_for_phone', { p_phone: ten }).then(({ data }) => {
      if (live && typeof data === 'string' && data) setName((n) => n || data);
    });
    return () => { live = false; };
  }, [ten, renew]);
  const give = useCardChange(async () => must(await supabase.rpc('give_membership', {
    p_type: type.id, p_phone: ten, p_name: name, p_price: price, p_card_no: no || null, p_renew: !!renew,
  })), onClose);
  return (
    <Sheet open onClose={onClose} title={renew ? t('card_renew') : card.name}>
      <div className="stack">
        {renew ? (
          <>
            <p className="num"><strong>{renew.name}</strong> · {renew.card_no}</p>
            {renew.state === 'active' && renew.ends_on && <p className="muted small">{t('card_renew_note', { date: formatDate(addDays(renew.ends_on, 1), lang) })}</p>}
            <Field label={t('card_which')} htmlFor="g-t">
              <select id="g-t" className="select" value={type.id} onChange={(e) => { const c = cards.find((x) => x.id === e.target.value)!; setType(c); setPrice(c.price); }}>
                {cards.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          </>
        ) : (
          <>
            <Field label={t('phone')} htmlFor="g-p"><PhoneInput id="g-p" value={phone} onChange={setPhone} /></Field>
            <Field label={t('full_name')} htmlFor="g-n"><input id="g-n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label={`${t('card_number')} (${t('optional')})`} htmlFor="g-c" hint={t('card_number_hint')}>
              <input id="g-c" className="input" maxLength={30} value={no} onChange={(e) => setNo(e.target.value)} />
            </Field>
          </>
        )}
        {me.is_owner && <Field label={t('offer_price')} htmlFor="g-r"><MoneyInput id="g-r" value={price} onChange={setPrice} /></Field>}
        <p className="muted small">{t('card_money_note')}</p>
        {give.error && <ErrorBox error={give.error} />}
        <button className="btn btn-primary btn-lg btn-block" disabled={!ten || !name.trim() || price == null || give.isPending} aria-busy={give.isPending}
          onClick={() => give.mutate()}>{renew ? <RefreshCw /> : <UserPlus />} {renew ? t('card_renew') : t('card_give')}</button>
      </div>
    </Sheet>
  );
}

function MemberSheet({ card, member, onClose, onRenew }: { card: CardType; member: Member; onClose: () => void; onRenew?: () => void }) {
  const me = useMe();
  const { t, lang } = useI18n();
  const [asking, setAsking] = useState(false);
  const cancel = useCardChange(async () => must(await supabase.rpc('cancel_membership', { p_id: member.id })), onClose);
  if (asking) {
    return <Confirm open onClose={() => setAsking(false)} title={t('card_cancel_confirm', { name: member.name })} body={cancel.error ? <ErrorBox error={cancel.error} /> : t('card_cancel_body')}
      confirmLabel={t('card_cancel')} danger busy={cancel.isPending} onConfirm={() => cancel.mutate()} />;
  }
  return (
    <Sheet open onClose={onClose} title={member.name}>
      <div className="stack">
        <div>
          <strong className="num">{card.name} · {member.card_no}</strong>
          <p className="muted small num">
            {[formatINR(member.price), t('card_from', { date: formatDate(member.starts_on, lang) }), member.ends_on ? t('offer_till', { date: formatDate(member.ends_on, lang) }) : t('card_no_end'),
              member.phone ?? `•••${member.phone_end}`].join(' · ')}
          </p>
          <Gives card={member} t={t} />
        </div>
        {onRenew && !member.renewed && member.ends_on && (member.state === 'active' || member.state === 'expired')
          && <button className="btn btn-primary btn-block" onClick={onRenew}><RefreshCw /> {t('card_renew')}</button>}
        {me.is_owner && (member.state === 'active' || member.state === 'upcoming') && <button className="btn btn-danger btn-block" onClick={() => setAsking(true)}>{t('card_cancel')}</button>}
      </div>
    </Sheet>
  );
}
