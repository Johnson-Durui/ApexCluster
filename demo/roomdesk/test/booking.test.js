import assert from 'node:assert/strict';
import test from 'node:test';
import { book } from '../src/booking.js';

const nine = { room: 'A', from: 9, to: 11 };
const accepted = wanted => book([nine], wanted).ok;

test('the room is free on another floor', () => assert.equal(accepted({ room: 'B', from: 9, to: 11 }), true));
test('a meeting cannot start before the last one ends', () => assert.equal(accepted({ room: 'A', from: 10, to: 12 }), false));
test('a short meeting cannot slip into a long one', () => assert.equal(accepted({ room: 'A', from: 9.5, to: 10 }), false));
test('a meeting cannot begin before and end inside another', () => assert.equal(accepted({ room: 'A', from: 8, to: 10 }), false));
