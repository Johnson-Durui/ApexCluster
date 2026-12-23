// One quiet control for the question "who works on it": the workbench chooses, one model, or several together.
// The choice is kept where it always was (useChatSend: run mode, direct target, team), so what is sent has not changed.
import type { Dispatch, SetStateAction } from 'react';
import Popover from '../../../components/Popover';
import { Icon } from '../../../components/ui';
import type { ApiChatConfiguration, ChatRecord, ChatTeamConfiguration, DriverCapability } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';
import type { Observatory } from '../observatoryModel';
import { PipelineComposerControls } from '../pipeline/PipelineComposerControls';
import { CollabPanel, CustomTeamEditor, SeatChanges } from './CollabPopover';
import { botDisplayName, type SmartRouteTarget } from './SmartRouteControls';
import { enterCustomTeamMode, selectLeadModel, shortAgentLabel, type TeamDraft, type TeamValidationResult } from './teamConfig';

/** auto: the workbench chooses · one: a single model · plan, steps, own: several together, in three ways. */
export type Way = 'auto' | 'one' | 'plan' | 'steps' | 'own';

const BOTS = ['grokbot', 'muse'] as const;
const isBot = (id: string): id is (typeof BOTS)[number] => id === 'grokbot' || id === 'muse';

export function wayOf(target: SmartRouteTarget, mode: 'normal' | 'pipeline', team?: TeamDraft): Way {
  if (isBot(target)) return 'one';
  if (target === 'fabel') return 'plan';
  if (mode === 'pipeline') return 'steps';
  if (team?.mode !== 'custom') return 'auto';
  return team.delegation === 'none' && !team.members.length ? 'one' : 'own';
}

export interface WhoWorksProps {
  /** No chat yet: everything can be chosen. In a chat, only who answers the next message. */
  fresh: boolean;
  fixedDemo: boolean;
  chat: ChatRecord | null;
  capabilities: DriverCapability[];
  model: Observatory;
  target: SmartRouteTarget;
  onTarget(target: SmartRouteTarget): void;
  mode: 'normal' | 'pipeline';
  onMode(mode: 'normal' | 'pipeline'): void;
  preset: string;
  onPreset(preset: string): void;
  auto: boolean;
  onAuto(auto: boolean): void;
  configuration?: ApiChatConfiguration;
  workspaceGranted: boolean;
  teamConfiguration?: ChatTeamConfiguration | null;
  teamDraft: TeamDraft;
  onTeamDraft: Dispatch<SetStateAction<TeamDraft>>;
  teamValidation?: TeamValidationResult;
  disabled: boolean;
}

