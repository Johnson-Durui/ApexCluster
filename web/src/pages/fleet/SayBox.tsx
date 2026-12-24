import { useState, type FormEvent, type KeyboardEvent } from 'react';

/** One line that grows with the words. Enter sends, Shift+Enter breaks the line; the words stay until they were taken. */
export function SayBox({ label, placeholder, button, disabled = false, focus = false, onSend }: { label: string; placeholder: string; button: string; disabled?: boolean; focus?: boolean; onSend(text: string): Promise<boolean> }) {
  const [text, setText] = useState('');
  const send = async () => {
    const words = text.trim();
    if (words && !disabled && await onSend(words)) setText('');
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };
  return <form className="fleet-say" onSubmit={onSubmit}>
    <textarea rows={1} autoFocus={focus} aria-label={label} placeholder={placeholder} value={text} onChange={event => setText(event.target.value)} onKeyDown={onKeyDown} />
    <button type="submit" className="btn" disabled={disabled || !text.trim()}>{button}</button>
  </form>;
}
