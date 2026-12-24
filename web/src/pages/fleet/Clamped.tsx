import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n';

/** Long words: a few lines of them until somebody wants more. */
export function Clamped({ text, lines }: { text: string; lines: number }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && !open) setCut(element.scrollHeight > element.clientHeight + 1);
  }, [text, open]);
  return <>
    <p ref={ref} className="fleet-clamp" style={open ? undefined : { WebkitLineClamp: lines }} data-open={open || undefined}>{text}</p>
    {cut ? <button type="button" className="btn-reset fleet-act" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('收起', 'Less') : t('全部', 'All of it')}</button> : null}
  </>;
}
