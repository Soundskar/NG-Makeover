import { callFunction } from '../../lib/functions';

/** Adds or changes a person. Also used by the voice assistant. */
export const manage = (body: Record<string, unknown>): Promise<unknown> => callFunction('manage-staff', body);
