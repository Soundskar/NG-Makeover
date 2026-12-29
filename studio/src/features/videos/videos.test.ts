import { describe, expect, it } from 'vitest';
import { realDay, tooOld } from '../../../supabase/functions/daily-video/names';
import { videoDays } from './data';

describe('the video of the day', () => {
  it('lists days with a video, newest first, and ignores other files', () => {
    expect(videoDays(['2026-12-29.mp4', '2026-12-30.txt', '2026-12-30.mp4', 'x.mp4', '2026-12-28.txt'])).toEqual(['2026-12-30', '2026-12-29']);
  });
  it('only takes a real day, so no other file can be written', () => {
    expect(realDay('2026-12-30')).toBe('2026-12-30');
    for (const bad of ['2026-02-30', '../backups/x', '2026-12-30/../x', '', null, 20261230]) expect(realDay(bad)).toBeNull();
  });
  it('keeps the newest days, and removes a video with its caption', () => {
    const names = ['2026-12-01.mp4', '2026-12-01.txt', '2026-12-02.mp4', '2026-12-03.mp4', 'note.txt'];
    expect(tooOld(names, 2)).toEqual(['2026-12-01.mp4', '2026-12-01.txt']);
    expect(tooOld(names, 5)).toEqual([]);
  });
});
