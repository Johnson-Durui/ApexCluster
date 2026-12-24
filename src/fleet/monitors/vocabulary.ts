/**
 * Which words does everybody know? A base list of ordinary technical prose, and what this mission has added: the words of
 * the owner, the names of its files, and terms that somebody has explained.
 */
import { BASE_ENGLISH, BASE_CHINESE } from './base-words.js';
import { pieces, readable } from './text.js';

const CJK = /^[\u3400-\u9fff]+$/;
/** Single characters that do the work of grammar. They end a word that the segmenter does not know. */
const GRAMMAR = new Set(
  '的了在是我你他她它们这那个一不没有和与及或就也都还再先后请要把被对向从到给让会能可而但因所如已时上下中里等做说看用去来过着地得很太更最只又并且将为以其之于由按每各某几两二三四五六七八九十百千万第次条项份页行列段句字种类块处间边头面前外内旁多少大小高低长短新旧好坏全整半同别另本该此何谁哪怎吗呢吧啊嘛么么且则即若虽却才刚曾正仍便竟既尚共约近自至非无未勿像比跟替当叫想写读改加减开关放拿走跑试查找问答发收送存取删建换停等完成'
);
const PREFIXES = /^(?:un|re|non|pre|de|mis|over|under|sub|multi|auto|co|in|out|self|semi|inter)(?=[a-z]{3})/;

/** What may stand before an ending, by the plain rules of English. */
const ENDINGS: readonly [RegExp, readonly string[]][] = [
  [/(?<=[^s])s$/, ['']], [/es$/, ['']], [/ies$/, ['y']], [/ied$/, ['y']], [/ed$/, ['', 'e']], [/ing$/, ['', 'e']],
  [/([bdfgklmnprt])\1(?:ed|ing)$/, ['$1']], [/ily$/, ['y']], [/ly$/, ['', 'le']], [/ability$/, ['able']], [/able$/, ['', 'e']], [/ness$/, ['']],
];
/** settings > setting > set */
const STEPS = 3;

/** The word itself and every form it may come from. */
export function roots(word: string): string[] {
  const found = new Set([word]);
  let forms = [word];
  for (let step = 0; step < STEPS && forms.length; step += 1) {
    forms = forms.flatMap(form => ENDINGS.filter(([ending]) => ending.test(form)).flatMap(([ending, instead]) => instead.map(end => form.replace(ending, end))))
      .filter(form => form.length > 2 && !found.has(form));
    for (const form of forms) found.add(form);
  }
  return [...found];
}

const listed = (words: string): Set<string> => new Set(words.trim().split(/\s+/));
const english = listed(BASE_ENGLISH);
const chinese = listed(BASE_CHINESE);

/** Two characters that explain themselves, 退课 or 满分: an act or a quality, and then a thing. No list has all of them. */
const FIRST = new Set('退调算补排选约订付交接送转取存借租买卖购售涨降升打拆装封盖贴印扫拍录播停断续满空缺欠超散整零原主副总单双春夏秋冬早晚日周月年季首末初终代替轮值审批报催招考教听讲学练测评修保领寄冷热干湿轻重快慢红黄蓝绿黑白灰机手错漏残余剩赠罚押预');
const SECOND = new Set('课钱班票单款费房价分表图词句号码人员数量时日期站店货品菜餐楼层场地车船机卡券证照片信话件包箱袋瓶盒门窗墙路桥线管电水气油料材具器客户友师生装鞋帽衣色样式型版率额账税息金薪工岗位职考测试');
const plainPair = (pair: string): boolean => FIRST.has(pair[0]!) && SECOND.has(pair[1]!);

/** A run of characters may be two words written together. One word that everybody knows is enough to let it pass. */
const hasPart = (run: string, list: ReadonlySet<string>): boolean => {
  for (let from = 0; from < run.length - 1; from += 1) {
    if (plainPair(run.slice(from, from + 2))) return true;
    for (let to = from + 2; to <= run.length; to += 1) if (list.has(run.slice(from, to))) return true;
  }
  return false;
};

const inBase = (word: string): boolean => {
  if (CJK.test(word)) return hasPart(word, chinese);
  const forms = roots(word);
  return [...forms, ...forms.map(form => form.replace(PREFIXES, ''))].some(form => english.has(form));
};

/** Written like a name in the middle of a text, and mostly it is one: of a person, a product, a month. */
const NAME = /^[A-Z][a-z]/;

/**
 * The words of a text in lower case. `unsure`: worth looking up. Chinese has no spaces: what the segmenter does not know
 * falls apart into single characters, so two to four of them in a row that are not grammar are taken as one unknown word.
 */
export function wordsOf(text: string): { word: string; unsure: boolean }[] {
  const found: { word: string; unsure: boolean }[] = [];
  let run = '';
  const close = () => {
    if (run.length >= 2 && run.length <= 4) found.push({ word: run, unsure: true });
    run = '';
  };
  for (const word of pieces(readable(text))) {
    const single = word !== null && word.length === 1 && CJK.test(word) && !GRAMMAR.has(word);
    if (single) {
      run += word;
      continue;
    }
    close();
    if (word !== null && word.length > 1) found.push({ word: word.toLowerCase(), unsure: /^[A-Za-z]{3,}$/.test(word) && !NAME.test(word) });
  }
  close();
  return found;
}

export class Vocabulary {
  private readonly own = new Set<string>();

  constructor(private readonly most = 20_000) {}

  /** Everything in this text counts as known from now on. */
  learn(text: string): void {
    for (const { word } of wordsOf(text)) this.add(word);
  }

  /** Files are named after what a project is about: src/billing/InvoiceTotal.ts teaches billing, invoice and total. */
  learnPath(path: string): void {
    for (const word of path.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]{2,}|[\u3400-\u9fff]{2,}/g) ?? []) this.add(word);
  }

  known(word: string): boolean {
    return roots(word).some(form => this.own.has(form)) || inBase(word);
  }

  /** Was it brought in by the owner, a file or an explanation? */
  belongs(word: string): boolean {
    return roots(word).some(form => this.own.has(form));
  }

  private add(word: string): void {
    if (this.own.size < this.most) this.own.add(word);
  }
}
