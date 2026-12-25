// Which model does which part, and who pays for it.
import type { AgentRole, Profile, RunnerInfo } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { vendorName } from '../../lib/vendors';
import { ROLE_WORDS, RUNNER_WORDS, type Pair } from './fleetWords';
import { payers, ROLES, seatFrom, seatKey, type Payer } from './missionPlan';

export const PAYER_WORDS: Record<Payer, Pair> = {
  'api-key': ['API 密钥，按量付费', 'API key, pay as you go'],
  subscription: ['订阅，用你的额度', 'Subscription, uses your quota'],
  nothing: ['不花钱', 'Costs nothing'],
};

/** The names of the models' makers say nothing to most people. Another one stands as it is. */
const EFFORT_WORDS: Record<string, Pair> = {
  low: ['想得浅', 'Low effort'],
  medium: ['想得适中', 'Medium effort'],
  high: ['想得深', 'High effort'],
  xhigh: ['想得更深', 'Extra effort'],
  max: ['想得最深', 'Full effort'],
};

export function ProfileFields({ profile, runners, onChange }: { profile: Profile; runners: RunnerInfo[]; onChange(profile: Profile): void }) {
  const { t } = useI18n();
  const change = (role: AgentRole, key: string) => {
    const seat = seatFrom(key, runners);
    if (seat) onChange({ ...profile, [role]: seat });
  };
  // Paid the same way for all, it is said once below them.
  const paid = payers(profile, runners);
  const same = paid.length === 1 ? paid[0]! : null;
  return <><ul className="fleet-seats">
    {ROLES.map(role => {
      const seat = profile[role];
      const runner = runners.find(item => item.kind === seat.runner);
      const efforts = runner?.models.find(model => model.id === seat.model)?.efforts ?? [];
      const name = t(...ROLE_WORDS[role]);
      const notes = [runner && !same ? t(...PAYER_WORDS[runner.paidBy]) : '', seat.runner === 'codex' ? t('能读到文件夹以外的文件', 'can read files outside the folder') : ''].filter(Boolean);
      return <li key={role}>
        <b>{name}</b>
        <select aria-label={t(`${name}用的模型`, `Model of the ${name.toLowerCase()}`)} value={seatKey(seat)} onChange={event => change(role, event.target.value)}>
          {runners.map(item => <optgroup key={item.kind} disabled={!item.ok} label={`${t(...RUNNER_WORDS[item.kind])} · ${item.ok ? t(...PAYER_WORDS[item.paidBy]) : item.reason ?? t('不能用', 'Not available')}`}>
            {item.models.map(model => <option key={model.id} value={seatKey({ runner: item.kind, model: model.id })}>{vendorName(model.family)} · {model.id}</option>)}
          </optgroup>)}
        </select>
        {efforts.length > 1 ? <select className="fleet-effort" aria-label={t(`${name}想多深`, `Effort of the ${name.toLowerCase()}`)} value={seat.effort} onChange={event => onChange({ ...profile, [role]: { ...seat, effort: event.target.value } })}>
          {efforts.map(effort => <option key={effort} value={effort}>{t(...EFFORT_WORDS[effort] ?? [effort, effort])}</option>)}
        </select> : <span />}
        {notes.length ? <small>{notes.join(t('，', ', '))}</small> : null}
      </li>;
    })}
  </ul>{same ? <small className="fleet-note">{t(...PAYER_WORDS[same])}</small> : null}</>;
}
