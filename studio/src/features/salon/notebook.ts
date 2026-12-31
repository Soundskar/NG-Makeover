import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Item } from '../../../supabase/functions/read-notebook/compare';
import { callFunction } from '../../lib/functions';

export type { Diff, Item } from '../../../supabase/functions/read-notebook/compare';
export interface NotebookPage {
  id: string; status: 'waiting' | 'read'; rows: number; page_day: string | null;
  taken_by: string; taken_at: string; can_retry: boolean;
  /** The same page as a newer photo, so it isn't counted again. */
  repeat?: boolean;
}
export interface NotebookDay { pages: NotebookPage[]; checked: boolean; items: Item[] }

export const notebookDay = (day: string) => callFunction<NotebookDay>('read-notebook', { action: 'day', day });
export const notebookPhoto = async (page: string) => (await callFunction<{ url: string }>('read-notebook', { action: 'photo', page })).url;

/** Employees: how many photos of today's page this person has sent. The check itself is the owner's. */
export const useSentPages = (day: string) => useQuery({
  queryKey: ['notebook-sent', day], queryFn: () => callFunction<{ sent: number }>('read-notebook', { action: 'day', day }),
});
export function useSendPage(day: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => callFunction<{ sent: number }>('read-notebook', { action: 'add', day, photo: await smallJpeg(file) }),
    onSuccess: (d) => qc.setQueryData(['notebook-sent', day], d),
  });
}

/** Bills may have been fixed since, so it is compared afresh each time the page opens. */
export const useNotebook = (day: string) => useQuery({ queryKey: ['notebook', day], queryFn: () => notebookDay(day), staleTime: 0 });

export function useNotebookChange(day: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: { file: File } | { read: string } | { remove: string }) =>
      callFunction<NotebookDay>('read-notebook',
        'file' in c ? { action: 'add', day, photo: await smallJpeg(c.file) }
          : 'read' in c ? { action: 'read', page: c.read } : { action: 'remove', page: c.remove }),
    onSuccess: (d) => qc.setQueryData(['notebook', day], d),
    // The photo is saved before it is read, so it may be there even after an error.
    onError: () => qc.invalidateQueries({ queryKey: ['notebook', day] }),
  });
}

/** Phone photos are many MB; this keeps the writing sharp and the upload quick. */
async function smallJpeg(file: File): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error('That photo could not be used. Please take it again.'); });
  const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1]!;
}
