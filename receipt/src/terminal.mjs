// The receipt in a terminal: 48 columns, like an 80 mm till printer. Plain characters only, so that it lines up
// in every font and reads in black and white; on a screen that can show it, warm paper and dark ink.
import { findings, slip } from './slip.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export const COLUMNS = 48;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f000}-\u{1faff}\u{20000}-\u{3fffd}]/u;
/** Columns a text takes: Chinese characters take two. */
export const width = text => [...text].reduce((sum, char) => sum + (/\p{M}/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1), 0);

/** Break a text into lines: between words, between Chinese characters (never before a closing mark), inside a word only when it is too long. */
export function wrap(text, columns) {
  const lines = [''];
  for (const token of text.match(/\s+|[（「《]?[\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef][，。；：、）」》！？,.;:!?)]*|[^\s\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef]+/gu) ?? []) {
    if (width(lines.at(-1) + token) <= columns) { lines[lines.length - 1] += token; continue; }
    if (/^\s+$/.test(token)) { lines.push(''); continue; }
    if (lines.at(-1)) lines.push('');
    for (const char of token) {
      if (width(lines.at(-1) + char) > columns) lines.push('');
      lines[lines.length - 1] += char;
    }
  }
  return lines.map(line => line.trimEnd()).filter((line, i, all) => line || all.length === 1);
}

const center = (text, columns = COLUMNS) => ' '.repeat(Math.max(0, Math.floor((columns - width(text)) / 2))) + text;

/** left ........ right; when both do not fit on one line, the right side goes below, still at the right edge. */
function leader(left, right) {
  const lines = wrap(left, COLUMNS);
  if (width(lines.at(-1)) + width(right) + 5 > COLUMNS) lines.push('');
  if (width(right) + 5 > COLUMNS) return [...lines.filter(Boolean), ...wrap(right, COLUMNS - 4).map(line => ' '.repeat(COLUMNS - width(line)) + line)];
  const start = lines.pop();
  const dots = COLUMNS - width(start) - width(right) - (start ? 2 : 1);
  return [...lines, `${start}${start ? ' ' : ''}${'.'.repeat(dots)} ${right}`];
}

/** One row of the slip as lines of [text, tone]. */
export function draw(row) {
  const hang = (mark, text, tone) => wrap(text, COLUMNS - mark.length).map((line, i) => [(i ? ' '.repeat(mark.length) : mark) + line, tone]);
  switch (row.type) {
    case 'title': return [['', ''], [center([...row.text].join(/[a-z]/i.test(row.text) ? ' ' : '    ')), 'strong'], ['', '']];
    case 'center': return wrap(row.text, COLUMNS).map(line => [center(line), row.strong ? 'strong' : 'faint']);
    case 'rule': return [[(row.double ? '=' : '-').repeat(COLUMNS), 'faint']];
    case 'pair': return leader(row.left, row.right).map(line => [line, row.strong ? `strong ${row.tone ?? ''}` : '']);
    case 'item': return leader(row.name, [row.time, row.result].filter(Boolean).join('  ')).map(line => [line, row.tone, row.result]);
    case 'under': return hang('  ', row.text, row.tone);
    case 'quote': return hang('  | ', row.text, 'faint');
    case 'note': return hang(row.tone === 'warn' ? '! ' : '* ', row.text, row.tone);
    case 'stamp': {
      const edge = `+${'-'.repeat(width(row.text) + 6)}+`;
      return [['', ''], [center(edge), row.tone], [center(`|   ${row.text}   |`), `strong ${row.tone}`], [center(edge), row.tone], ['', '']];
    }
    case 'code': return row.text.match(/.{1,40}/g).map(line => [center(line), '']);
    case 'small': return [['', ''], ...wrap(row.text, COLUMNS).map(line => [line, 'faint'])];
    case 'motto': return [['', ''], ...wrap(row.text, COLUMNS).map(line => [center(line), 'strong']), ['', '']];
    default: return [];
  }
}

