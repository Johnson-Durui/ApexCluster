// A new mission: what you want, where, how large, with which models. One more look before anything costs money.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Modal } from '../../components/ui';
import { fleetApi, type FleetSetup, type Limits, type Profile } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { useWorkspaceGrants } from '../chat/hooks/useWorkspaceGrants';
import { FolderPickerModal } from '../chat/surfaces/FolderPickerModal';
import { Figure } from './FleetBand';
import { grouped, many, ROLE_WORDS, seatName, short, usd } from './fleetWords';
import { LimitFields } from './LimitFields';
import { atOnce, canRead, canReview, canWrite, folderWords, guess, keepDraft, NO_CHECKS, orderOf, payers, readDraft, ROLES, roughCost, SIZE_WORDS, sizeLimits, startWords, wrongLimits, type Plan, type SizeId } from './missionPlan';
import { PAYER_WORDS, ProfileFields } from './ProfileFields';
import { troubleOf, troubleWords, UNREACHABLE } from './trouble';

const SIZES: readonly SizeId[] = ['small', 'medium', 'large', 'huge'];
/** What the server gives by itself: a larger fleet is what this page is for, and the last look shows what it may cost. */
const FIRST: SizeId = 'large';
/** More than this the server does not take (src/fleet/http.ts). */
const REQUEST_MOST = 60_000;
/** The entry of the list that opens the folder picker. No folder has this id. */
const OPEN = 'open…';

function SizeNumbers({ limits, setup, profile }: { limits: Limits; setup: FleetSetup; profile: Profile }) {
  const { t, locale } = useI18n();
  const running = atOnce(limits, profile, setup.runners);
  return <>
    <span>{t(`一共最多 ${grouped(limits.agents)} 个成员，同时 ${running} 个`, `${many(limits.agents, 'agent')} in all, ${running} at a time`)}</span>
    <span>{t(`最多 ${short(limits.tokens, locale)} token`, `${short(limits.tokens, locale)} tokens at most`)}</span>
  </>;
}

/** The last look: what would surprise the person later, the same numbers, large, and who pays. */
function Confirm({ plan, setup }: { plan: Plan; setup: FleetSetup }) {
  const { t, locale } = useI18n();
  const cost = roughCost(plan.limits, plan.profile, setup.runners);
  const folder = setup.workspaces.find(item => item.id === plan.workspaceId);
  const writes = !!folder && canWrite(setup);
  const mind = !folder ? [] : writes ? [folderWords(setup), plan.checks.length ? null : NO_CHECKS]
    : [[`只读「${folder.label}」：不改文件，只交一份文字结果。`, `“${folder.label}” is only read. No file is changed, you get a written result.`] as const, setup.git ? ['要改文件，先提交一次。', 'To have files changed, commit once first.'] as const : null];
  const paid = payers(plan.profile, setup.runners);
  const paidBy = (role: typeof ROLES[number]) => setup.runners.find(runner => runner.kind === plan.profile[role].runner)?.paidBy ?? 'nothing';
  const unknownPrice = cost === null && paid.includes('api-key');
  return <div className="fleet-confirm">
    <blockquote>{plan.request}</blockquote>
    {mind.some(Boolean) ? <div className="alert warn fleet-mind">{mind.map(words => words ? <p key={words[1]}>{t(...words)}</p> : null)}</div> : null}
    <dl className="fleet-confirm-numbers">
      <div><dd className="numeral">{grouped(plan.limits.agents)}</dd><dt>{t('个成员以内', 'agents at most')}</dt></div>
      <div><dd className="numeral">{atOnce(plan.limits, plan.profile, setup.runners)}</dd><dt>{t('个同时在做', 'at work at once')}</dt></div>
      <div><dd className="numeral">{short(plan.limits.tokens, locale)}</dd><dt>{t('token，到这里就停', 'tokens, then it stops')}</dt></div>
      {cost === null ? null : <div><dd className="numeral"><Figure value={plan.limits.usd === null ? t(...guess(cost)) : usd(plan.limits.usd)} /></dd><dt>{plan.limits.usd === null ? t('全用完，都按最贵的模型算', 'if all tokens go to the dearest model') : t('到这里就停', 'then it stops')}</dt></div>}
    </dl>
    <ul className="fleet-confirm-seats">{ROLES.map(role => <li key={role}><b>{t(...ROLE_WORDS[role])}</b><span>{seatName(plan.profile[role])}</span>{paid.length === 1 ? null : <small>{t(...PAYER_WORDS[paidBy(role)])}</small>}</li>)}</ul>
    {paid.length === 1 ? <p>{t(`怎么付钱：${PAYER_WORDS[paid[0]!][0]}。`, `How it is paid: ${PAYER_WORDS[paid[0]!][1]}.`)}</p> : null}
    {unknownPrice ? <p>{t('有的模型没有价格，算不出要花多少钱。', 'Some of the models have no price, so the cost cannot be worked out.')}</p> : null}
    {!folder ? <p>{t('不碰任何文件夹。', 'No folder is touched.')}</p>
      : writes ? <p>{t(`在「${folder.label}」的一个单独分支上改，你点头才合进来。`, `Changes go to a separate branch of “${folder.label}”. They reach yours only when you say so.`)}</p> : null}
  </div>;
}

