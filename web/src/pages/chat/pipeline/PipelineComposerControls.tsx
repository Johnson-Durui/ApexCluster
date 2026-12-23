// The steps of a pipeline, chosen in the composer (WhoWorks): which prepared team, and whether it stops to ask.
import type { ApiChatConfiguration } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';

type PresetItem = ApiChatConfiguration['presets'][number];

export const isPresetSelectable = (item: PresetItem): boolean => item.available || item.architectureAvailable === true;
export const isArchitectureOnlyPreset = (item: PresetItem): boolean => !item.available && item.architectureAvailable === true;

export function PipelineComposerControls({ configuration, preset, auto, disabled, workspaceGranted, onPreset, onAuto }: {
  configuration?: ApiChatConfiguration;
  preset: string;
  auto: boolean;
  disabled: boolean;
  workspaceGranted: boolean;
  onPreset: (preset: string) => void;
  onAuto: (auto: boolean) => void;
}) {
  const { t } = useI18n();
  const presets = configuration?.presets ?? [];
  const selected = presets.find(item => item.id === preset);
  const planOnly = selected && isArchitectureOnlyPreset(selected);
  return <fieldset className="who-steps" disabled={disabled}>
    <legend className="sr-only">{t('一步一步来', 'Step by step')}</legend>
    <label className="who-preset"><span>{t('用哪一组', 'Which team')}</span><select value={preset} onChange={event => onPreset(event.target.value)}>
      <option value="">{t('选一组', 'Choose a team')}</option>
      {presets.map(item => <option key={item.id} value={item.id} disabled={!isPresetSelectable(item)}>
        {item.id}{item.available ? '' : item.architectureAvailable ? t('（只能写方案）', ' (plan only)') : t(`（${item.reason ?? '不可用'}）`, ` (${item.reason ?? 'not available'})`)}
      </option>)}
    </select></label>
    <label className="who-check"><input type="checkbox" checked={auto} onChange={event => onAuto(event.target.checked)} />{t('不用停下来等我同意', 'Do not stop and wait for my yes')}</label>
    {planOnly ? <p className="who-note" role="status">{t('这一组现在只能写到方案：', 'This team can only write the plan for now: ')}{selected.reason ?? t('改代码和检查要来自两家厂商。', 'writing and checking need two vendors.')}</p> : null}
    {!workspaceGranted ? <p className="who-note"><b aria-hidden="true">! </b>{t('先选一个项目文件夹', 'Choose a project folder first')}</p> : null}
  </fieldset>;
}
