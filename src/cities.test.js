import test from 'node:test';
import assert from 'node:assert/strict';
import { matchSpokenCity } from './cities.js';

const cities = [
  { id: 'delhi', name: 'Delhi' },
  { id: 'pune', name: 'Pune' },
  { id: 'mumbai', name: 'Mumbai' }
];

test('matches Pune ASR variants in short spoken phrases', () => {
  assert.equal(matchSpokenCity('पूनी', cities)?.id, 'pune');
  assert.equal(matchSpokenCity('I am in Pune city', cities)?.id, 'pune');
  assert.equal(matchSpokenCity('पुणे में', cities)?.id, 'pune');
});

test('does not choose a city when the reply names multiple cities', () => {
  assert.equal(matchSpokenCity('Pune or Mumbai', cities), undefined);
});
