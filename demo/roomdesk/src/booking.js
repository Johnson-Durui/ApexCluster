/** Do two meetings want the same room at the same time? */
export function overlaps(a, b) {
  return a.from <= b.to && b.from <= a.to;
}

export function book(bookings, wanted) {
  const clash = bookings.find(item => item.room === wanted.room && overlaps(item, wanted));
  return clash ? { ok: false, clash } : { ok: true, bookings: [...bookings, wanted] };
}
