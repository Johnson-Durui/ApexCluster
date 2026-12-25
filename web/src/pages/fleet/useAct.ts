import { useCallback, useEffect, useRef, useState } from 'react';
import { dismissToast, toast } from '../../components/Toast';
import { useI18n } from '../../lib/i18n';
import { troubleOf, troubleWords } from './trouble';

/** After this long without an answer the person hears that there is none. */
const PATIENCE_MS = 8_000;
let orders = 0;

/**
 * Sends one order to the server. What it changed comes back through the stream, so only a refusal needs words here.
 * act() answers whether the order was taken.
 */
export function useAct(): { busy: boolean; act(work: () => Promise<unknown>): Promise<boolean> } {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const act = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    const id = `fleet-waiting-${++orders}`;
    const late = setTimeout(() => toast({ id, sticky: true, title: t('程序还没有应答', 'No answer from the program yet'),
      body: t('可能还在做，也可能指令没有送出去：开着的任务页面太多时，浏览器会让它排队。关掉几个任务页面，它就会送到。', 'It may still be at it, or the order has not left the browser: with many mission pages open it has to queue. Close some of them and it goes out.') }), PATIENCE_MS);
    try {
      await work();
      return true;
    } catch (cause) {
      toast({ id: 'fleet-refused', title: troubleWords(troubleOf(cause), t) });
      return false;
    } finally {
      clearTimeout(late);
      dismissToast(id);
      if (mounted.current) setBusy(false);
    }
  }, [t]);
  return { busy, act };
}

const TICK_MS = 10_000;
/** The time for "12 min ago". Ten seconds are exact enough. */
export function useSlowNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
