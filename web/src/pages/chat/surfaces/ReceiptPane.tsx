// The till: tick what should be checked, watch the receipt come out, keep the earlier ones at hand.
// The paper is components/receipt; this file is what stands around it.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { claimIn } from '../../../../../receipt/src/claim.mjs';
import { Receipt, receiptAsText, receiptForAgent, RunningReceipt, useReceiptWords } from '../../../components/receipt/Receipt';
import { printReceipt, saveReceiptPicture } from '../../../components/receipt/save';
import { Icon, Modal } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useI18n } from '../../../lib/i18n';
import { receiptsApi, type ReceiptEntry, type ReceiptOverview, type ReceiptReading, type ReceiptRecord } from '../../../lib/receipts';
import { dispatchInjectPrompt, dispatchOpenFolderPicker, type ReceiptStatus } from './types';
import './till.css';

const LOOK_AGAIN_MS = 700;

export interface ReceiptPaneProps {
  workspaceId?: string;
  workspaceName?: string;
  /** The receipt of this chat's own finished run (RECEIPT.json), made from its proof. */
  runUrl?: string;
  /** The last thing an agent said here. The sentence that claims something is offered for the paper. */
  lastWords?: string;
  lastWordsAt?: string;
  onStatus?(status: ReceiptStatus | undefined): void;
}

const explain = (cause: unknown) => cause instanceof Error && cause.message ? cause.message : String(cause);

