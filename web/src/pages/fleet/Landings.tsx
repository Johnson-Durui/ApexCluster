// Changes on their way into the branch of the mission. The branch of the person is only touched by the button here.
import { toast } from '../../components/Toast';
import { Status } from '../../components/ui';
import { fleetApi, type CandidateRow, type MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { AgentLink } from './AgentLink';
import { CANDIDATE_WHY, CANDIDATE_WORDS, clock, many } from './fleetWords';
import { AskFirst } from './MissionControls';
import { useAct } from './useAct';

function Branch({ mission }: { mission: MissionState }) {
  const { t } = useI18n();
  const { act } = useAct();
  const { workspace, promoted } = mission;
  if (!workspace?.trunk) return null;
  const mine = workspace.branch ?? t('你的分支', 'your branch');
  const waiting = mission.totals.landed > 0 && (!promoted || promoted.commit !== workspace.tip);
  const state = waiting && promoted ? t(`还有新的改动没有合进 ${mine}`, `New changes are not in ${mine} yet`)
    : waiting ? t(`${mine} 还没有动过`, `${mine} is untouched`)
      : promoted ? t(`已经合进 ${mine}`, `Already in ${mine}`)
        : t('还没有改动落地', 'Nothing has landed yet');
  return <div className="fleet-branch">
    <p><span className="mono">{workspace.trunk}</span><small>{state}</small></p>
    {waiting ? <AskFirst buttonClassName="btn" label={t(`合进 ${mine}`, `Bring it into ${mine}`)} button={t(`合进 ${mine}`, `Bring it into ${mine}`)} yes={t('合进去', 'Bring it in')}
      question={t(`把已经落地的 ${mission.totals.landed} 处改动合进 ${mine}。`, `This brings ${many(mission.totals.landed, 'landed change')} into ${mine}.`)} onYes={() => act(() => fleetApi.promote(mission.id))} /> : null}
  </div>;
}

function Candidate({ mission, candidate, onPick }: { mission: MissionState; candidate: CandidateRow; onPick(agentId: string): void }) {
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  const { kind, words } = CANDIDATE_WORDS[candidate.state];
  const takeBack = async () => {
    if (await act(() => fleetApi.takeBack(mission.id, candidate.id))) toast({ title: t('先跑检查，通过了就撤回', 'The checks run first, then it is taken back') });
  };
  return <li>
    <p><Status kind={kind}>{t(...words)}</Status><AgentLink mission={mission} id={candidate.agentId} onPick={onPick} /></p>
    <small>
      {candidate.title === mission.agents[candidate.agentId]?.title ? null : <span>{candidate.title}</span>}
      <span title={candidate.files.join('\n')}>{t(`${candidate.files.length} 个文件`, many(candidate.files.length, 'file'))}</span>
      {candidate.why && candidate.state !== 'landed' ? <span>{t(...CANDIDATE_WHY[candidate.why])}</span> : null}
      {candidate.checkedBy ? <span>{t('检查过：', 'checked by ')}<AgentLink mission={mission} id={candidate.checkedBy} onPick={onPick} /></span> : null}
      <time dateTime={candidate.at}>{clock(candidate.at, locale)}</time>
      {candidate.receiptId ? <a className="fleet-act" href={fleetApi.receiptUrl(mission.id, candidate.receiptId)} target="_blank" rel="noreferrer">{t('收据', 'Receipt')}</a> : null}
      {candidate.state === 'landed' ? <button type="button" className="btn-reset fleet-act" disabled={busy} onClick={() => void takeBack()}>{t('撤回', 'Take back')}</button> : null}
    </small>
  </li>;
}

export function Landings({ mission, onPick }: { mission: MissionState; onPick(agentId: string): void }) {
  const { t } = useI18n();
  const candidates = Object.values(mission.candidates).sort((a, b) => b.at.localeCompare(a.at));
  return <>
    <Branch mission={mission} />
    {candidates.length ? <ul className="fleet-lines">{candidates.map(candidate => <Candidate key={candidate.id} mission={mission} candidate={candidate} onPick={onPick} />)}</ul>
      : <p className="fleet-calm">{mission.workspace?.base ? t('还没有改动。', 'No changes yet.') : t('这个任务只读，不会改文件。', 'This mission only reads. No file is changed.')}</p>}
  </>;
}
