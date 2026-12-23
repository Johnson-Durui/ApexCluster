import { mkdirSync, writeFileSync } from 'node:fs';
import { book } from './src/booking.js';

const { bookings } = book([], { room: 'A', from: 9, to: 10 });
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', `<!doctype html><title>RoomDesk</title><p>Room ${bookings[0].room}, ${bookings[0].from}:00 to ${bookings[0].to}:00</p>\n`);
console.log('dist/index.html');