const INK = { good: '22;101;66', bad: '178;40;28', warn: '138;86;0', faint: '122;116;104', '': '43;42;38' };
const ANSI = { good: '32', bad: '31', warn: '33', faint: '2' };

/** How much can this screen show? `paper` needs true colour; `ansi` the sixteen old ones; `none` is plain text. */
export function look(stream, env = process.env) {
  if (!stream.isTTY || env.NO_COLOR || env.TERM === 'dumb') return 'none';
  const full = /truecolor|24bit/i.test(env.COLORTERM ?? '') || env.WT_SESSION || /^(vscode|iTerm\.app|WezTerm|ghostty)$/.test(env.TERM_PROGRAM ?? '') || /kitty|alacritty|direct/.test(env.TERM ?? '');
  return full && (stream.columns ?? 80) >= COLUMNS + 10 ? 'paper' : 'ansi';
}

export function paint([raw, tone = '', result], style) {
  const text = raw.replaceAll('…', '...');
  if (style === 'none') return text;
  const colour = tone.split(' ').find(item => item && item !== 'strong') ?? '';
  // On a line with a result only the result is coloured: ink is for what matters.
  const at = result ? text.length - result.length : 0;
  const bold = /strong/.test(tone) || result;
  if (style === 'ansi') {
    const code = [bold && '1', ANSI[colour]].filter(Boolean).join(';');
    return code && text ? `${text.slice(0, at)}\x1b[${code}m${text.slice(at)}\x1b[0m` : text;
  }
  const ink = value => `\x1b[38;2;${value}m`;
  const fill = ' '.repeat(Math.max(0, COLUMNS - width(text)));
  return `  \x1b[48;2;250;247;238m${ink(INK[''])}   ${text.slice(0, at)}${bold ? '\x1b[1m' : ''}${ink(INK[colour])}${text.slice(at)}\x1b[22m${fill}   \x1b[0m`;
}

const text = rows => rows.flatMap(draw).map(line => paint(line, 'none')).join('\n');
/** The whole receipt as plain text: for the agent that has to read it, and for the clipboard. */
export const written = (record, w) => text(slip(record, w));
/** The findings alone, where the receipt itself is already in sight. */
export const brief = (record, w) => text(findings(record, w));

/** The torn edge above (`up`) or below the paper. */
export function edge(style, up) {
  if (style === 'paper') return `  \x1b[38;2;250;247;238m${(up ? '▄█' : '▀█').repeat((COLUMNS + 6) / 2)}\x1b[0m`;
  return '/\\'.repeat(COLUMNS / 2);
}

/** Feeds the paper out line by line. On a real screen it takes its time; everywhere else it does not. */
export class Printer {
  constructor(stream, { animate = true, style = look(stream) } = {}) {
    Object.assign(this, { stream, style, pause: animate && stream.isTTY && style !== 'none' ? 16 : 0 });
  }

  async line(text) {
    this.stream.write(`${text}\n`);
    if (this.pause) await sleep(this.pause);
  }

  async rows(rows) {
    this.quiet();
    for (const row of rows) {
      if (row.type === 'stamp' && this.pause) await sleep(420);
      for (const line of draw(row)) await this.line(paint(line, this.style));
    }
  }

  tear(up) { this.quiet(); return this.line(edge(this.style, up)); }

  /** While a check runs: its name and the seconds, on a line that is written over when the result is in. */
  busy(name, time) {
    if (!this.stream.isTTY || this.style === 'none') return;
    const began = performance.now();
    const short = width(name) > 30 ? `${wrap(name, 27)[0]}...` : name;
    const tick = () => this.stream.write(`\r${paint([leader(short, time(performance.now() - began)).at(-1), 'faint'], this.style)}\x1b[K`);
    tick();
    this.clock = setInterval(tick, 200);
  }

  quiet() {
    if (!this.clock) return;
    clearInterval(this.clock);
    this.clock = null;
    this.stream.write('\r\x1b[K');
  }
}
