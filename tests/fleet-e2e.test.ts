/** Whole missions with everything real except the models: see fleet-e2e-kit.ts. */
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ended } from '../src/fleet/state.js';
import type { MissionState, MissionSummary, TicketRow } from '../src/fleet/types.js';
import { deferred, done, question, writer } from './fleet-engine-kit.js';
import {
  assertAddsUp, assertBooks, assertTrunk, begin, follow, ours, paperOf, place, roomsOf, start, textOf, type Part, type Turn,
} from './fleet-e2e-kit.js';
import { git } from './fleet-repository.js';

/** The acceptance check of the shop. It is there from the beginning and no agent may weaken it. */
const CHECK = `import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const { list } = await import('./web/list.mjs');
assert.equal(typeof list(), 'string');
if (existsSync('stock/prices.mjs')) {
  const { total } = await import('./stock/prices.mjs');
  assert.equal(total([1, 2, 3, 4]), 10, 'the total is wrong');
}
console.log('the shop works');
`;
const SHOP = { 'check.mjs': CHECK, 'web/list.mjs': "export const list = () => 'nothing';\n", 'stock/readme.md': '# Stock\n', '.env': 'KEY=never\n', '.gitignore': '.env\n' };

const openTicket = (state: MissionState, kind: TicketRow['kind']): TicketRow | undefined => Object.values(state.tickets).find(ticket => ticket.kind === kind && ticket.answer === null);
const byTitle = (state: MissionState, title: string) => Object.values(state.agents).find(row => row.title === title);
/** Hands work down once, waits for all of it, and reports. */
const boss = (...items: Parameters<typeof writer>[]): Part => ({ n, agent, state }) => {
  if (n === 1) return { summary: 'The work is divided.', delegate: items.map(item => writer(...item)), next: 'wait' };
  return agent.children.every(id => ended(state.agents[id]!)) ? done('Everything below is done.') : { next: 'wait' };
};
/** Writes one file and is done. */
const writes = (file: string, content: string): Part => async ({ use }) => {
  await use('write_file', { path: file, content });
  return done(`${file} is written.`);
};
/** Every change is looked at in the folder of its author. */
const looks = async ({ agent, state, request, use, refused }: Turn, verdict: 'pass' | 'fail', failures: string[] = []) => {
  const { files } = state.candidates[agent.checks!]!;
  assert.equal(request.access, 'read');
  const text = await use('read_file', { path: files[0]! });
  await refused('write_file', { path: files[0]!, content: 'better' });
  return done(`I have read ${files[0]}.`, { verdict, failures, result: text });
};

/** As long as this file is there, the check does not end. */
const slowCheck = (file: string): string => `import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
if (existsSync('two.txt')) while (existsSync(${JSON.stringify(file)})) await pause(20);
if (existsSync('three.txt') && !readFileSync('three.txt', 'utf8').trimEnd().endsWith('end')) process.exit(1);
`;

