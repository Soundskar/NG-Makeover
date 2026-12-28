import type { TFn } from '../../i18n/i18n';
import { daysBetween, type ISODate, type Lang } from '../../lib/dates';
import { nameOf, type Named } from '../../lib/types';

/** A service whose gap has passed. own_gap: the gap is this client's own habit, not the usual one. */
export interface DueService extends Named { done_on: ISODate; due_on: ISODate; days: number; own_gap: boolean }

export interface DueClient {
  client_phone: string;
  client_name: string | null;
  last_visit: ISODate;
  last_services: string;
  visit_count: number;
  due_on: ISODate;
  last_reminded: ISODate | null;
  /** What she is due for, longest waiting first. */
  due: DueService[];
}

/** A menu name as one would say it: "Threading · Eyebrows" is "Eyebrows threading". */
export function spokenName(s: Named, lang: Lang): string {
  const [what, part] = nameOf(s, lang).replace(/\s*\(.*?\)/g, '').split(' · ');
  return part ? `${part} ${what!.toLowerCase()}` : what!;
}

/** The reminder. It counts from the service that was done most recently, so it never overstates the wait. */
export function dueMessage(o: { t: TFn; lang: Lang; studio: string; client: Pick<DueClient, 'client_name' | 'due'>; today: ISODate }): string {
  const { t, lang, client, today } = o;
  const names = client.due.map((d) => spokenName(d, lang));
  const last = names.pop()!;
  return t('due_msg', {
    name: (client.client_name ?? '').trim().split(/\s+/)[0] ?? '', studio: o.studio,
    service: names.length ? `${names.join(', ')} ${t('and')} ${last}` : last,
    n: Math.min(...client.due.map((d) => daysBetween(d.done_on, today))),
  }).replace(/ +([!,])/g, '$1');
}
