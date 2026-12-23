// The bar that saves the settings, there only while something is not saved or was just saved, and the question about an old draft.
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
  if (!dirty && !saving && !error && !notice) return null;
  const stateText = locale === 'en'
    ? (dirty > 0 ? `${dirty} unsaved ${dirty === 1 ? 'change' : 'changes'}` : 'No unsaved changes')
    : dirtyLabel(dirty);

  return <div className="settings-save" role="group" aria-label={t('设置保存', 'Save settings')} data-dirty={dirty > 0 || undefined}>
    <div className="settings-save-state">
      <b>{stateText}</b>
      <small>{t('有任务在做的时候存不了。', 'Cannot be saved while a task is running.')}</small>
    </div>
    <div className="settings-save-feedback">
      {error ? <p className="chat-error settings-save-error" role="alert">{error}</p> : null}
      <p className="settings-notice" role="status">{notice}</p>
    </div>
    <div className="settings-save-actions">
      <button type="button" className="ghost compact" disabled={!dirty || saving} onClick={onDiscard}>{t('不改了', 'Discard')}</button>
      <button type="button" className="button primary" disabled={saving} onClick={onSave}>
        {saving ? t('正在存…', 'Saving…') : t('存', 'Save')}
      </button>
    </div>
  </div>;
}

export function StaleDraftPrompt({ onRestore, onDiscard }: { onRestore(): void; onDiscard(): void }) {
  const { t } = useI18n();
  return <div className="settings-draft-prompt" role="status">
    <div>
      <b>{t('有一份没存的旧草稿', 'There is an old draft that was not saved')}</b>
      <p>{t(
        '写它之后，设置又变过。用草稿会覆盖下面的内容，还要再点“存”才算数。直接改下面的内容，草稿就作废。',
        'The settings have changed since it was written. Using it replaces what is below, and it still has to be saved. If you edit below, the draft is dropped.',
      )}</p>
    </div>
    <div className="settings-draft-actions">
      <button type="button" className="button compact" onClick={onRestore}>{t('用草稿', 'Use the draft')}</button>
      <button type="button" className="ghost compact" onClick={onDiscard}>{t('不要草稿', 'Drop the draft')}</button>
    </div>
  </div>;
}
