// Who set which rule. Those below a manager follow what it set, so the person sees that apart from the own rules and can end it.
import type { ReactNode } from 'react';
import { fleetApi, type MissionState, type RuleRow } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { AgentLink } from './AgentLink';
import { isOver } from './pulse';
import { SayBox } from './SayBox';
import { useAct } from './useAct';

export function Rules({ mission, onPick }: { mission: MissionState; onPick(agentId: string): void }) {
  const { t } = useI18n();
  const { busy, act } = useAct();
  const rules = Object.values(mission.rules);
  const active = rules.filter(rule => rule.status === 'active');
  const from = (kind: RuleRow['origin']['kind']) => active.filter(rule => rule.origin.kind === kind);
  const terms = Object.values(mission.terms);
  const revoke = (rule: RuleRow) => act(() => fleetApi.revokeRule(mission.id, rule.id));
  /** From then on it counts as said by the owner: a new rule takes the place of the old. */
  const adopt = async (rule: RuleRow) => { if (await act(() => fleetApi.addRule(mission.id, rule.text, rule.scope))) await revoke(rule); };

  const line = (rule: RuleRow, words: ReactNode, actions: ReactNode) => <li key={rule.id} data-origin={rule.origin.kind}>
    <p>{rule.text}</p>
    <small>{words}{rule.scope && rule.scope !== mission.order[0] ? <span>{t('只管', 'only for')} <AgentLink mission={mission} id={rule.scope} onPick={onPick} /> {t('和它下面的成员', 'and those below')}</span> : null}{actions}</small>
  </li>;
  const quoted = (rule: RuleRow) => rule.origin.kind !== 'agent' && rule.origin.quote && rule.origin.quote !== rule.text ? <span>{t(`原话：「${rule.origin.quote}」`, `In your words: “${rule.origin.quote}”`)}</span> : null;
  const revokeButton = (rule: RuleRow) => <button type="button" className="btn-reset fleet-act" disabled={busy} onClick={() => void revoke(rule)}>{t('撤销', 'Revoke')}</button>;

  const yours = from('owner');
  const program = from('program');
  const managers = from('agent');
  return <>
    <section className="fleet-section">
      <h3>{t('你定的', 'Set by you')}</h3>
      {yours.length ? <ul className="fleet-lines">{yours.map(rule => line(rule, quoted(rule), revokeButton(rule)))}</ul> : <p className="fleet-calm">{t('你还没有定规则。', 'You have set no rules.')}</p>}
    </section>
    {managers.length ? <section className="fleet-section">
      <h3>{t('负责人定的', 'Set by managers')}<em>{t('不是你说的，下面的成员会照做', 'not yours, but in force below')}</em></h3>
      <ul className="fleet-lines">{managers.map(rule => line(rule,
        rule.origin.kind === 'agent' ? <><AgentLink mission={mission} id={rule.origin.agentId} onPick={onPick} />{rule.origin.quote ? <span>{t(`依据你说的：「${rule.origin.quote}」`, `Rests on your words: “${rule.origin.quote}”`)}</span> : null}{rule.origin.reason ? <span>{rule.origin.reason}</span> : null}</> : null,
        <><button type="button" className="btn-reset fleet-act" disabled={busy} onClick={() => void adopt(rule)}>{t('算我定的', 'Count it as mine')}</button>{revokeButton(rule)}</>))}</ul>
    </section> : null}
    {program.length ? <section className="fleet-section">
      <h3>{t('程序定的', 'Set by the program')}</h3>
      <ul className="fleet-lines">{program.map(rule => line(rule, null, null))}</ul>
    </section> : null}
    {terms.length ? <section className="fleet-section">
      <h3>{t('成员造的词', 'Words the agents made up')}</h3>
      <dl className="fleet-terms">{terms.map(term => <div key={term.term}><dt>{term.term}</dt><dd>{term.meaning}</dd></div>)}</dl>
    </section> : null}
    {isOver(mission) ? null : <div className="fleet-foot"><SayBox label={t('加一条规则', 'Add a rule')} placeholder={t('加一条所有成员都要守的规则…', 'Add a rule for every agent…')} button={t('加上', 'Add')} disabled={busy} onSend={text => act(() => fleetApi.addRule(mission.id, text, null))} /></div>}
  </>;
}