/** The panel, separate from its button for the tests. */
export function WhoPanel(props: WhoWorksProps) {
  const { t } = useI18n();
  const { fresh, chat, target, onTarget, onMode, teamConfiguration, teamDraft, onTeamDraft, disabled } = props;
  const way = fresh ? wayOf(target, props.mode, teamDraft) : wayOf(target, 'normal');
  const models = fresh && teamConfiguration?.supported ? [...teamConfiguration.options].sort((a, b) => Number(b.available) - Number(a.available)) : [];
  const together = way === 'plan' || way === 'steps' || way === 'own';
  const plainTeam = () => { onMode('normal'); onTeamDraft(draft => draft.mode === 'default' ? draft : { ...draft, mode: 'default' }); };

  const alone = (id: string) => {
    if (isBot(id)) { plainTeam(); onTarget(id); return; }
    onTarget('auto'); onMode('normal');
    onTeamDraft(draft => ({ ...selectLeadModel(draft, id, teamConfiguration), delegation: 'none', members: [], allowLeadWrite: true }));
  };
  const choose = (next: Way) => {
    if (next === way) return;
    if (next === 'auto') { plainTeam(); onTarget('auto'); }
    else if (next === 'one') alone(models.find(item => item.available)?.id ?? BOTS[0]);
    else if (next === 'plan') { plainTeam(); onTarget('fabel'); }
    else if (next === 'steps') { plainTeam(); onTarget('auto'); onMode('pipeline'); }
    else { onTarget('auto'); onMode('normal'); onTeamDraft(draft => ({ ...enterCustomTeamMode(draft, teamConfiguration), delegation: draft.delegation === 'none' ? 'proactive' : draft.delegation })); }
  };
  const Choice = ({ value, title, children, group = 'who' }: { value: Way; title: string; children: string; group?: string }) => <label className="who-way">
    <input type="radio" name={group} checked={value === way || (group === 'who' && value === 'plan' && together)} disabled={disabled} onChange={() => choose(value)} />
    <span><b>{title}</b><small>{children}</small></span>
  </label>;

  return <div className="who">
    <h2>{fresh ? t('谁来做', 'Who works on it') : t('这一句谁来答', 'Who answers this message')}</h2>
    <div role="radiogroup" aria-label={t('谁来做', 'Who works on it')}>
      {Choice({ value: 'auto', title: t('自动选', 'Choose for me'), children: t('按内容挑人。改动大一点，会再请一个没写过它的来检查。', 'Picked by what you ask. Larger changes are also looked at by one that did not write them.') })}
      {fresh && way === 'auto' ? <SeatChanges changes={teamConfiguration?.defaultRoster.changes} /> : null}
      {Choice({ value: 'one', title: t('指定一个', 'One model'), children: t('只有它来做，没有别人检查。', 'It works alone, nobody else looks at the result.') })}
      {way === 'one' ? <select className="who-one" aria-label={t('选一个模型', 'Choose a model')} disabled={disabled} value={isBot(target) ? target : teamDraft.leadModel} onChange={event => alone(event.target.value)}>
        {models.map(item => <option key={item.id} value={item.id} disabled={!item.available}>{shortAgentLabel(item.label)}{item.available ? '' : ` · ${item.reason ?? t('不可用', 'not available')}`}</option>)}
        {BOTS.map(id => <option key={id} value={id}>{botDisplayName(id)} · {t('只问答，不改文件', 'answers only, changes no files')}</option>)}
      </select> : null}
      {Choice({ value: 'plan', title: t('几个一起', 'Several together'), children: t('分头做，再合到一起。', 'They split the work and put it together.') })}
    </div>
    {together && fresh ? <div className="who-together" role="radiogroup" aria-label={t('怎么一起做', 'How they work together')}>
      {Choice({ group: 'who-how', value: 'plan', title: t('先排分工', 'Plan first'), children: t('先写一张谁做什么的单子，你看过再开始。', 'A list of who does what. You read it before they start.') })}
      {Choice({ group: 'who-how', value: 'steps', title: t('一步一步来', 'Step by step'), children: t('方案、你同意、改代码、另一家检查、你收货。', 'Plan, your yes, the change, a check by another vendor, your acceptance.') })}
      {way === 'steps' ? <PipelineComposerControls configuration={props.configuration} preset={props.preset} auto={props.auto} disabled={disabled} workspaceGranted={props.workspaceGranted} onPreset={props.onPreset} onAuto={props.onAuto} /> : null}
      {Choice({ group: 'who-how', value: 'own', title: t('自己挑人', 'Pick them yourself'), children: t('谁带头、谁写、谁检查，都由你定。', 'You decide who leads, who writes and who checks.') })}
      {way === 'own' ? <div className="who-own"><CustomTeamEditor teamConfiguration={teamConfiguration} teamDraft={teamDraft} onTeamDraft={onTeamDraft} teamValidation={props.teamValidation} disabled={disabled} /></div> : null}
    </div> : null}
    {chat ? <div className="who-members"><CollabPanel {...props} demo={false} /></div> : null}
  </div>;
}

export function WhoWorks(props: WhoWorksProps) {
  const { t } = useI18n();
  const { fresh, chat, target, teamConfiguration, teamDraft, teamValidation } = props;
  if (props.fixedDemo) {
    return <Popover label={t('谁来做', 'Who works on it')} placement="up" align="end" buttonClassName="c-pill who-pill" panelClassName="collab-pop" button={<><b>{t('预设的一组', 'A prepared team')}</b><Icon name="chevron-down" size={12} /></>}>
      <CollabPanel {...props} demo />
    </Popover>;
  }
  const way = fresh ? wayOf(target, props.mode, teamDraft) : wayOf(target, 'normal');
  const lead = teamConfiguration?.options.find(item => item.id === teamDraft.leadModel);
  const words = {
    auto: chat?.team ? shortAgentLabel(chat.team.lead.label) : t('自动选', 'Choose for me'),
    one: isBot(target) ? botDisplayName(target) : lead ? shortAgentLabel(lead.label) : t('指定一个', 'One model'),
    plan: t('先排分工', 'Plan first'),
    steps: t('一步一步来', 'Step by step'),
    own: t(`自己挑的 ${teamDraft.members.length + 1} 个`, `Your own ${teamDraft.members.length + 1}`),
  }[way];
  const problem = way === 'own' && teamValidation && !teamValidation.valid ? teamValidation.error : undefined;
  return <Popover label={t('谁来做', 'Who works on it')} placement="up" align="end" buttonClassName={`c-pill who-pill${problem ? ' is-wrong' : ''}`} buttonTitle={problem} panelClassName="collab-pop who-pop"
    button={<><span className="who-key">{t('谁来做', 'Who')}</span><b>{words}</b><Icon name="chevron-down" size={12} /></>}>
    <WhoPanel {...props} />
  </Popover>;
}
