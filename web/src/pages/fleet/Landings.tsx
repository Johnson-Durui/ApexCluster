// Changes on their way into the branch of the mission. The branch of the person is only touched by the button here.
import { toast } from '../../components/Toast';
import { Status } from '../../components/ui';
import { fleetApi, type CandidateRow, type MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { AgentLink } from './AgentLink';
import { bringAsk, takeBackAsk } from './askWords';
import { candidateWhy, candidateWords, clock, countedTests, goesBack, many, openTickets, ownBranch, type StateWords } from './fleetWords';
import { AskFirst } from './MissionControls';
import { canPromote } from './pulse';
import { useAct } from './useAct';

const ON_HOLD: StateWords = { kind: 'queue', words: ['先停着', 'On hold'] };

function Branch({ mission }: { mission: MissionState }) {
  const { t } = useI18n();
  const { act } = useAct();
  const { workspace, promoted } = mission;
  if (!workspace?.trunk) return null;
  const [zh, en] = ownBranch(mission);
  const { landed } = mission.totals;
  const waiting = canPromote(mission);
  const untested = landed > 0 && !mission.checks.length;
  const state = !waiting ? promoted ? t(`已经合进${zh}`.trim(), `Already in ${en}`) : t('还没有能合的改动', 'Nothing to bring in yet')
    : !promoted ? t(`${zh}还没有动过`.trim(), `${en} is untouched`)
      : !landed ? t(`撤回的改动还留在${zh}里`, `What was taken back is still in ${en}`)
        : t(`上次合进${zh}以后又有变化`, `More has changed since it went into ${en}`);
  return <div className="fleet-branch">
    <p><span>{t('任务的分支', 'Branch of the mission')} <small className="mono">{workspace.trunk}</small></span><small>{state}</small>{untested ? <small data-tone="wait">{t('落地的改动没有测试过', 'What landed was not tested')}</small> : null}</p>
    {waiting ? <AskFirst ask={bringAsk(mission)} buttonClassName="btn" onYes={() => act(() => fleetApi.promote(mission.id))} /> : null}
  </div>;
}

interface LandingsProps { mission: MissionState; onPick(agentId: string): void; /** To the questions. */ onDecide(): void }

function Candidate({ mission, candidate, onPick, onDecide }: LandingsProps & { candidate: CandidateRow }) {
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  const held = candidate.state === 'held';
  const asks = (about: string) => held && openTickets(mission).some(ticket => ticket.about === about);
  // One question can be about many changes. Then none of them is waited for by itself.
  const alone = asks(candidate.id);
  const { kind, words } = held && !alone ? ON_HOLD : candidateWords(candidate, mission.status);
  const why = candidateWhy(candidate, mission.review);
  const tested = mission.checks.length > 0;
  const counted = countedTests(candidate.tests);
  const takeBack = async () => {
    if (await act(() => fleetApi.takeBack(mission.id, candidate.id)) && tested) toast({ title: t('先跑检查，通过了就撤回', 'The checks run first, then it is taken back') });
  };
  return <li>
    <p><time dateTime={candidate.at}>{clock(candidate.at, locale)}</time><Status kind={kind}>{t(...words)}</Status><AgentLink mission={mission} id={candidate.agentId} onPick={onPick} /></p>
    <small>
      {candidate.title === mission.agents[candidate.agentId]?.title ? null : <span>{candidate.title}</span>}
      <span title={candidate.files.join('\n')}>{t(`${candidate.files.length} 个文件`, many(candidate.files.length, 'file'))}</span>
      {why ? <span>{t(...why)}</span> : null}
      {candidate.checkedBy ? <span>{t('成员 ', 'agent ')}<AgentLink mission={mission} id={candidate.checkedBy} onPick={onPick} brief />{t(' 检查过', ' checked it')}</span> : null}
      <span className="fleet-acts">
        {candidate.receiptId ? <a className="fleet-act" href={fleetApi.receiptUrl(mission.id, candidate.receiptId)} target="_blank" rel="noreferrer" title={candidate.tests?.map(run => run.command).join('\n')}>{t('测试收据', 'Test receipt')}{counted ? ` ${counted}` : ''}</a> : null}
        {candidate.state === 'landed' && !goesBack(candidate) ? <AskFirst ask={takeBackAsk(mission, candidate)} buttonClassName="btn-reset fleet-act" disabled={busy} onYes={takeBack} /> : null}
        {alone || (candidate.why === 'review' && asks('review')) ? <button type="button" className="btn-reset fleet-act" onClick={onDecide}>{t('去回答', 'Answer')}</button> : null}
      </span>
    </small>
  </li>;
}

export function Landings(props: LandingsProps) {
  const { mission } = props;
  const { t } = useI18n();
  const candidates = Object.values(mission.candidates).sort((a, b) => b.at.localeCompare(a.at));
  return <>
    <Branch mission={mission} />
    {candidates.length ? <ul className="fleet-lines">{candidates.map(candidate => <Candidate key={candidate.id} {...props} candidate={candidate} />)}</ul>
      : <p className="fleet-calm">{mission.workspace?.base ? t('还没有改动。', 'No changes yet.') : t('这个任务只读，不会改文件。', 'This mission only reads. No file is changed.')}</p>}
  </>;
}
