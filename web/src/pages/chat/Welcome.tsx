// The first screen: one sentence, who can work here, a folder, and three examples in everyday words.
import { useEffect, useState } from 'react';
import { Icon } from '../../components/ui';
import { chatApi, type DriverCapability } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { readyVendors } from '../../lib/vendors';
import type { SmartRouteTarget } from './composer/SmartRouteControls';
import { dispatchOpenFolderPicker, dispatchReceiptHook, type WorkspaceSurface } from './surfaces/types';

/** What is shown, and what is written into the message. */
const EXAMPLES: ReadonlyArray<{ zh: [string, string]; en: [string, string] }> = [
  { zh: ['修一个 bug，再补一条测试', '修好这个问题，再补一条能抓住它的测试：'], en: ['Fix a bug and add a test for it', 'Fix this problem and add a test that catches it: '] },
  { zh: ['加一个小功能', '加上这个功能，并写好测试：'], en: ['Add a small feature', 'Add this feature, with tests: '] },
  { zh: ['带我看懂这个项目', '带我看懂这个项目：它是做什么的，主要的代码在哪里，怎么跑起来。先不要改任何文件。'], en: ['Walk me through this project', 'Walk me through this project: what it does, where the main code is and how to run it. Do not change any file yet.'] },
];

const list = (names: string[], locale: 'zh' | 'en') => names.length < 2 ? names.join('') : locale === 'en' ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : `${names.slice(0, -1).join('、')} 和 ${names.at(-1)}`;

export default function Welcome({ workspaceName, capabilities = [], installed, leaving, onStart, onDemo }: {
  workspaceName?: string;
  capabilities?: DriverCapability[];
  /** Coding agents found on this computer; read from the server when it is left out. */
  installed?: string[];
  /** Sending: the block fades out (CSS, 160ms). */
  leaving: boolean;
  onStart(text: string, opts?: { target?: SmartRouteTarget; surface?: WorkspaceSurface }): void;
  onDemo(): void;
}) {
  const { locale, t } = useI18n();
  const [found, setFound] = useState(installed ?? []);
  useEffect(() => {
    if (installed) return;
    const controller = new AbortController();
    chatApi.capabilities(controller.signal).then(value => { if (!controller.signal.aborted) setFound(value.installed ?? []); }).catch(() => undefined);
    return () => controller.abort();
  }, [installed]);

  const written = capabilities.length > 0 && capabilities.every(item => item.version === 'simulated');
  const vendors = readyVendors(capabilities);
  const ready = written || capabilities.some(item => item.available);

  return <div className={`welcome${leaving ? ' is-leaving' : ''}`}>
    <h2>{t('想改什么？写下来。', 'What should change? Write it down.')}<br />{t('改完给你一张收据。', 'You get a receipt when it is done.')}</h2>

    <p className="welcome-who">
      {written ? t('在这里回答的是一段写好的台词，不调用模型。文件、命令和收据都是真的。', 'The answers here were written in advance, no model is called. The files, the commands and the receipt are real.')
        : vendors.length ? t(`已接上：${list(vendors, locale)}`, `Connected: ${list(vendors, locale)}`)
          : ready ? null : <>{t('还没有接上模型，这里暂时不能替你写代码。收据不需要模型，现在就能开。', 'No model is connected yet, so nothing can be written for you here. A receipt needs no model: you can print one now.')} <a href="#/environment">{t('接上一个', 'Connect one')}</a></>}
    </p>
    {found.length ? <p className="welcome-who">
      {t(`这台电脑上有 ${list(found, locale)}，改完也能在这里交收据。`, `Found on this computer: ${list(found, locale)}. ${found.length > 1 ? 'They' : 'It'} can hand in receipts too.`)}{' '}
      <button type="button" className="btn-reset" onClick={dispatchReceiptHook}>{t('怎么做', 'How')}</button>
    </p> : null}

    {workspaceName ? null : <button type="button" className="btn primary lg" onClick={dispatchOpenFolderPicker}><Icon name="folder" size={16} />{t('选一个项目文件夹', 'Choose a project folder')}</button>}

    {ready ? <ul className="welcome-examples" aria-label={t('例子', 'Examples')}>
      {EXAMPLES.map(item => <li key={item.en[0]}>
        <button type="button" className="btn-reset" onClick={() => onStart(item[locale][1], { target: 'auto' })}><span>{item[locale][0]}</span><Icon name="arrow-right" size={15} /></button>
      </li>)}
    </ul> : null}

    <p className="welcome-demo">
      <button type="button" className="btn-reset welcome-demo-link" onClick={onDemo}>{t('看一遍完整的过程 · 会议室预约工具 · 4 分钟', 'Watch one job from start to finish · a room booking tool · 4 minutes')}</button>
      <small>{t('预设的演示，不调用模型', 'prepared in advance, no model is called')}</small>
    </p>
  </div>;
}
