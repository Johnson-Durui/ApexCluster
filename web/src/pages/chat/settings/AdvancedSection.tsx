// 高级 JSON 配置 (#env-advanced): edit the full settings JSON, then apply it to the form (saving is separate).
export function AdvancedSection({ value, onValue, onApply }: { value: string; onValue(next: string): void; onApply(): void }) {
  return <section className="panel settings-card" id="env-advanced" aria-labelledby="env-advanced-heading">
    <details className="advanced-settings">
      <summary><h2 id="env-advanced-heading">高级 JSON 配置</h2></summary>
      <p className="muted">全部设置都在这里，包括上面没有的，例如超时和输出上限。先点“应用”，再存。</p>
      <textarea className="mono" aria-label="高级 JSON 配置" rows={18} spellCheck={false} value={value} onChange={event => onValue(event.target.value)} />
      <button type="button" className="button compact" onClick={onApply}>应用 JSON</button>
    </details>
  </section>;
}
