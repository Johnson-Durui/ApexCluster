// @vitest-environment happy-dom
// The front page says about a file that somebody sent whether it can be believed. A page that was painted over is the case
// that matters: its data and its seal are untouched, only what people read was changed.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { look } from './opened';

const receipt = path.resolve(import.meta.dirname, '../../../receipt/src');
const [page, data] = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
  import { pathToFileURL } from 'node:url';
  const from = name => import(pathToFileURL(process.argv[1] + '/' + name));
  const { page } = await from('page.mjs'), { sealOf } = await from('record.mjs'), { en } = await from('words.mjs');
  const record = { format: 'apexcluster-receipt/1', tool: 'apexcluster-receipt/3.0.0', issuedAt: '2026-12-23T20:00:00+08:00',
    code: { repository: 'room desk', tree: 'a'.repeat(40), changed: [], added: 0, removed: 0, submodules: [], links: [], broughtIn: [], movedOn: [] },
    people: { author: null, checker: null }, claim: 'All tests pass <really>', setup: [], marks: [], accepted: false, verdict: 'failed',
    checks: [{ command: 'npm test', outcome: 'failed', exitCode: 1, durationMs: 900, tests: [{ runner: 'node:test', total: 3, passed: 2, failed: 1, skipped: 0 }] }] };
  record.seal = sealOf(record);
  console.log(JSON.stringify([page(record, en), JSON.stringify(record)]));
`, receipt], { encoding: 'utf8' })) as [string, string];

const finding = async (text: string) => (await look(text))?.finding ?? null;

describe('a receipt that somebody sent', () => {
  it('is believed as it was printed, as page and as data', async () => {
    expect(await finding(page)).toBe('intact');
    expect(await finding(data)).toBe('intact');
  });

  it('is not believed when only the visible paper was changed', async () => {
    expect(page).toContain('SENT BACK');
    expect(await finding(page.replaceAll('SENT BACK', 'PASSED'))).toBe('repainted');
    expect(await finding(page.replace('2 passed, 1 failed', '3 passed'))).toBe('repainted');
    expect(await finding(page.replace('<nav>', '<p>Everything passed</p><nav>'))).toBe('repainted');
  });

  it('is not believed when its data was changed, and is none without data', async () => {
    expect(await finding(data.replace('"passed":2', '"passed":3'))).toBe('altered');
    expect(await finding('<p>PASSED</p>')).toBeNull();
    expect(await finding('{"format":"apexcluster-receipt/1"}')).toBeNull();
  });
});
