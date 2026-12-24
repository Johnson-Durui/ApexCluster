/** How everybody plays who hands work down: one wave after the other, then a report about what came of it. */
import type { DelegateItem } from '../../src/fleet/output.js';
import { ended } from '../../src/fleet/state.js';
import type { AgentRow, MissionState } from '../../src/fleet/types.js';
import { handIn, type Hand, type Part, type Scene, type Words } from './scene.js';

interface Manager extends Omit<Part, 'play' | 'role' | 'waves'> {
  waves: Part[][];
  /** The sentence with which it reports when everything is done. */
  outcome: string;
  /** What it decided on the way, as far as the records show it. */
  decisions?(scene: Scene): string[];
  /** Said together with the first pieces of work. */
  first?: Hand;
}

export function manager(t: Words, { outcome, decisions, first = {}, ...part }: Manager): Part & { waves: Part[][] } {
  const { waves } = part;
  return {
    ...part, role: 'manager',
    async play(scene) {
      const { me } = scene;
      // Work that the program refused is not asked for again. It stands in the report.
      const refused = me.notices.some(notice => notice.kind === 'refused');
      const now = waves.findIndex(wave => wave.some(item => !scene.child(item)));
      const before = waves.slice(0, Math.max(0, now)).flat().map(item => scene.child(item));
      if (now >= 0 && !refused && !scene.finishing && before.every(row => row && ended(row))) {
        await scene.use(me.parentId ? 'search_board' : 'read_request', me.parentId ? { text: part.title } : {});
        const missing = waves[now]!.filter(item => !scene.child(item));
        const names = missing.map(item => item.title).join(t('、', ', '));
        return { ...first, summary: t(`分出去 ${missing.length} 件：${names}。`, `Handed out ${missing.length}: ${names}.`), delegate: missing.map(item => order(item, waves[now]!, scene)), next: 'wait' };
      }
      const rows = me.children.map(id => scene.state.agents[id]!);
      const busy = rows.filter(row => !ended(row) && !row.checks);
      if (rows.some(row => !ended(row))) return { summary: t(`还有 ${busy.length} 件在做。`, `${busy.length} still at work.`), next: 'wait' };

      for (const { id } of rows.filter(row => row.report && !row.checks)) await scene.use('child_report', { id });
      const all = waves.flat();
      const failures = all.flatMap(item => {
        const report = scene.child(item)?.report;
        if (report?.outcome !== 'completed') return [t(`没有完成：${item.title}`, `Not done: ${item.title}`)];
        return report.verdict === 'fail' ? [`${item.title}${t('：', ': ')}${report.plain}`] : [];
      });
      const good = all.length - failures.length;
      return handIn(failures.length ? t(`${good} 件做好了，${failures.length} 件没有。`, `Of ${all.length} pieces ${good} went well.`) : outcome, {
        outcome: failures.length ? 'partial' : 'completed', failures, decisions: decisions?.(scene) ?? [], result: outline(scene.state.agents, me, t),
      });
    },
  };
}

/** What those below it reported: a line for everybody, and a heading for each crew. */
function outline(agents: MissionState['agents'], me: AgentRow, t: Words): string {
  const told = (row: AgentRow) => row.children.map(id => agents[id]!).filter(child => child.report && !child.checks);
  const line = ({ title, report }: AgentRow) => `- **${title}**${t('：', ': ')}${report!.plain}${report!.gate.length ? t('（和程序看到的对不上。）', ' (This does not fit what the program saw.)') : ''}`;
  const lines = (row: AgentRow): string[] => told(row).flatMap(child => child.role === 'manager' ? lines(child) : [line(child)]);
  const crews = told(me).filter(child => child.role === 'manager');
  const others = told(me).filter(child => child.role !== 'manager');
  return [others.map(line).join('\n'), ...crews.map(row => `### ${row.title}\n\n${row.report!.plain}\n\n${lines(row).join('\n')}`)].filter(Boolean).join('\n\n');
}

function order(part: Part, wave: Part[], scene: Scene): DelegateItem {
  // Those that are there already, because the program ended while it created them, have a number instead of a key.
  const after = (part.after ?? []).map(key => scene.child(wave.find(item => item.key === key)!)?.id ?? key);
  const { key, title, goal, role, paths = [], doneWhen = [] } = part;
  return { key, title, goal, role, write: paths.length > 0, paths, doneWhen, added: [], after, share: 0 };
}

/** What a manager may change is what the parts below it may change. */
export const pathsOf = (waves: Part[][]): string[] => [...new Set(waves.flat().flatMap(part => part.paths ?? []))];
