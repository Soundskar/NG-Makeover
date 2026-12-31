import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, Pencil, Phone } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTeamNames } from '../../auth/auth';
import { ErrorBox, Field, Money, Sheet, useToast } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { formatClock } from '../../lib/dates';
import { formatINR } from '../../lib/money';
import { must, supabase } from '../../lib/supabase';
import type { VisitWithLines } from '../../lib/types';
import { formatPhone } from '../../lib/whatsapp';
import { doneBy, payModeLabel } from './data';

/** One bill, with buttons to correct or cancel it. Without `money` it shows no amounts: that is how employees see it. */
export function VisitCard({ v, showCreator, money }: {
  v: VisitWithLines; showCreator?: boolean; money: boolean;
}) {
  const { t, lang } = useI18n();
  const nameOf = useTeamNames();
  const [cancelOpen, setCancelOpen] = useState(false);
  const lines = [...v.visit_lines].sort((a, b) => a.sort - b.sort);

  return (
    <article className="card stack" style={{ gap: 8, opacity: v.voided ? 0.6 : 1 }}>
      <div className="row-between" style={{ alignItems: 'flex-start' }}>
        <div className="stack grow" style={{ gap: 0 }}>
          <span className="muted small num">{formatClock(v.created_at, lang)}{showCreator ? ` · ${t('entered_by', { name: nameOf(v.created_by) })}` : ''}</span>
          {v.client_name && <span style={{ fontWeight: 650 }}>{v.client_name}</span>}
          {v.client_phone && (
            <span className="muted small num" style={{ whiteSpace: 'nowrap' }}>
              <Phone size={14} style={{ verticalAlign: '-2px' }} /> {formatPhone(v.client_phone)}
            </span>
          )}
        </div>
        {money && (
          <div className="stack" style={{ gap: 0, alignItems: 'flex-end', textAlign: 'right', maxWidth: '45%' }}>
            <Money n={v.total} className="title" />
            <span className="muted small">{payModeLabel(v, t)}</span>
          </div>
        )}
      </div>
      <ul className="stack" style={{ gap: 4, listStyle: 'none' }}>
        {lines.map((l) => (
          <li key={l.id} className="row-between small">
            <span className="grow">
              {l.service_name}
              <span className="muted"> · {doneBy(l).map(nameOf).join(' + ')}</span>
            </span>
            {money && (
              <span className="num" style={{ textAlign: 'right' }}>
                {l.price < l.list_price && <s className="muted" style={{ marginRight: 6 }}>{formatINR(l.list_price)}</s>}
                {formatINR(l.price)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {money && (v.discount > 0 || v.paid_udhaar > 0) && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {v.discount > 0 && (
            <span className="badge badge-success">
              {t('entry_discount_badge', { amount: formatINR(v.discount) })}{v.discount_reason && v.discount_reason !== 'other' ? ` · ${t(`discount_reason_${v.discount_reason}`)}` : v.discount_note ? ` · ${v.discount_note}` : ''}
            </span>
          )}
          {v.paid_udhaar > 0 && <span className="badge badge-warning">{t('entry_udhaar_badge', { amount: formatINR(v.paid_udhaar) })}</span>}
        </div>
      )}
      {v.visit_edits?.map((e) => (
        <p key={e.id} className="muted small">
          {t('entry_edited', { name: e.edited_by ? nameOf(e.edited_by) : '?', time: formatClock(e.edited_at, lang) })}<br />
          {t('entry_edited_before', { bill: e.before })}
        </p>
      ))}
      {v.voided ? (
        <span className="badge badge-danger" style={{ alignSelf: 'flex-start' }}>
          {t('entry_cancelled')}{v.void_reason ? `: ${v.void_reason}` : ''}
        </span>
      ) : (
        <div className="row" style={{ gap: 8 }}>
          <Link to={`/salon/new?edit=${v.id}`} className="btn btn-sm btn-secondary"><Pencil /> {t('entry_edit')}</Link>
          <button className="btn btn-sm btn-danger" onClick={() => setCancelOpen(true)}><Ban /> {t('entry_cancel')}</button>
        </div>
      )}
      {cancelOpen && <CancelSheet visitId={v.id} onClose={() => setCancelOpen(false)} />}
    </article>
  );
}

function CancelSheet({ visitId, onClose }: { visitId: string; onClose: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: async () => must(await supabase.rpc('void_visit', { p_id: visitId, p_reason: reason })),
    onSuccess: () => {
      for (const k of ['visits', 'work', 'udhaar']) qc.invalidateQueries({ queryKey: [k] });
      toast({ kind: 'info', text: t('entry_cancelled') });
      onClose();
    },
  });
  return (
    <Sheet open onClose={onClose} title={t('entry_cancel')}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label={t('entry_cancel_reason')} htmlFor="cr">
          <input id="cr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus />
        </Field>
        {m.error && <ErrorBox error={m.error} />}
        <button className="btn btn-danger btn-lg btn-block" disabled={!reason.trim() || m.isPending} aria-busy={m.isPending}>
          <Ban /> {t('entry_cancel')}
        </button>
      </form>
    </Sheet>
  );
}
