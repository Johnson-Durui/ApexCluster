// Dev-only route (#/dev/fleet): the field and the list on an invented mission, no server, no model calls.
// Query: agents=1200 · seed=1 · progress=0.5 · live=1 (goes on by itself) · focus=<agent> · agent=<agent> · list=1.
import { useEffect, useMemo, useState } from 'react';
import { emptyMission, applyEvent } from '../../../../src/fleet/state';
import { TopBarActions, TopBarTitle } from '../../components/shell/ShellSlots';
import { useI18n } from '../../lib/i18n';
import { FleetField } from '../../pages/fleet/FleetField';
import { FleetList } from '../../pages/fleet/FleetList';
import { makeMission } from '../../pages/fleet/fixture';
import { createFleetStore } from '../../pages/fleet/fleetStore';

/** Events for each tick of the live preview; a real mission of this size is slower. */
const PACE = { every: 200, events: 14 };

export default function FleetPreview() {
  const { t, locale } = useI18n();
  const query = useMemo(() => new URLSearchParams(window.location.hash.split('?')[1] ?? ''), []);
  const number = (name: string, usual: number) => Number(query.get(name) ?? usual);
  const live = query.get('live') === '1';
  const [store] = useState(createFleetStore);
  const [selected, setSelected] = useState(query.get('agent'));
  const [focus, setFocus] = useState(query.get('focus'));
  const [list, setList] = useState(query.get('list') === '1');

  useEffect(() => {
    const options = { agents: number('agents', 1_200), seed: number('seed', 1), language: locale };
    const before = makeMission({ ...options, progress: number('progress', live ? 0.02 : 0.5) });
    const state = emptyMission('example');
    for (const event of before) applyEvent(state, event);
    store.load({ state, seq: before.length });
    store.setConnection('demo');
    if (!live) return;
    const all = makeMission({ ...options, progress: 1 });
    const timer = setInterval(() => {
      const { seq } = store.get();
      store.apply(all.slice(seq, seq + PACE.events));
      if (store.get().seq === all.length) clearInterval(timer);
    }, PACE.every);
    return () => clearInterval(timer);
  }, [store, locale]);

  const Shown = list ? FleetList : FleetField;
  return <>
    <TopBarTitle><span>{t('开发演示 / 集群', 'Preview / Fleet')}</span></TopBarTitle>
    <TopBarActions>
      <span className="seg-control">
        <button type="button" aria-pressed={!list} onClick={() => setList(false)}>{t('图', 'Picture')}</button>
        <button type="button" aria-pressed={list} onClick={() => setList(true)}>{t('列表', 'List')}</button>
      </span>
    </TopBarActions>
    <Shown store={store} selected={selected} onPick={setSelected} focus={focus} onFocus={setFocus} />
  </>;
}