export function NewMission({ onClose, onCreated }: { onClose(): void; onCreated(id: string): void }) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ about: string | null; setup: FleetSetup } | null>(null);
  const [problem, setProblem] = useState('');
  const [request, setRequest] = useState(readDraft);
  // The folders are those of the chats, and so is the way to open one.
  const folders = useWorkspaceGrants(setProblem);
  const workspaceId = folders.selected || null;
  const [picking, setPicking] = useState(false);
  /** null: the person has changed nothing, so it is what the program found. */
  const [ownChecks, setOwnChecks] = useState<Check[] | null>(null);
  const [size, setSize] = useState<SizeId | null>(FIRST);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [review, setReview] = useState(true);
  const [web, setWeb] = useState(false);
  const [reader, setReader] = useState(true);
  const [sure, setSure] = useState(false);
  const words = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  /** The order that was sent last. The same once more keeps its id, so a second click or a try after a lost answer gives the same mission. A changed one is another order. */
  const sent = useRef({ words: '', id: '' });

  useEffect(() => {
    const controller = new AbortController();
    const ask = () => void fleetApi.setup(workspaceId, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setAnswer({ about: workspaceId, setup: next });
      setProblem('');
      setProfile(current => current ?? next.profile);
      setLimits(current => current ?? sizeLimits(FIRST, next.limits, next.hard));
    }).catch((cause: unknown) => { if (!controller.signal.aborted) setProblem(troubleOf(cause)); });
    setOwnChecks(null);
    ask();
    // Whoever goes away to commit something first has to find it here when coming back.
    window.addEventListener('focus', ask);
    return () => {
      controller.abort();
      window.removeEventListener('focus', ask);
    };
  }, [workspaceId]);
  // The form and the last look share one scrolling part, and each is read from its first line.
  useLayoutEffect(() => { form.current?.closest('.modal-body')?.scrollTo(0, 0); }, [sure]);
  const setup = answer?.setup ?? null;
  /** What is known about the folder that is chosen now. An answer about the one before says nothing about it. */
  const folder = answer?.about === workspaceId ? answer.setup : null;
  const writes = workspaceId !== null && !!folder && canWrite(folder);
  const known = workspaceId !== null && folder ? folderWords(folder) : null;
  const checks = ownChecks ?? folder?.checks.map(command => ({ command, on: true })) ?? [];
  /** One that was opened a moment ago: the next answer names it too. */
  const opened = folders.workspaces.find(item => item.id === workspaceId && !setup?.workspaces.some(other => other.id === item.id));

  const writeRequest = (text: string) => { setRequest(text); keepDraft(text); };
  const chooseSize = (next: SizeId) => { if (setup) { setSize(next); setLimits(sizeLimits(next, setup.limits, setup.hard)); } };

  const plan: Plan | null = profile && limits ? { request, workspaceId, checks: checks.filter(check => check.on).map(check => check.command), review: review && !!setup && canReview(setup.runners), web, reader: reader && !!setup && canRead(profile, setup.runners), profile, limits } : null;
  const tooLong = request.length - REQUEST_MOST;
  const ready = !!plan && !!setup && !!folder && !!request.trim() && tooLong <= 0 && !wrongLimits(plan.limits, setup.hard).length;
  const paid = plan && setup ? payers(plan.profile, setup.runners) : null;
  const free = !!paid && paid.every(payer => payer === 'nothing');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    if (!sure && !free) { setSure(true); return; }
    setBusy(true);
    setProblem('');
    const order = orderOf(plan, setup, locale, '');
    const words = JSON.stringify(order);
    if (sent.current.words !== words) sent.current = { words, id: crypto.randomUUID() };
    try {
      const { state } = await fleetApi.create({ ...order, clientRequestId: sent.current.id });
      keepDraft('');
      onCreated(state.id);
    } catch (cause) {
      const trouble = troubleOf(cause);
      setProblem(trouble === UNREACHABLE ? t('程序没有应答，任务可能已经开始了。原样再按一次，不会多开一个；要改的话，先到「集群」里看看它在不在。',
        'The program did not answer, so the mission may have started all the same. Pressing again as it is starts no second one. Before you change anything, look in the fleet whether it is there.') : trouble);
      setBusy(false);
    }
  };

  const nobody = setup && !setup.runners.some(runner => runner.ok);
  // A double click on the button before does not answer the last look: its second half falls on the start, or beside the dialog.
  const once = (event: MouseEvent) => { if (sure && event.detail > 1) { event.preventDefault(); event.stopPropagation(); } };
  return <div className="fleet-new-around" onClickCapture={once}><Modal title={sure ? t('开始前看一眼', 'One look before it starts') : t('新任务', 'New mission')} size="xl" className="fleet-new" initialFocus={words} onClose={sure ? () => setSure(false) : onClose} footer={<>
    {plan && setup && !sure ? <p className="fleet-new-sum"><SizeNumbers limits={plan.limits} setup={setup} profile={plan.profile} /></p> : null}
    {sure ? <button type="button" className="btn lg" onClick={() => setSure(false)}>{t('回去改', 'Go back')}</button> : null}
    <button type="submit" form="fleet-new-form" className="btn primary lg" disabled={!ready || busy}>{paid && (sure || free) ? t(...startWords(paid, workspaceId !== null && !writes)) : t('下一步：核对', 'Next: look it over')}</button>
  </>}>
    <form ref={form} id="fleet-new-form" onSubmit={event => void submit(event)}>
      {problem ? <p className="alert bad" role="alert">{troubleWords(problem, t)}</p> : null}
      {sure && plan && setup ? <Confirm plan={plan} setup={setup} /> : <div className="fleet-new-grid">
        <label className="fleet-new-words"><span>{t('你想做成什么？', 'What do you want done?')}</span>
          <textarea ref={words} value={request} onChange={event => writeRequest(event.target.value)} placeholder={t('用你自己的话写。每个成员都会看到原文。', 'In your own words. Every agent gets to read them as they are.')} />
          {tooLong > 0 ? <small role="status">{t(`太长了，要减掉 ${tooLong.toLocaleString('zh-CN')} 个字`, `Too long by ${many(tooLong, 'character')}`)}</small> : null}
        </label>
        <div className="fleet-new-side">
          {nobody ? <p className="alert warn">{t('还没有能用的模型。', 'No model is connected yet.')} <a className="anchor-link" href="#/environment">{t('去接上', 'Connect one')}</a></p> : null}

          <fieldset><legend>{t('一共最多几个成员', 'How many agents in all, at most')}</legend>
            <div className="fleet-sizes">{setup ? SIZES.map(id => {
              const numbers = sizeLimits(id, setup.limits, setup.hard);
              const cost = profile && roughCost(numbers, profile, setup.runners);
              return <button key={id} type="button" className="btn-reset" aria-pressed={size === id} onClick={() => chooseSize(id)}><b>{t(...SIZE_WORDS[id])}</b><span className="numeral">{grouped(numbers.agents)}</span><small>{cost ? t(...guess(cost)) : t(`${short(numbers.tokens, locale)} token`, `${short(numbers.tokens, locale)} tokens`)}</small></button>;
            }) : null}</div>
            {limits && setup ? <details className="fleet-fold" open={size === null || undefined}><summary>{t('更多', 'More')}</summary>
              <LimitFields limits={limits} hard={setup.hard} onChange={next => { setLimits(next); setSize(null); }} /></details> : null}
          </fieldset>

          <fieldset><legend>{t('在哪个文件夹', 'In which folder')}</legend>
            <select aria-label={t('在哪个文件夹', 'In which folder')} value={workspaceId ?? ''} onChange={event => event.target.value === OPEN ? setPicking(true) : folders.setSelected(event.target.value)}>
              <option value="">{t('不用文件夹', 'No folder')}</option>
              {setup?.workspaces.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              {opened ? <option value={opened.id}>{opened.name}</option> : null}
              <option value={OPEN}>{t('打开文件夹…', 'Open a folder…')}</option>
            </select>
            {known ? <p className="alert warn fleet-mind">{t(...known)}</p> : null}
            {writes ? <Checks checks={checks} onChange={setOwnChecks} /> : null}
          </fieldset>

          <fieldset className="fleet-switches"><legend>{t('另外', 'Also')}</legend>
            {writes && setup ? <label className="check-label"><input type="checkbox" checked={review && canReview(setup.runners)} disabled={!canReview(setup.runners)} onChange={event => setReview(event.target.checked)} />
              {canReview(setup.runners) ? t('每处改动先给另一家公司的模型看过', 'A model from another company checks every change first') : t('只接了一家公司的模型，没法互相检查', 'Only one company’s models are connected, so nobody else can check')}</label> : null}
            {plan && setup ? <label className="check-label"><input type="checkbox" checked={plan.reader} disabled={!canRead(plan.profile, setup.runners)} onChange={event => setReader(event.target.checked)} />
              <span>{t('抽查成员之间的话，找出私定的规矩和瞒着你的事', 'Spot-check what the agents tell each other: made-up rules, things kept from you')}<small>{t('由检查用的模型来读，最多用 3% 的 token', 'The model of the checkers reads it, for at most 3% of the tokens')}</small></span></label> : null}
            <label className="check-label"><input type="checkbox" checked={web} onChange={event => setWeb(event.target.checked)} />{t('可以上网查资料', 'May look things up on the web')}</label>
          </fieldset>

          <fieldset><legend>{t('用哪些模型', 'With which models')}</legend>
            {profile && setup ? <ProfileFields profile={profile} runners={setup.runners} onChange={setProfile} /> : null}
          </fieldset>
        </div>
      </div>}
    </form>
  </Modal>
  {picking ? <FolderPickerModal workspaces={folders.workspaces} selectedWorkspaceId={folders.selected} nativePicker={folders.globalCapabilities?.nativePicker} onNativeChoose={folders.choose} copies={false}
    onGranted={folders.adoptWorkspace} onSelectWorkspace={folders.setSelected} onClose={() => setPicking(false)} /> : null}</div>;
}

