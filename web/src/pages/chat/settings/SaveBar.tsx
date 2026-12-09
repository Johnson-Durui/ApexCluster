// The sticky settings save bar and the stale-draft prompt (BUILD-SPEC-B §6.4).
import { useI18n } from '../../../lib/i18n';
import { dirtyLabel } from './settingsDraft';

export function SettingsSaveBar({ dirty, saving, error, notice, onDiscard, onSave }: {
  dirty: number;
  saving: boolean;
  error: string;
  notice: string;
  onDiscard(): void;
  onSave(): void;
}) {
  const { locale, t } = useI18n();
  const stateText = locale === 'en'
    ? (dirty > 0 ? `${dirty} unsaved ${dirty === 1 ? 'change' : 'changes'}` : 'No unsaved changes')
    : dirtyLabel(dirty);

  return <div className="settings-save" role="group" aria-label={t('设置保存', 'Save settings')} data-dirty={dirty > 0 || undefined}>
    <div className="settings-save-state">
      <b>{stateText}</b>
      <small>{t('有执行中或等待中的任务时，运行层会拒绝保存。', 'Saving is paused while tasks are running or waiting.')}</small>
    </div>
    <div className="settings-save-feedback">
      {error ? <p className="chat-error settings-save-error" role="alert">{error}</p> : null}
      <p className="settings-notice" role="status">{notice}</p>
    </div>
    <div className="settings-save-actions">
      <button type="button" className="ghost compact" disabled={!dirty || saving} onClick={onDiscard}>{t('放弃更改', 'Discard')}</button>
      <button type="button" className="button primary" disabled={saving} onClick={onSave}>
        {saving ? t('保存并重载中…', 'Saving & reloading…') : t('保存设置', 'Save Settings')}
      </button>
    </div>
  </div>;
}

export function StaleDraftPrompt({ onRestore, onDiscard }: { onRestore(): void; onDiscard(): void }) {
  const { t } = useI18n();
  return <div className="settings-draft-prompt" role="status">
    <div>
      <b>{t('草稿基于较早读取的配置', 'Draft is based on an older configuration')}</b>
      <p>{t(
        '本机留有一份尚未保存的修改，但服务端配置在那之后已经变化。恢复草稿会用草稿内容覆盖表单，仍需保存才会生效；直接编辑表单则视为放弃这份草稿。',
        'A local unsaved draft exists, but server settings have changed since then. Restoring overwrites the form (save required to apply); editing the form discards this draft.',
      )}</p>
    </div>
    <div className="settings-draft-actions">
      <button type="button" className="button compact" onClick={onRestore}>{t('恢复草稿', 'Restore Draft')}</button>
      <button type="button" className="ghost compact" onClick={onDiscard}>{t('放弃草稿', 'Discard Draft')}</button>
    </div>
  </div>;
}
