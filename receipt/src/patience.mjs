/** On Windows a virus scanner or a backup may hold a new file for a moment. Try again for about a second, then give up. */
export function patiently(action) {
  for (let attempt = 1; ; attempt++) {
    try { return action(); }
    catch (error) {
      if (attempt === 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
