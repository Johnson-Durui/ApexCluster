import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '../../components/Toast';
import { useI18n } from '../../lib/i18n';
import { troubleOf, troubleWords } from './trouble';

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
    try {
      await work();
      return true;
    } catch (cause) {
      toast({ id: 'fleet-refused', title: troubleWords(troubleOf(cause), t) });
      return false;
    } finally {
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
