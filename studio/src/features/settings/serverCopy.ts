import { callFunction } from '../../lib/functions';

/** The copy the server keeps by itself: when the last one was made. Makes today's if there is none. */
export const serverCopy = () => callFunction<{ last: string; copies: number }>('save-backup', {});