export function ReceiptPane({ workspaceId, workspaceName, runUrl, lastWords, lastWordsAt = '', onStatus }: ReceiptPaneProps) {
  const { t, locale } = useI18n();
  const w = useReceiptWords();
  const [overview, setOverview] = useState<ReceiptOverview | null>(null);
  const [run, setRun] = useState<ReceiptRecord | null>(null);
  const [open, setOpen] = useState('new'); // 'new', 'run', or the id of a receipt
  const [reading, setReading] = useState<ReceiptReading | null>(null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [always, setAlways] = useState(false);
  const saidAt = useRef(lastWordsAt);
  saidAt.current = lastWordsAt;

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!workspaceId) return null;
    const next = await receiptsApi.overview(workspaceId, signal);
    if (!signal?.aborted) setOverview(next);
    return next;
  }, [workspaceId]);

  useEffect(() => {
    const controller = new AbortController();
    setOverview(null);
    setOpen('new');
    setError('');
    load(controller.signal).then(next => {
      const newest = next?.receipts[0];
      // Something was said since the last receipt: then the next step is a new one, not the old paper.
      if (newest && !controller.signal.aborted && (newest.state === 'running' || newest.startedAt > saidAt.current)) setOpen(current => current === 'new' ? newest.id : current);
    })
      .catch(cause => { if (!controller.signal.aborted) setError(explain(cause)); });
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!runUrl) { setRun(null); return; }
    const controller = new AbortController();
    api.get<ReceiptRecord>(runUrl, controller.signal).then(record => { setRun(record); setOpen('run'); }).catch(() => undefined);
    return () => controller.abort();
  }, [runUrl]);

  useEffect(() => {
    setFresh(false);
    setReading(null);
    if (!workspaceId || open === 'new' || open === 'run') return;
    const controller = new AbortController();
    let timer: number | undefined;
    let printing = false;
    const look = async () => {
      try {
        const next = await receiptsApi.read(workspaceId, open, controller.signal);
        if (controller.signal.aborted) return;
        setReading(next);
        setError('');
        if (next.entry.state === 'running') printing = true;
        else if (printing) { printing = false; setFresh(true); void load(controller.signal).catch(() => undefined); }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(explain(cause));
      }
      if (printing) timer = window.setTimeout(() => void look(), LOOK_AGAIN_MS);
    };
    void look();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [workspaceId, open, load]);

  const newest = overview?.receipts[0];
  const status = reading?.entry.state === 'running' || newest?.state === 'running' ? 'running' : newest?.verdict;
  useEffect(() => onStatus?.(status), [status, onStatus]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await work(); } catch (cause) { setError(explain(cause)); } finally { setBusy(false); }
  };
  const print = (checks: string[], claim: string, by: string) => act(async () => {
    const entry = await receiptsApi.order(workspaceId!, { checks, ...(claim ? { claim } : {}), ...(by ? { by } : {}), lang: locale });
    setOverview(current => current && { ...current, receipts: [entry, ...current.receipts] });
    setOpen(entry.id);
  });
  const stop = () => act(async () => { setReading(await receiptsApi.stop(workspaceId!, open)); await load(); });

  const record = open === 'run' ? run : reading?.record;
  const running = reading?.entry.state === 'running';
  let paper: ReactNode;
  if (open === 'run' && run) paper = <Finished record={run} fresh={false} />;
  else if (!workspaceId) paper = <Blank title={t('还没有代码', 'No code yet')} action={t('选文件夹', 'Choose a folder')} onAction={dispatchOpenFolderPicker} note={t('不需要密钥，也不会改动你的文件', 'No key needed. Your files are not touched.')}>
    {t('选一个 git 仓库，给它现在的代码开一张收据：检查在一份干净的副本里跑，跑成什么样，纸上就写什么。', 'Choose a git repository and print a receipt for its code as it is now. The checks run in a clean copy, and the paper says how they really ended.')}
  </Blank>;
  else if (open !== 'new' && reading) paper = running
    ? <div className="till-roll"><RunningReceipt record={reading.record} since={reading.since} /><Printer note={t('正在打印', 'Printing')} working><button type="button" className="till-button" disabled={busy} onClick={() => void stop()}>{t('停止', 'Stop')}</button></Printer></div>
    : reading.record && reading.entry.state === 'done'
      ? <Finished record={reading.record} fresh={fresh} altered={!reading.intact} onAgain={() => setOpen('new')} page={receiptsApi.pageUrl(workspaceId, open)} onAlways={() => setAlways(true)} />
      : <Blank title={t('没有开出收据', 'No receipt')} action={t('再试一次', 'Try again')} onAction={() => setOpen('new')}>{reading.entry.problem ?? t('打印中途停了。', 'It stopped before anything was printed.')}</Blank>;
  else if (overview?.problem) {
    const { code, detail } = overview.problem;
    paper = <Blank title={t('没有开出收据', 'No receipt')} action={t('换一个文件夹', 'Choose another folder')} onAction={dispatchOpenFolderPicker}>{(w.problems as Record<string, (detail: string) => string>)[code]?.(detail) ?? detail}</Blank>;
  } else if (overview && open === 'new') paper = <OrderSlip key={workspaceId} workspaceId={workspaceId} name={workspaceName} overview={overview} suggestion={claimIn(lastWords ?? '') ?? ''} busy={busy} onPrint={print} />;

  return <section className="till" aria-label={t('收据', 'Receipts')} aria-busy={running || undefined}>
    {overview?.receipts.length || run ? <nav className="till-pile" aria-label={t('以前的收据', 'Earlier receipts')}>
      {workspaceId && !overview?.problem ? <button type="button" className="till-new" aria-pressed={open === 'new'} onClick={() => setOpen('new')}><Icon name="plus" size={14} />{t('开一张', 'New')}</button> : null}
      {run ? <Stub active={open === 'run'} tone={run.verdict} label={w.stamp[run.verdict]} when={t('这次任务', 'This run')} onOpen={() => setOpen('run')} /> : null}
      {overview?.receipts.map(entry => <EntryStub key={entry.id} entry={entry} active={open === entry.id} onOpen={() => setOpen(entry.id)} />)}
    </nav> : null}
    <div className="till-desk">
      {error ? <p className="till-error" role="alert">{error}</p> : null}
      {paper ?? (error ? null : <p className="till-wait" role="status">{t('正在读取…', 'Loading…')}</p>)}
      <p className="sr-only" role="status">{fresh && record ? `${w.title}：${w.stamp[record.verdict]}` : ''}</p>
    </div>
    {always ? <EveryTime checks={record?.checks.map(check => check.command) ?? overview?.checks ?? []} onClose={() => setAlways(false)} /> : null}
  </section>;
}

function Stub({ active, tone, label, when, title, onOpen }: { active: boolean; tone: string; label: string; when: string; title?: string; onOpen(): void }) {
  return <button type="button" className={`till-stub is-${tone}`} aria-pressed={active} title={title} onClick={onOpen}><b>{label}</b><span>{when}</span></button>;
}

