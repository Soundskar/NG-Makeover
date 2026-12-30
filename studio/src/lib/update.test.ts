import { expect, it } from 'vitest';
import { safeToReload } from './update';

it('moves to a new version only where nothing can be lost', () => {
  expect(safeToReload('/', false)).toBe(true);
  expect(safeToReload('/', true)).toBe(false);
  expect(safeToReload('/salon/new', false)).toBe(false);
});
