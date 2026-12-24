// A new mission: what you want, where, how large, with which models. One more look before anything costs money.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { fleetApi, type FleetSetup, type Limits, type Profile } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { grouped, many, ROLE_WORDS, seatName, short, usd } from './fleetWords';
import { LimitFields } from './LimitFields';
import { atOnce, canRead, canReview, keepDraft, orderOf, payers, readDraft, ROLES, roughCost, SIZE_WORDS, sizeLimits, wrongLimits, type Plan, type SizeId } from './missionPlan';
import { PAYER_WORDS, ProfileFields } from './ProfileFields';
import { troubleOf, troubleWords } from './trouble';

const SIZES: readonly SizeId[] = ['small', 'medium', 'large', 'huge'];
/** What the server gives by itself: a larger fleet is what this page is for, and the last look shows what it may cost. */
const FIRST: SizeId = 'large';
/** More than this the server does not take (src/fleet/http.ts). */
const REQUEST_MOST = 60_000;

function SizeNumbers({ limits, setup, profile }: { limits: Limits; setup: FleetSetup; profile: Profile }) {
  const { t, locale } = useI18n();
  return <>
    <span>{t(`最多 ${grouped(limits.agents)} 个成员`, `Up to ${many(limits.agents, 'agent')}`)}</span>
    <span>{t(`${limits.depth + 1} 层`, `${limits.depth + 1} levels`)}</span>
    <span>{t(`同时 ${atOnce(limits, profile, setup.runners)} 个在做`, `${atOnce(limits, profile, setup.runners)} at work at once`)}</span>
    <span>{t(`${short(limits.tokens, locale)} token`, `${short(limits.tokens, locale)} tokens`)}</span>
  </>;
}

/** The last look: the same numbers, large, and who pays. */
function Confirm({ plan, setup }: { plan: Plan; setup: FleetSetup }) {
  const { t, locale } = useI18n();
  const cost = roughCost(plan.limits, plan.profile, setup.runners);
  const folder = setup.workspaces.find(item => item.id === plan.workspaceId);
  const paid = payers(plan.profile, setup.runners);
  const paidBy = (role: typeof ROLES[number]) => setup.runners.find(runner => runner.kind === plan.profile[role].runner)?.paidBy ?? 'nothing';
  const unknownPrice = cost === null && paid.includes('api-key');
  return <div className="fleet-confirm">
    <blockquote>{plan.request}</blockquote>
    <dl className="fleet-confirm-numbers">
      <div><dd className="numeral">{grouped(plan.limits.agents)}</dd><dt>{t('个成员以内', 'agents at most')}</dt></div>
      <div><dd className="numeral">{atOnce(plan.limits, plan.profile, setup.runners)}</dd><dt>{t('个同时在做', 'at work at once')}</dt></div>
      <div><dd className="numeral">{short(plan.limits.tokens, locale)}</dd><dt>{t('token，到这里就停', 'tokens, then it stops')}</dt></div>
      {cost === null ? null : <div><dd className="numeral">{plan.limits.usd === null ? `≈ ${usd(cost)}` : usd(plan.limits.usd)}</dd><dt>{plan.limits.usd === null ? t('粗算，没有封顶', 'a rough guess, no cap set') : t('到这里就停', 'then it stops')}</dt></div>}
    </dl>
    <ul className="fleet-confirm-seats">{ROLES.map(role => <li key={role}><b>{t(...ROLE_WORDS[role])}</b><span>{seatName(plan.profile[role])}</span>{paid.length === 1 ? null : <small>{t(...PAYER_WORDS[paidBy(role)])}</small>}</li>)}</ul>
    {paid.length === 1 ? <p>{t(`怎么付钱：${PAYER_WORDS[paid[0]!][0]}。`, `How it is paid: ${PAYER_WORDS[paid[0]!][1]}.`)}</p> : null}
    {unknownPrice ? <p>{t('有的模型没有价格，算不出要花多少钱。', 'Some of the models have no price, so the cost cannot be worked out.')}</p> : null}
    <p>{!folder ? t('不碰任何文件夹。', 'No folder is touched.')
      : setup.git ? t(`在「${folder.label}」的一个单独分支上改，你点头才合进来。`, `Changes go to a separate branch of “${folder.label}”. They reach yours only when you say so.`)
        : t(`只读「${folder.label}」，不会改文件。`, `“${folder.label}” is only read. No file is changed.`)}</p>
  </div>;
}