function EntryStub({ entry, active, onOpen }: { entry: ReceiptEntry; active: boolean; onOpen(): void }) {
  const { t, locale } = useI18n();
  const w = useReceiptWords();
  const at = new Date(entry.startedAt);
  const today = at.toDateString() === new Date().toDateString();
  const when = at.toLocaleString(locale === 'en' ? 'en-GB' : 'zh-CN', { ...(today ? {} : { month: 'numeric', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hour12: false });
  return <Stub active={active} tone={entry.state === 'running' ? 'running' : entry.verdict ?? 'none'} label={entry.state === 'running' ? w.running : entry.verdict ? w.stamp[entry.verdict] : t('没开成', 'None')}
    when={entry.source === 'terminal' ? `${when} ${t('终端', 'terminal')}` : when} title={entry.checks.join('\n')} onOpen={onOpen} />;
}

/** The printer below the paper: its buttons are the only controls that change something. */
function Printer({ note, working, children }: { note?: ReactNode; working?: boolean; children?: ReactNode }) {
  return <div className="till-printer" data-working={working || undefined}>{note ? <p>{note}</p> : <span />}<div className="till-keys">{children}</div></div>;
}

function Blank({ title, children, action, onAction, note }: { title: string; children: ReactNode; action: string; onAction(): void; note?: string }) {
  const w = useReceiptWords();
  return <div className="till-roll"><article className="receipt" data-verdict="running" lang={w.lang}><div className="receipt-paper">
    <p className="receipt-title">{w.title}</p>
    <p className="receipt-shop">{title}</p>
    <hr className="receipt-rule" />
    <p className="till-text">{children}</p>
  </div></article>
  <Printer note={note}><button type="button" className="till-button is-main" onClick={onAction}>{action}</button></Printer></div>;
}

interface Saved { off: string[]; own: string[] }
const slipKey = (workspaceId: string) => `apex.receipt.order.${workspaceId}`;
function readOrder(workspaceId: string): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(slipKey(workspaceId)) ?? '') as Partial<Saved>;
    const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    return { off: list(saved.off), own: list(saved.own) };
  } catch { return { off: [], own: [] }; }
}

/** The order, on the same paper: what to run, what the agent said, who wrote the code. */
export function OrderSlip({ workspaceId, name, overview, suggestion, busy, onPrint }: {
  workspaceId: string; name?: string; overview: ReceiptOverview; suggestion: string; busy: boolean; onPrint(checks: string[], claim: string, by: string): void;
}) {
  const { t } = useI18n();
  const w = useReceiptWords();
  const [saved, setSaved] = useState(() => readOrder(workspaceId));
  const [draft, setDraft] = useState('');
  // Until somebody types here, the line follows what the agent says.
  const [written, setClaim] = useState<string | null>(null);
  const claim = written ?? suggestion;
  const [by, setBy] = useState('');
  const own = saved.own.filter(check => !overview.checks.includes(check));
  const typed = draft.trim();
  const chosen = [...new Set([...[...overview.checks, ...own].filter(check => !saved.off.includes(check)), ...(typed ? [typed] : [])])];
  const keep = (next: Saved) => {
    setSaved(next);
    try { localStorage.setItem(slipKey(workspaceId), JSON.stringify(next)); } catch { /* private window: only for now */ }
  };
  const add = () => { if (typed) { keep({ off: saved.off.filter(check => check !== typed), own: overview.checks.includes(typed) ? own : [...new Set([...own, typed])] }); setDraft(''); } };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!chosen.length || busy) return;
    add();
    onPrint(chosen, claim.trim(), by.trim());
  };

  return <form className="till-roll" onSubmit={submit}>
    <article className="receipt" data-verdict="running" lang={w.lang}><div className="receipt-paper">
      <p className="receipt-title">{w.title}</p>
      {name ? <p className="receipt-shop">{name}</p> : null}
      <p className="receipt-center">{t('还没打印。先选要跑的检查。', 'Not printed yet. Choose what to run.')}</p>
      <hr className="receipt-rule" />
      <div className="receipt-row"><span>{w.code}</span><Dots /><span className="receipt-right">{t('现在这一份，含未提交的改动', 'as it is now, uncommitted work too')}</span></div>
      <div className="receipt-row"><span>{t('安装', 'Install')}</span><Dots /><span className="receipt-right">{overview.setup ?? t('没有锁文件，不安装', 'nothing: there is no lock file')}</span></div>
      <hr className="receipt-rule" />
      <fieldset className="till-checks"><legend className="sr-only">{t('要跑的检查', 'Checks to run')}</legend>
        {[...overview.checks, ...own].map(check => <div key={check} className="receipt-row till-check">
          <label><input type="checkbox" checked={!saved.off.includes(check)} onChange={event => keep({ ...saved, off: event.target.checked ? saved.off.filter(item => item !== check) : [...saved.off, check] })} /><span>{check}</span></label>
          {own.includes(check) ? <button type="button" className="till-remove" aria-label={t(`去掉 ${check}`, `Remove ${check}`)} onClick={() => keep({ off: saved.off.filter(item => item !== check), own: own.filter(item => item !== check) })}><Icon name="x" size={13} /></button> : null}
        </div>)}
        <div className="till-add">
          <input value={draft} spellCheck={false} autoCapitalize="off" autoComplete="off" aria-label={t('加一条检查', 'Add a check')} placeholder={overview.checks.length || own.length ? t('再加一条命令', 'Add a command') : t('写一条命令，例如 npm test', 'Type a command, for example npm test')}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
          <button type="button" aria-label={t('加上', 'Add')} disabled={!typed} onClick={add}><Icon name="plus" size={15} /></button>
        </div>
      </fieldset>
      <hr className="receipt-rule" />
      <label className="receipt-row till-line"><span>{w.said}</span><input value={claim} maxLength={300} placeholder={t('例如：测试全部通过', 'for example: all tests pass')} onChange={event => setClaim(event.target.value)} /></label>
      <label className="receipt-row till-line"><span>{w.author}</span><input value={by} maxLength={60} placeholder={t('例如：Claude Code', 'for example: Claude Code')} onChange={event => setBy(event.target.value)} /></label>
    </div></article>
    <Printer note={chosen.length ? t('在干净的副本里跑，不动你的文件', 'Runs in a clean copy. Your files are not touched.') : t('至少选一条检查', 'Choose at least one check')}>
      <button type="submit" className="till-button is-main" disabled={!chosen.length || busy}>{t('开收据', 'Print')}</button>
    </Printer>
  </form>;
}