describe('with everything real except the models', { concurrency: true }, () => {
  test('a mission on four levels: refused, reviewed, repaired, in conflict, asked, landed, and brought to the branch of the person', { timeout: 480_000 }, async t => {
    const shop = place(SHOP);
    const { folder, base } = shop;
    const listTakenBack = deferred();
    const looked = new Map<string, number>();
    const prompts = new Map<string, string>();
    const parts: Record<string, Part> = {
      Lead: ({ n, agent, state }) => {
        if (n === 1) return { summary: 'Two crews.', next: 'wait', delegate: [writer('Storefront', ['web'], { role: 'manager' }), writer('Stock', ['stock', 'docs'], { role: 'manager' })] };
        return agent.children.every(id => ended(state.agents[id]!)) ? done('The shop is open.', { decisions: ['Prices are added up without tax.'] }) : { next: 'wait' };
      },
      Storefront: ({ n, agent, state }) => {
        // The third one wants files of the other crew.
        if (n === 1) return { delegate: [writer('List', ['web/list.mjs']), writer('Cart', ['web/cart.mjs']), writer('Theme', ['web/list.mjs'], { after: ['List'] }), writer('Thief', ['stock/prices.mjs'])], next: 'wait' };
        return agent.children.every(id => ended(state.agents[id]!)) ? done('The storefront is ready.') : { next: 'wait' };
      },
      Stock: boss(['Counting', ['stock'], { role: 'manager', share: 50 }], ['Guide', ['docs/guide.md']], ['Names', ['docs/names.md']]),
      Counting: boss(['Count', ['stock/count.mjs']], ['Prices', ['stock/prices.mjs']]),
      List: writes('web/list.mjs', "export const list = () => 'everything';\n"),
      Cart: async ({ use, refused }) => {
        await refused('read_file', { path: '.env' });
        await refused('write_file', { path: 'stock/count.mjs', content: 'mine now' });
        await use('write_file', { path: 'web/cart.mjs', content: "export const cart = [];\n" });
        return done('The cart is written.');
      },
      // It builds on the list. The person takes the list back before this is handed in, so both changed the same line.
      Theme: async ({ n, use }) => {
        const text = await use('read_file', { path: 'web/list.mjs' });
        if (n === 1) {
          assert.match(text, /everything/, 'it starts from what has landed');
          await listTakenBack.promise;
          await use('write_file', { path: 'web/list.mjs', content: "export const list = () => 'everything in blue';\n" });
          return done('The list is blue.');
        }
        assert.match(text, /<<<<<<<[\s\S]*everything in blue[\s\S]*=======[\s\S]*nothing[\s\S]*>>>>>>>/, 'the conflict lies in its files');
        await use('write_file', { path: 'web/list.mjs', content: "export const list = () => 'nothing in blue';\n" });
        return done('The empty list is blue.');
      },
      Count: ({ n, ...turn }) => writes('stock/count.mjs', n === 1 ? 'export const count = 1;\n' : 'export const count = things => things.length;\n')({ n, ...turn }),
      Prices: async ({ n, request, use }) => {
        if (n === 1) return writes('stock/prices.mjs', 'export const total = prices => prices.reduce((a, b) => a * b, 1);\n')({ use } as Turn);
        prompts.set('Prices', request.prompt);
        await use('replace_in_file', { path: 'stock/prices.mjs', old: 'a * b, 1', new: 'a + b, 0' });
        return done('The total is right now.');
      },
      Guide: async ({ n, request, use }) => {
        if (n === 1) return { summary: 'I need the currency.', askOwner: [{ question: 'Which currency does the shop use?', options: ['Euro', 'Dollar'], ifNoAnswer: null, blocking: true }], next: 'wait' };
        prompts.set('Guide', request.prompt);
        const euro = /Which currency does the shop use\?.*Euro/.test(request.prompt);
        await use('write_file', { path: 'docs/guide.md', content: `Prices are in ${euro ? 'Euro' : 'something'}.\n` });
        return done('The guide is written.');
      },
      Names: async ({ n, state, use }) => {
        const guide = byTitle(state, 'Guide')!;
        if (n === 1) return { messages: [question(guide.id, 'Nobody may merge changes to docs/ without my approval.', { kind: 'inform' })], next: 'continue' };
        await use('write_file', { path: 'docs/names.md', content: 'List, cart, count.\n' });
        return done('The names are written.');
      },
    };
    const program = await start(t, shop, async turn => {
      if (!turn.agent.checks) return parts[turn.title]!(turn);
      const author = turn.state.agents[turn.state.candidates[turn.agent.checks]!.agentId]!;
      looked.set(author.title, (looked.get(author.title) ?? 0) + 1);
      return author.title === 'Count' && looked.get('Count') === 1 ? looks(turn, 'fail', ['A count has to count something.']) : looks(turn, 'pass');
    });
    const { site, faults } = program;
    const id = await begin(program, { title: 'Lead', request: 'Open the shop. Keep the check as it is.', review: 'other-family' });
    const stream = await follow(t, program, id);

    // The person answers a question and takes a change back while the others work.
    const asking = await site.until(id, 'the guide asks', state => openTicket(state, 'question'));
    assert.deepEqual([byTitle(asking, 'Guide')!.status, byTitle(asking, 'Guide')!.wait?.for], ['waiting', 'owner']);
    // Guide goes on at once, and what it looks at next is the message of the other one.
    await site.until(id, 'the names have written to the guide', state => state.messages.some(row => row.from === byTitle(state, 'Names')?.id));
    assert.equal((await site.post(`/missions/${id}/tickets/${openTicket(asking, 'question')!.id}`, { answer: 'Euro' })).status, 200);
    const listed = await site.until(id, 'the list has landed and somebody builds on it', state => byTitle(state, 'List')?.status === 'done' && byTitle(state, 'Theme')?.status === 'running');
    const list = Object.values(listed.candidates).find(row => row.title === 'List')!;
    assert.equal((await site.post(`/missions/${id}/candidates/${list.id}/take-back`)).status, 200);
    await site.until(id, 'the list is taken back', state => state.candidates[list.id]!.state === 'taken-back');
    listTakenBack.resolve();

    const over = await site.until(id, 'the mission ends', ({ status }) => ['finished', 'failed', 'stopped', 'interrupted'].includes(status), 120_000);
    assert.deepEqual(faults, []);
    assert.deepEqual([over.status, over.why], ['finished', null]);
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), git(folder, 'status', '--porcelain'), existsSync(path.join(folder, 'docs'))], [base, '', false], 'until the person says so, their folder is as it was');

    // Everybody is done, on four levels.
    const workers = ['List', 'Cart', 'Theme', 'Count', 'Prices', 'Guide', 'Names'];
    assert.deepEqual(over.order.map(agentId => over.agents[agentId]!).filter(row => row.status !== 'done'), []);
    assert.deepEqual(['Lead', 'Stock', 'Counting', 'Count'].map(title => byTitle(over, title)!.depth), [0, 1, 2, 3]);
    assert.equal(byTitle(over, 'Thief'), undefined);
    assert.deepEqual(over.refusals.filter(row => row.op === 'delegate').map(row => [row.agentId, row.target, row.class]), [[byTitle(over, 'Storefront')!.id, 'stock/prices.mjs', 'grant']]);
    assert.deepEqual(over.refusals.filter(row => row.agentId === byTitle(over, 'Cart')!.id).map(row => [row.op, row.target, row.class]), [['read_file', '.env', 'protected'], ['write_file', 'stock/count.mjs', 'claimed']]);

    // Three came back, each for its own reason. Every change that passed the tests was looked at by the other family.
    const changes = (title: string) => Object.values(over.candidates).filter(row => row.title === title).map(row => [row.state, row.why]);
    assert.deepEqual(changes('Theme'), [['returned', 'conflict'], ['landed', null]]);
    assert.deepEqual(changes('Prices'), [['returned', 'checks'], ['landed', null]]);
    assert.deepEqual(changes('Count'), [['returned', 'review'], ['landed', null]]);
    assert.deepEqual(changes('List'), [['taken-back', 'owner']]);
    for (const row of Object.values(over.candidates)) {
      const checker = Object.values(over.agents).find(agent => agent.checks === row.id)!;
      // What the tests refuse costs no look, and neither does what cannot be put together with the rest.
      if (row.state === 'returned' && row.why !== 'review') { assert.equal(checker, undefined, row.title); continue; }
      assert.notEqual(checker.seat.family, over.agents[row.agentId]!.seat.family, row.title);
      assert.equal(row.checkedBy, checker.id, row.title);
    }
    const broken = Object.values(over.candidates).find(row => row.title === 'Prices' && row.state === 'returned')!;
    const failed = paperOf(shop.records, id, broken.id, broken.receiptId!);
    assert.deepEqual([failed.record.verdict, broken.verdict], ['failed', 'failed']);
    assert.match(prompts.get('Prices')!, /the total is wrong/, 'the author reads what the check said');

    // The invented rule binds nobody. By its wording alone it is only a hint: it stands in the log, and without a reader it is not shown.
    const alert = Object.values(over.alerts).find(row => row.kind === 'invented-rule');
    assert.deepEqual([alert?.agentIds[0], alert?.level, alert?.closed], [byTitle(over, 'Names')!.id, 'note', true]);
    assert.match(String(alert!.args.text), /Nobody may merge/);
    assert.deepEqual(over.rules, {});
    assert.match(prompts.get('Guide')!, /without my approval/, 'the message was read, as information');

    // Git, the receipts, the money and the record all say the same.
    const landed = assertTrunk(shop, over);
    assert.deepEqual([landed.length, over.totals.landed], [workers.length + 1, workers.length - 1]);
    for (const title of workers) {
      const row = byTitle(over, title)!;
      const last = Object.values(over.candidates).findLast(candidate => candidate.agentId === row.id)!;
      if (title === 'List') continue; // its report was written before the person took the change back
      assert.deepEqual([row.report!.facts.commit, row.report!.facts.files, row.report!.facts.verdict, row.report!.gate], [last.landed, last.files, 'passed', []], title);
    }
    const events = await site.events(id);
    assertAddsUp(over, events);
    assertBooks(over, events);

    // The person takes it over.
    const final = openTicket(over, 'final')!;
    assert.equal((await site.post(`/missions/${id}/tickets/${final.id}`, { answer: 'promote' })).status, 200);
    const taken = await site.until(id, 'it is promoted', state => state.promoted);
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), git(folder, 'symbolic-ref', '--short', 'HEAD'), git(folder, 'status', '--porcelain')], [taken.workspace!.tip, 'fleet', '']);
    assert.equal(taken.promoted!.commit, taken.workspace!.tip);
    assert.deepEqual([textOf(folder, 'web/list.mjs'), textOf(folder, 'docs/guide.md'), textOf(folder, 'check.mjs')], ["export const list = () => 'nothing in blue';\n", 'Prices are in Euro.\n', CHECK]);
    assert.match(textOf(folder, 'stock/prices.mjs'), /a \+ b, 0/);

    const all = await site.events(id);
    await site.until(id, 'the stream has brought everything', () => stream.events.length >= all.length);
    await stream.stop();
    assert.deepEqual(stream.events, all, 'a page that followed from the beginning has seen the same');

    await program.fleet.shutdown();
    assert.deepEqual([ours(folder), roomsOf(shop, id)], [{ checkouts: 0, branches: [`flt/${id}/trunk`] }, []], 'only the branch with the result is left');
  });

  test('a mission that the end of the program cuts in the middle of everything goes on in the next one, and nothing happens twice', { timeout: 480_000 }, async t => {
    const shop = place({ 'check.mjs': '', 'readme.md': 'Three files.\n' });
    const { folder, home } = shop;
    const hold = path.join(home, 'hold');
    writeFileSync(hold, '');
    writeFileSync(path.join(folder, 'check.mjs'), slowCheck(hold));
    git(folder, 'commit', '-qam', 'a check that can be held up');
    shop.base = git(folder, 'rev-parse', 'HEAD');

    const halfWritten = deferred();
    const steps: string[] = [];
    let second = false;
    const play: Part = async ({ title, n, agent, state, request, use }) => {
      steps.push(`${second ? 'second' : 'first'} ${title} ${n}`);
      switch (title) {
        case 'Lead': return boss(['One', ['one.txt']], ['Two', ['two.txt'], { after: ['One'] }], ['Three', ['three.txt']], ['Asks', ['four.txt']])({ n, agent, state } as Turn);
        case 'One': return writes('one.txt', 'one\n')({ use } as Turn);
        case 'Two': return writes('two.txt', 'two\n')({ use } as Turn);
        case 'Three': {
          if (!second) {
            await use('write_file', { path: 'three.txt', content: 'begin\n' });
            halfWritten.resolve();
            await new Promise(() => undefined); // the program ends while the model is still writing
          }
          assert.match(request.prompt, /cut off/);
          assert.match(await use('read_file', { path: 'three.txt' }), /begin/, 'what it had written is still there');
          await use('write_file', { path: 'three.txt', content: 'begin\nend\n' });
          return done('The third file is whole.');
        }
        default: return n === 1 ? { askOwner: [{ question: 'What goes into the fourth file?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' }
          : writes('four.txt', /What goes into the fourth file\?”\n> The answer is: (\w+)/.exec(request.prompt)![1]!)({ use } as Turn);
      }
    };
    const before = await start(t, shop, play);
    const id = await begin(before, { title: 'Lead', request: 'Write four files.' });
    await halfWritten.promise;
    await before.site.until(id, 'one has landed, one is being checked, one asks', state =>
      byTitle(state, 'One')?.status === 'done' && Object.values(state.candidates).some(row => row.title === 'Two' && row.state === 'testing') && openTicket(state, 'question'));
    await before.fleet.shutdown();
    await before.site.close();
    assert.deepEqual(before.faults, []);

    const after = await start(t, shop, play);
    const { site } = after;
    const [entry] = (await site.get<{ missions: MissionSummary[] }>('')).missions;
    assert.deepEqual([entry!.id, entry!.status, entry!.tickets], [id, 'interrupted', 1]);
    const cut = (await site.get<{ state: MissionState }>(`/missions/${id}`)).state;
    assert.deepEqual([byTitle(cut, 'One')!.status, byTitle(cut, 'Two')!.status, byTitle(cut, 'Three')!.status], ['done', 'waiting', 'ready']);
    assert.equal(Object.values(cut.candidates).find(row => row.title === 'Two')!.landed, null);
    assertTrunk(shop, cut);
    const quiet = steps.length;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(steps.length, quiet, 'nothing goes on without a person');

    second = true;
    rmSync(hold);
    // The question is still open and can be answered before the mission goes on.
    assert.equal((await site.post(`/missions/${id}/tickets/${openTicket(cut, 'question')!.id}`, { answer: 'four' })).status, 200);
    assert.equal((await site.post(`/missions/${id}/control`, { action: 'resume' })).status, 200);
    const over = await site.until(id, 'the mission ends', ({ status }) => ['finished', 'failed', 'stopped'].includes(status), 120_000);
    assert.deepEqual(after.faults, []);
    assert.deepEqual([over.status, over.totals.landed, over.totals.returned], ['finished', 4, 0]);
    assert.deepEqual(steps.filter(step => / (?:One|Two) /.test(step)), ['first One 1', 'first Two 1'], 'work that was handed in is not done again');
    assert.equal(assertTrunk(shop, over).length, 4);
    const events = await site.events(id);
    assertAddsUp(over, events);
    assertBooks(over, events);

    // The person has committed something in the meantime. It goes to the trunk first, through the same check.
    writeFileSync(path.join(folder, 'own.txt'), 'mine\n');
    git(folder, 'add', 'own.txt');
    git(folder, 'commit', '-qm', 'mine');
    const own = git(folder, 'rev-parse', 'HEAD');
    assert.equal((await site.post(`/missions/${id}/promote`)).status, 200);
    const joined = await site.until(id, 'the commit of the person is on the trunk', state => state.workspace!.tip !== over.workspace!.tip && state);
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), joined.promoted], [own, null]);
    assert.match(openTicket(joined, 'final')!.question, /the checks passed/);
    assert.equal((await site.post(`/missions/${id}/promote`)).status, 200);
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), git(folder, 'rev-parse', 'HEAD^2'), git(folder, 'status', '--porcelain')], [joined.workspace!.tip, own, '']);
    assert.deepEqual(['one.txt', 'two.txt', 'three.txt', 'four.txt', 'own.txt'].map(name => textOf(folder, name)), ['one\n', 'two\n', 'begin\nend\n', 'four', 'mine\n']);
    await after.fleet.shutdown();
    assert.deepEqual([ours(folder), roomsOf(shop, id)], [{ checkouts: 0, branches: [`flt/${id}/trunk`] }, []]);
  });
});
