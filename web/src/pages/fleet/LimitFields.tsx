// The exact numbers behind a size, for a new mission and for one that runs.
import { useState } from 'react';
import { HARD_LIMITS } from '../../../../src/fleet/types';
import { Modal } from '../../components/ui';
import { fleetApi, type Limits, type MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { short } from './fleetWords';
import { LIMIT_KEYS, LIMIT_WORDS, wrongLimits } from './missionPlan';
import { useAct } from './useAct';

export function LimitFields({ limits, hard, onChange }: { limits: Limits; hard: Limits; onChange(limits: Limits): void }) {
  const { t, locale } = useI18n();
  const wrong = wrongLimits(limits, hard);
  return <div className="fleet-limits">
    {LIMIT_KEYS.map(key => {
      const bad = wrong.includes(key);
      const most = (hard[key] ?? 0).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US');
      return <label key={key}>
        <span>{t(...LIMIT_WORDS[key])}</span>
        <input type="number" inputMode="numeric" min={key === 'usd' ? 0.01 : 1} max={hard[key] ?? undefined} step={key === 'usd' ? 'any' : 1} aria-invalid={bad || undefined}
          value={limits[key] ?? ''} placeholder={key === 'usd' ? t('不设', 'No limit') : undefined}
          onChange={event => onChange({ ...limits, [key]: event.target.value === '' ? key === 'usd' ? null : 0 : Number(event.target.value) })} />
        {key === 'tokens' && !bad && limits.tokens >= 10_000 ? <small>{short(limits.tokens, locale)}</small> : null}
        {bad ? <small className="bad-text">{t(`1 到 ${most}`, `1 to ${most}`)}</small> : null}
      </label>;
    })}
  </div>;
}

export function LimitsDialog({ mission, onClose }: { mission: MissionState; onClose(): void }) {
  const { t } = useI18n();
  const { busy, act } = useAct();
  /** What the person saw. Only what was changed against that goes out: another window may have changed the others meanwhile. */
  const [before] = useState(mission.limits);
  const [limits, setLimits] = useState(before);
  const changed = Object.fromEntries(LIMIT_KEYS.filter(key => limits[key] !== before[key]).map(key => [key, limits[key]])) as Partial<Limits>;
  const save = async () => { if (await act(() => fleetApi.setLimits(mission.id, changed))) onClose(); };
  return <Modal title={t('改上限', 'Change the limits')} onClose={onClose} footer={<>
    <button type="button" className="btn" onClick={onClose}>{t('不改', 'Leave them')}</button>
    <button type="button" className="btn primary" disabled={busy || !Object.keys(changed).length || wrongLimits(limits, HARD_LIMITS).length > 0} onClick={() => void save()}>{t('保存', 'Save')}</button>
  </>}>
    <LimitFields limits={limits} hard={HARD_LIMITS} onChange={setLimits} />
  </Modal>;
}