const Dots = () => <span className="receipt-dots" aria-hidden="true" />;

function Finished({ record, fresh, altered = false, page, onAgain, onAlways }: { record: ReceiptRecord; fresh: boolean; altered?: boolean; page?: string; onAgain?(): void; onAlways?(): void }) {
  const { t, locale } = useI18n();
  const w = useReceiptWords();
  const paper = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const sheet = () => paper.current!.querySelector('.receipt')!;
  const copy = async () => {
    try { await navigator.clipboard.writeText(receiptAsText(record, locale)); } catch { return; }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  const good = record.verdict === 'passed';
  return <div className="till-done">
    {altered ? <p className="till-error" role="alert">{t('这张收据打完以后，有人改过它。', 'This receipt was changed after it was printed.')}</p> : null}
    <div ref={paper} className={fresh ? 'is-fresh' : undefined}><Receipt record={record} /></div>
    <div className="till-after">
      {good || record.run ? null : <button type="button" className="btn primary" onClick={() => dispatchInjectPrompt({ text: receiptForAgent(record, locale), source: t('收据', 'Receipt') })}>{t('交给 AI 去改', 'Send it back to the agent')}</button>}
      {onAgain ? <button type="button" className={good ? 'btn primary' : 'btn'} onClick={onAgain}>{t('再开一张', 'Print another')}</button> : null}
      <button type="button" className="btn" onClick={() => void copy()}>{copied ? t('已复制', 'Copied') : t('复制文字', 'Copy as text')}</button>
      <button type="button" className="btn" onClick={() => printReceipt(sheet())}>{w.print}</button>
      <button type="button" className="btn" onClick={() => void saveReceiptPicture(sheet(), `receipt-${record.code.tree.slice(0, 12)}.png`)}>{w.save}</button>
      {page ? <a className="btn" href={page}>{t('存成网页', 'Save as web page')}</a> : null}
    </div>
    {onAlways ? <button type="button" className="btn-reset till-always" onClick={onAlways}>{t('让 AI 每次说做完了，都先交一张收据', 'Make your agent hand in a receipt every time it says it is done')}<Icon name="arrow-right" size={13} /></button> : null}
  </div>;
}

const TOOL = 'https://johnson-durui.github.io/ApexCluster/receipt.tgz';
/** The setting that makes an agent ask for the receipt before it stops. The same block for both programs. */
export function hookSettings(agent: string, checks: string[]): string {
  const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;
  const command = [`npx --yes ${TOOL} hook --by ${quoted(agent)}`, ...checks.map(check => `--check ${quoted(check)}`)].join(' ');
  return JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', timeout: 1800, command }] }] } }, null, 2);
}

function EveryTime({ checks, onClose }: { checks: string[]; onClose(): void }) {
  const { t } = useI18n();
  return <Modal title={t('每次都要收据', 'A receipt every time')} className="till-hook" onClose={onClose}>
    <p>{t('Claude Code 和 Codex 想停下来之前，会先问一个钩子。把这一段放进项目里，它每次说做完了，检查都会在干净的副本里跑一遍。没过就退回去继续改；同一次对话里退回三次之后，由你决定。', 'Before Claude Code or Codex stops, it asks a hook. Put this into your project, and whenever it says that it is done the checks run in a clean copy. If something fails, it goes back to work; after three returns in one session the decision is yours.')}</p>
    <Setting file=".claude/settings.json" text={hookSettings('Claude Code', checks)} />
    <Setting file=".codex/hooks.json" text={hookSettings('Codex', checks)} note={t('Codex 第一次会用 /hooks 请你确认这个钩子。', 'Codex asks you once, with /hooks, to trust it.')} />
  </Modal>;
}

function Setting({ file, text, note }: { file: string; text: string; note?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return <figure className="till-setting">
    <figcaption><code>{file}</code><button type="button" className="btn sm" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined)}>{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}</button></figcaption>
    <pre>{text}</pre>
    {note ? <p>{note}</p> : null}
  </figure>;
}
