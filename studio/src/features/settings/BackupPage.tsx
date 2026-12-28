import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HardDriveDownload, ShieldCheck } from 'lucide-react';
import { ErrorBox, Loaded, Page, TopBar, useToast } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { formatDate, formatDateTime } from '../../lib/dates';
import { useSettings } from '../students/data';
import { saveBackup } from './backup';
import { serverCopy } from './serverCopy';

export default function BackupPage() {
  const { t, lang } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const settings = useSettings();

  const copy = useQuery({ queryKey: ['server-copy'], queryFn: serverCopy });

  const backup = useMutation({
    mutationFn: saveBackup,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast({ kind: 'success', text: t('backup_done') });
    },
  });

  return (
    <>
      <TopBar title={t('backup_title')} back="/more" />
      <Page>
        <div className="notice notice-info"><ShieldCheck /><span>{t('backup_explain')}</span></div>
        {copy.data && <p className="muted">{t('backup_auto', { date: formatDate(copy.data.last, lang) })}</p>}
        <Loaded q={settings}>
          {({ settings: s }) => (
            <p className="muted">
              {s.last_backup_at ? t('backup_last', { when: formatDateTime(s.last_backup_at, lang) }) : t('alert_backup_never')}
            </p>
          )}
        </Loaded>
        {backup.error && <ErrorBox error={backup.error} />}
        <button className="btn btn-primary btn-lg btn-block" disabled={backup.isPending} aria-busy={backup.isPending} onClick={() => backup.mutate()}>
          <HardDriveDownload /> {backup.isPending ? t('backup_working') : t('backup_now')}
        </button>
        <p className="muted small">{t('backup_where')}</p>
      </Page>
    </>
  );
}
