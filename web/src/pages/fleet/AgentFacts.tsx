// What the program measured, and what the agent says itself. Two kinds of truth, so two looks: the slip and the quote.
import { useState, type ReactNode } from 'react';
import { MarkdownRich } from '../../components/markdown/MarkdownRich';
import { Modal } from '../../components/ui';
import { fleetApi, type AgentRow, type HostFacts, type MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { countedTests, spent, tokensOf, type Pair } from './fleetWords';

const VERDICTS: Record<NonNullable<HostFacts['verdict']>, { words: Pair; tone: string }> = {
  passed: { words: ['检查通过', 'Checks passed'], tone: 'ok' },
  failed: { words: ['检查没有通过', 'Checks failed'], tone: 'err' },
  doubt: { words: ['有疑问', 'Open question'], tone: 'wait' },
  unfinished: { words: ['没有跑完', 'Not finished'], tone: 'wait' },
};

/** Before there is a report, the record of the agent and its last change say the same things. */
function present(mission: MissionState, row: AgentRow): Pick<HostFacts, 'steps' | 'tokens' | 'files' | 'receiptId' | 'verdict' | 'tests' | 'refusals'> & Partial<HostFacts> {
  if (row.report) return row.report.facts;
  const last = Object.values(mission.candidates).filter(candidate => candidate.agentId === row.id).at(-1);
  return { steps: row.steps, tokens: row.spent.tokens, files: last?.files ?? [], receiptId: last?.receiptId ?? null, verdict: last?.verdict ?? null, tests: last?.tests, refusals: row.refusals };
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><i aria-hidden="true" /><dd>{children}</dd></div>;
}

const FILES = 6;
export function Facts({ mission, row }: { mission: MissionState; row: AgentRow }) {
  const { t, locale } = useI18n();
  const facts = present(mission, row);
  const verdict = facts.verdict ? VERDICTS[facts.verdict] : null;
  const counted = countedTests(facts.tests);
  const { children } = facts;
  const writes = row.role === 'worker' && row.grant.write;
  const ended = children ? children.done + children.failed + children.stopped : 0;
  return <section className="fleet-facts" aria-label={t('事实', 'Facts')}>
    <h3>{t('事实', 'Facts')}<small>{t('程序量的', 'measured by the program')}</small></h3>
    <dl>
      <Line label={t('步数', 'Steps')}>{facts.steps}</Line>
      <Line label={t('token', 'Tokens')}>{tokensOf({ tokens: facts.tokens, usdKnown: row.usdKnown }, locale)}{row.spent.usd ? ` · ${spent({ ...row.spent, usdKnown: row.usdKnown }, locale).value}` : ''}</Line>
      {writes || facts.files.length ? <Line label={t('改了几个文件', 'Files changed')}>{facts.files.length}</Line> : null}
      {facts.filesRead ? <Line label={t('读了几个文件', 'Files read')}>{facts.filesRead}</Line> : null}
      {writes || facts.receiptId ? <Line label={t('测试收据', 'Test receipt')}>{verdict
        ? <span data-tone={verdict.tone}>{facts.receiptId ? <a href={fleetApi.receiptUrl(mission.id, facts.receiptId)} target="_blank" rel="noreferrer">{t(...verdict.words)}</a> : t(...verdict.words)}{counted ? ` ${counted}` : ''}</span>
        : t('没有', 'None')}</Line> : null}
      {ended && children ? <Line label={t('下级', 'Its own agents')}>{[t(`${children.done} 个做完`, `${children.done} done`), children.failed ? t(`${children.failed} 个没做成`, `${children.failed} failed`) : '', children.stopped ? t(`${children.stopped} 个停了`, `${children.stopped} stopped`) : ''].filter(Boolean).join(' · ')}</Line> : null}
      {facts.toolFailures ? <Line label={t('工具出错', 'Tool errors')}>{facts.toolFailures}</Line> : null}
      {facts.refusals ? <Line label={t('被挡下', 'Refused')}><span data-tone="err">{t(`${facts.refusals} 次`, String(facts.refusals))}</span></Line> : null}
      {row.returns ? <Line label={t('被退回', 'Sent back')}>{t(`${row.returns} 次`, String(row.returns))}</Line> : null}
    </dl>
    {facts.files.length ? <ul className="fleet-files mono">
      {facts.files.slice(0, FILES).map(file => <li key={file}>{file}</li>)}
      {facts.files.length > FILES ? <li title={facts.files.slice(FILES).join('\n')}>{t(`还有 ${facts.files.length - FILES} 个`, `and ${facts.files.length - FILES} more`)}</li> : null}
    </ul> : null}
  </section>;
}

function Points({ title, items }: { title: string; items: string[] }) {
  return items.length ? <div className="fleet-points"><h4>{title}</h4><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul></div> : null;
}

export function OwnWords({ row, result }: { row: AgentRow; result: string | null }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { report } = row;
  const words = report?.plain || row.said;
  if (!words) return null;
  return <section className="fleet-own" aria-label={t('自述', 'In its own words')}>
    <h3>{t('自述', 'In its own words')}<small>{t('它自己写的，程序没有担保', 'the program does not vouch for this')}</small></h3>
    <p>{words}</p>
    {report ? <>
      <Points title={t('它说做到了', 'What it claims')} items={report.claims.map(claim => claim.of === null ? claim.text : `${claim.text} (${claim.done ?? '?'}/${claim.of})`)} />
      <Points title={t('还没做到或没能证明的', 'Not done or not proven')} items={report.failures} />
      <Points title={t('自己拿的主意', 'What it decided')} items={report.decisions} />
      <Points title={t('还没定的', 'Still open')} items={report.open} />
      <Points title={t('先前交活时写过、这份没再提的（可能已经解决）', 'Written at an earlier hand-in and not repeated here (may be settled)')} items={report.earlier ?? []} />
    </> : null}
    {result ? <button type="button" className="btn sm" onClick={() => setOpen(true)}>{t('看全文', 'Read all of it')}</button> : null}
    {open && result ? <Modal title={row.title} size="lg" onClose={() => setOpen(false)}><MarkdownRich text={result} /></Modal> : null}
  </section>;
}

/** Where the words and the facts do not fit together, side by side. */
export function GateProblems({ row }: { row: AgentRow }) {
  const { t } = useI18n();
  const problems = row.report?.gate ?? [];
  if (!problems.length) return null;
  return <table className="fleet-gate">
    <caption>{t('说的和查到的对不上', 'The words and the facts do not fit')}</caption>
    <thead><tr><th scope="col">{t('它说', 'It says')}</th><th scope="col">{t('程序查到', 'The program found')}</th></tr></thead>
    <tbody>{problems.map((problem, index) => <tr key={index}><td>{problem.said || t('没有提', 'Nothing about it')}</td><td>{problem.fact}</td></tr>)}</tbody>
  </table>;
}
