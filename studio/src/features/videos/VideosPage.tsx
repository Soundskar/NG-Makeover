import { Copy, Download, Film } from 'lucide-react';
import { useState } from 'react';
import { Empty, ErrorBox, Page, Skeleton, TopBar } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { formatDate, todayIST } from '../../lib/dates';
import { useVideo, useVideoDays, type Video } from './data';

/** An iPhone keeps a video in Photos only through its share sheet. */
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function Save({ day, video }: { day: string; video: Video }) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!iPhone) return <a className="btn btn-primary btn-block" href={video.download} download><Download /> {t('video_download')}</a>;

  const save = async () => {
    setBusy(true); setFailed(false);
    try {
      let f = file;
      if (!f) {
        const r = await fetch(video.watch);
        if (!r.ok) throw new Error('No video');
        f = new File([await r.blob()], `salon-video-${day}.mp4`, { type: 'video/mp4' });
        setFile(f);
      }
      await navigator.share({ files: [f] });
    } catch (e) {
      const name = (e as Error).name;
      // Closed the sheet, or the fetch took so long that the iPhone wants a fresh tap: the button then says so.
      if (name !== 'AbortError' && name !== 'NotAllowedError') setFailed(true);
    } finally { setBusy(false); }
  };
  return (
    <>
      <button className="btn btn-primary btn-block" disabled={busy} onClick={() => void save()}>
        <Download /> {busy ? t('video_wait') : file ? t('video_ready') : t('video_download')}
      </button>
      <p className="muted small">{failed ? t('err_generic') : t('video_iphone')}</p>
    </>
  );
}

/** Owner: the salon's video of the day, to watch, download and post. */
export default function VideosPage() {
  const { t, lang } = useI18n();
  const days = useVideoDays();
  const [picked, setPicked] = useState<string>();
  const [copied, setCopied] = useState(false);
  const day = picked ?? days.data?.[0];
  const video = useVideo(day);
  const today = todayIST();
  const name = (d: string) => (d === today ? t('video_today') : formatDate(d, lang, false));

  const copy = async (words: string) => {
    try { await navigator.clipboard.writeText(words); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* she can still select it */ }
  };

  return (
    <>
      <TopBar title={t('video_title')} back="/" />
      <Page>
        {days.isPending ? <Skeleton variant="cards" rows={2} />
          : days.error ? <ErrorBox error={days.error} retry={() => void days.refetch()} />
            : !day ? <Empty icon={<Film />} title={t('video_none')} /> : (
              <>
                {days.data![0] !== today && <p className="muted">{t('video_not_yet')}</p>}
                <section className="card stack">
                  <h2 className="section-title">{name(day)}</h2>
                  {video.isPending ? <Skeleton variant="cards" rows={1} />
                    : video.error ? <ErrorBox error={video.error} retry={() => void video.refetch()} /> : (
                      <>
                        <video key={video.data!.watch} className="day-video" src={`${video.data!.watch}#t=0.5`} controls playsInline preload="metadata" />
                        <Save key={day} day={day} video={video.data!} />
                        {video.data!.caption && (
                          <>
                            <p style={{ whiteSpace: 'pre-line', userSelect: 'text' }}>{video.data!.caption}</p>
                            <button className="btn btn-secondary btn-block" onClick={() => void copy(video.data!.caption)}>
                              <Copy /> {copied ? t('video_copied') : t('video_copy')}
                            </button>
                          </>
                        )}
                        <p className="muted small">{t('video_label')}</p>
                      </>
                    )}
                </section>
                {days.data!.length > 1 && (
                  <section className="stack" style={{ gap: 8 }}>
                    <h2 className="section-title">{t('video_others')}</h2>
                    <div className="list">
                      {days.data!.filter((d) => d !== day).map((d) => (
                        <button key={d} className="list-item" onClick={() => { setPicked(d); setCopied(false); window.scrollTo(0, 0); }}>
                          <span className="row-icon"><Film /></span><span className="grow title">{name(d)}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
      </Page>
    </>
  );
}
