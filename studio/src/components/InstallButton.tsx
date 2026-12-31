import { Download } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/i18n';
import { install, useInstallVisible } from '../lib/install';
import { Sheet, SheetCloseButton } from './ui';

export function InstallButton() {
  const { t } = useI18n();
  const visible = useInstallVisible();
  const [steps, setSteps] = useState(false);
  if (!visible) return null;
  return (
    <>
      <button type="button" className="btn btn-secondary btn-block" onClick={async () => { if (!(await install())) setSteps(true); }}>
        <Download /> {t('install_app')}
      </button>
      <Sheet open={steps} onClose={() => setSteps(false)} title={t('install_app')}>
        <div className="stack">
          <ol className="stack" style={{ margin: 0, paddingLeft: 22, gap: 10 }}>
            <li>{t('install_step1')}</li>
            <li>{t('install_step2')}</li>
            <li>{t('install_step3')}</li>
          </ol>
          <p className="muted small">{t('install_already')}</p>
          <SheetCloseButton label={t('close')} />
        </div>
      </Sheet>
    </>
  );
}
