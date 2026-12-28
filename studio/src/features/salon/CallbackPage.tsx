import { Heart } from 'lucide-react';
import { Empty, Loaded, Page, TopBar } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { DueClients, useClientsDue } from './DueClients';

/** Owner: clients due for a service again, with a friendly reminder ready to send. */
export default function CallbackPage() {
  const { t } = useI18n();
  const due = useClientsDue();
  return (
    <>
      <TopBar title={t('callback_title')} back="/salon" />
      <Page>
        <Loaded q={due} skeleton="cards">
          {(rows) => (rows.length === 0
            ? <Empty icon={<Heart />} title={t('callback_none')} sub={t('callback_none_sub')} />
            : <DueClients rows={rows} />)}
        </Loaded>
        <p className="muted small center">{t('callback_how')}</p>
      </Page>
    </>
  );
}