interface Check { command: string; on: boolean }
function Checks({ checks, onChange }: { checks: Check[]; onChange(checks: Check[]): void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const add = () => {
    const command = text.trim();
    if (command && !checks.some(check => check.command === command)) onChange([...checks, { command, on: true }]);
    setText('');
  };
  return <div className="fleet-checks">
    {checks.some(check => check.on) ? <small>{t('改动要先通过这些测试才能落地', 'Changes land only when these tests pass')}</small> : <p className="alert warn fleet-mind">{t(...NO_CHECKS)}</p>}
    {checks.map(check => <label key={check.command} className="check-label"><input type="checkbox" checked={check.on} onChange={event => onChange(checks.map(item => item === check ? { ...item, on: event.target.checked } : item))} /><span className="mono">{check.command}</span></label>)}
    <div className="fleet-check-new">
      <input className="mono" aria-label={t('加一条测试命令', 'Add a test command')} placeholder={checks.length ? t('再加一条测试命令…', 'Another test command…') : t('加一条测试命令，例如 npm test', 'Test command, e.g. npm test')} value={text} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <button type="button" className="btn" disabled={!text.trim()} onClick={add}>{t('加上', 'Add')}</button>
    </div>
    {checks.length ? <small>{t('一条命令改过的文件，跑下一条之前会还原。要一条接着一条用的，写在同一行，用 && 连起来。', 'Files that a command changes are put back before the next one runs. Commands that build on each other belong in one line, joined with &&.')}</small> : null}
  </div>;
}
