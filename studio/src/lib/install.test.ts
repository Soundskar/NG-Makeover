import { expect, it } from 'vitest';
import { showInstall } from './install';

const phone = { asApp: false, installed: false, offered: false, userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/143' };

it('shows Install only where it can help', () => {
  expect(showInstall(phone)).toBe(true);
  expect(showInstall({ ...phone, asApp: true })).toBe(false);
  expect(showInstall({ ...phone, installed: true })).toBe(false);
  expect(showInstall({ ...phone, userAgent: 'iPhone' })).toBe(false);
  expect(showInstall({ ...phone, userAgent: 'Windows', offered: true })).toBe(true);
});
