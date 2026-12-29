import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';

// The salon's ready-made videos, one a day, named by day: 2026-12-30.mp4.

const files = () => supabase.storage.from('videos');

/** The days that have a video, newest first. */
export function videoDays(names: string[]): string[] {
  return names.filter((n) => /^\d{4}-\d\d-\d\d\.mp4$/.test(n)).map((n) => n.slice(0, 10)).sort().reverse();
}

export function useVideoDays() {
  return useQuery({
    queryKey: ['videos'],
    queryFn: async () => {
      const { data, error } = await files().list('', { limit: 100, sortBy: { column: 'name', order: 'desc' } });
      if (error) throw error;
      return videoDays(data.map((f) => f.name));
    },
  });
}

export interface Video { watch: string; download: string; caption: string }

export function useVideo(day: string | undefined) {
  return useQuery({
    queryKey: ['videos', day],
    enabled: Boolean(day),
    // The addresses work for six hours.
    staleTime: 3 * 3_600_000,
    queryFn: async (): Promise<Video> => {
      const [watch, download, words] = await Promise.all([
        files().createSignedUrl(`${day}.mp4`, 6 * 3600),
        files().createSignedUrl(`${day}.mp4`, 6 * 3600, { download: `salon-video-${day}.mp4` }),
        files().download(`${day}.txt`),
      ]);
      if (watch.error) throw watch.error;
      if (download.error) throw download.error;
      // A video without a caption is fine.
      return { watch: watch.data.signedUrl, download: download.data.signedUrl, caption: words.data ? (await words.data.text()).trim() : '' };
    },
  });
}
