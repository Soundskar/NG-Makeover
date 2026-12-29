import { ChevronRight, CircleHelp, Clock, GraduationCap, HardDriveDownload, History, IndianRupee, MessagesSquare, ListChecks, Mic, Scissors, Store, UserRound, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Page, TopBar } from '../../components/ui';
import { useI18n, type TKey } from '../../i18n/i18n';

interface Item { to: string; label: TKey; icon: ReactNode }

// Everything about the salon lives on the Salon tab. Daily tools first; settings that are opened once in a while after them.
const groups: { title: TKey; items: Item[] }[] = [
  {
    title: 'more_daily',
    items: [
      { to: '/voice', label: 'voice_title', icon: <Mic /> },
      { to: '/enquiries', label: 'enq_title', icon: <MessagesSquare /> },
      { to: '/fees', label: 'followup_title', icon: <IndianRupee /> },
      { to: '/classes', label: 'classes_title', icon: <ListChecks /> },
      { to: '/help', label: 'help_title', icon: <CircleHelp /> },
    ],
  },
  {
    title: 'more_setup',
    items: [
      { to: '/more/catalog', label: 'catalog_title', icon: <Scissors /> },
      { to: '/more/courses', label: 'courses_title', icon: <GraduationCap /> },
      { to: '/more/team', label: 'team_title', icon: <Users /> },
      { to: '/more/slots', label: 'slots_title', icon: <Clock /> },
      { to: '/more/studio', label: 'studio_title', icon: <Store /> },
    ],
  },
  {
    title: 'more_records',
    items: [
      { to: '/more/backup', label: 'backup_title', icon: <HardDriveDownload /> },
      { to: '/more/history', label: 'history_title', icon: <History /> },
      { to: '/account', label: 'account_title', icon: <UserRound /> },
    ],
  },
];

export default function MorePage() {
  const { t } = useI18n();
  return (
    <>
      <TopBar title={t('nav_more')} />
      <Page>
        {groups.map((g) => (
          <section key={g.title} className="stack" style={{ gap: 8 }}>
            <h2 className="section-title">{t(g.title)}</h2>
            <div className="list">
              {g.items.map((i) => (
                <Link key={i.to} to={i.to} className="list-item">
                  <span className="row-icon">{i.icon}</span>
                  <span className="grow title">{t(i.label)}</span>
                  <ChevronRight className="chev" />
                </Link>
              ))}
            </div>
          </section>
        ))}
      </Page>
    </>
  );
}
