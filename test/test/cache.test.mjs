import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFresh } from '../lib/cache.js';

test('a list saved 2 hours ago is still fresh', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const saved = new Date('2026-12-15T10:00:00Z');
  assert.equal(isFresh(saved, now, 6), true);
});

test('a list saved 8 hours ago is too old', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const saved = new Date('2026-12-15T04:00:00Z');
  assert.equal(isFresh(saved, now, 6), false);
});