export function NewMission({ onClose, onCreated }: { onClose(): void; onCreated(id: string): void }) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<FleetSetup | null>(null);
  const [problem, setProblem] = useState('');
  const [request, setRequest] = useState(readDraft);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ command: string; on: boolean }[]>([]);
  const [size, setSize] = useState<SizeId | null>(FIRST);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [review, setReview] = useState(true);
  const [web, setWeb] = useState(false);
  const [reader, setReader] = useState(true);
  const [sure, setSure] = useState(false);
  const words = useRef<HTMLTextAreaElement>(null);
  /** One id for this dialog: a second click, or a second try after a lost answer, gives the same mission. */
  const [orderId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    const controller = new AbortController();
    fleetApi.setup(workspaceId, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setSetup(next);
      setProblem('');
      setChecks(next.checks.map(command => ({ command, on: true })));
      setProfile(current => current ?? next.profile);
      setLimits(current => current ?? sizeLimits(FIRST, next.limits, next.hard));
    }).catch((cause: unknown) => { if (!controller.signal.aborted) setProblem(troubleOf(cause)); });
    return () => controller.abort();
  }, [workspaceId]);

  const writeRequest = (text: string) => { setRequest(text); keepDraft(text); };
  const chooseSize = (next: SizeId) => { if (setup) { setSize(next); setLimits(sizeLimits(next, setup.limits, setup.hard)); } };

  const plan: Plan | null = profile && limits ? { request, workspaceId, checks: checks.filter(check => check.on).map(check => check.command), review: review && !!setup && canReview(setup.runners), web, reader: reader && !!setup && canRead(profile, setup.runners), profile, limits } : null;
  const tooLong = request.length - REQUEST_MOST;
  const ready = !!plan && !!setup && !!request.trim() && tooLong <= 0 && !wrongLimits(plan.limits, setup.hard).length;
  const free = !!plan && !!setup && payers(plan.profile, setup.runners).every(payer => payer === 'nothing');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    if (!sure && !free) { setSure(true); return; }
    setBusy(true);
    setProblem('');
    try {
      const { state } = await fleetApi.create(orderOf(plan, setup, locale, orderId));
      keepDraft('');
      onCreated(state.id);
    } catch (cause) {
      setProblem(troubleOf(cause));
      setBusy(false);
    }
  };

  const nobody = setup && !setup.runners.some(runner => runner.ok);
  return <Modal title={sure ? t('开始前看一眼', 'One look before it starts') : t('新任务', 'New mission')} size="xl" className="fleet-new" initialFocus={words} onClose={onClose} footer={<>
    {plan && setup && !sure ? <p className="fleet-new-sum"><SizeNumbers limits={plan.limits} setup={setup} profile={plan.profile} /></p> : null}
    {sure ? <button type="button" className="btn lg" onClick={() => setSure(false)}>{t('回去改', 'Go back')}</button> : null}
    <button type="submit" form="fleet-new-form" className="btn primary lg" disabled={!ready || busy}>{sure ? t('开始，这会用到你的额度', 'Start. This spends your money or quota') : free ? t('开始', 'Start') : t('下一步', 'Next')}</button>
  </>}>
    <form id="fleet-new-form" onSubmit={event => void submit(event)}>
      {problem ? <p className="alert bad" role="alert">{troubleWords(problem, t)}</p> : null}
      {sure && plan && setup ? <Confirm plan={plan} setup={setup} /> : <div className="fleet-new-grid">
        <label className="fleet-new-words"><span>{t('你想做成什么？', 'What do you want done?')}</span>
          <textarea ref={words} value={request} onChange={event => writeRequest(event.target.value)} placeholder={t('用你自己的话写。每个成员都会看到原文。', 'In your own words. Every agent gets to read them as they are.')} />
          {tooLong > 0 ? <small role="status">{t(`太长了，要减掉 ${tooLong.toLocaleString('zh-CN')} 个字`, `Too long by ${many(tooLong, 'character')}`)}</small> : null}
        </label>
        <div className="fleet-new-side">
          {nobody ? <p className="alert warn">{t('还没有能用的模型。', 'No model is connected yet.')} <a className="anchor-link" href="#/environment">{t('去接上', 'Connect one')}</a></p> : null}

          <fieldset><legend>{t('最多几个成员', 'How many agents at most')}</legend>
            <div className="fleet-sizes">{setup ? SIZES.map(id => {
              const numbers = sizeLimits(id, setup.limits, setup.hard);
              return <button key={id} type="button" className="btn-reset" aria-pressed={size === id} onClick={() => chooseSize(id)}><b>{t(...SIZE_WORDS[id])}</b><span className="numeral">{grouped(numbers.agents)}</span><small>{t(`${numbers.depth + 1} 层`, `${numbers.depth + 1} levels`)}</small></button>;
            }) : null}</div>
            {limits && setup ? <details className="fleet-fold" open={size === null || undefined}><summary>{t('更多', 'More')}</summary>
              <LimitFields limits={limits} hard={setup.hard} onChange={next => { setLimits(next); setSize(null); }} /></details> : null}
          </fieldset>

          <fieldset><legend>{t('在哪个文件夹', 'In which folder')}</legend>
            <select aria-label={t('在哪个文件夹', 'In which folder')} value={workspaceId ?? ''} onChange={event => setWorkspaceId(event.target.value || null)}>
              <option value="">{t('不用文件夹', 'No folder')}</option>
              {setup?.workspaces.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            {workspaceId && setup?.git === false ? <small className="fleet-note">{t('不是 git 仓库：成员只能读，不能改。', 'Not a git repository: agents can read, but not change anything.')}</small> : null}
            {workspaceId && setup?.git ? <Checks checks={checks} onChange={setChecks} /> : null}
          </fieldset>

          <fieldset className="fleet-switches"><legend>{t('另外', 'Also')}</legend>
            {workspaceId && setup?.git ? <label className="check-label"><input type="checkbox" checked={review && canReview(setup.runners)} disabled={!canReview(setup.runners)} onChange={event => setReview(event.target.checked)} />
              {canReview(setup.runners) ? t('每处改动先给另一家的模型看过', 'Another vendor looks at every change first') : t('只接了一家的模型，没法互相检查', 'Only one vendor is connected, so nobody else can check')}</label> : null}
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
  </Modal>;
}

function Checks({ checks, onChange }: { checks: { command: string; on: boolean }[]; onChange(checks: { command: string; on: boolean }[]): void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const add = () => {
    const command = text.trim();
    if (command && !checks.some(check => check.command === command)) onChange([...checks, { command, on: true }]);
    setText('');
  };
  return <div className="fleet-checks">
    <small>{t('改动要先通过这些检查才能落地', 'Changes land only after these checks')}</small>
    {checks.map(check => <label key={check.command} className="check-label"><input type="checkbox" checked={check.on} onChange={event => onChange(checks.map(item => item === check ? { ...item, on: event.target.checked } : item))} /><span className="mono">{check.command}</span></label>)}
    <div className="fleet-check-new">
      <input className="mono" aria-label={t('再加一条命令', 'Add a command')} placeholder={t('再加一条命令…', 'Add a command…')} value={text} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <button type="button" className="btn" disabled={!text.trim()} onClick={add}>{t('加上', 'Add')}</button>
    </div>
  </div>;
}
