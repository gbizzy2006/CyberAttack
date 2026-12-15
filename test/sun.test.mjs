import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition } from '../public/sun.mjs';

test('June solstice: sun is over the Tropic of Cancer', () => {
  const when = new Date('2026-06-21T12:00:00Z');
  const sun = sunPosition(when);
  assert.ok(Math.abs(sun.lat - 23.44) < 0.5);
});
test('December solstice: sun is over the Tropic of Capricorn', () => {
  const when = new Date('2026-12-21T12:00:00Z');
  const sun = sunPosition(when);
  assert.ok(Math.abs(sun.lat - -23.44) < 0.5);
});