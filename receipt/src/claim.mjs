// What the agent said. No imports from node: this also runs in the browser.
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_X][^\x1b]*\x1b\\|[\x1b\x9b][[\]()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]/g;
/** Text from outside, fit for paper: no escape codes, no control or direction characters. Lines and tabs stay. */
export const plain = text => text.replace(ESCAPES, '').replace(/\r+\n/g, '\n').replace(/[^\n\t\P{C}]/gu, '');

/** The sentence in which the agent says that it is done, word for word. */
export function claimIn(message) {
  const sentences = plain(message ?? '').replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^[ \t]*(?:[#>*-]+|\d+\.)[ \t]+/gm, '').replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}/g, '')
    .split(/(?<=[。！？!?])|(?<=\.)\s+|\n+/).map(item => item.trim()).filter(Boolean);
  const counted = /\d[^.。]{0,40}\b(?:tests?|checks?|specs?)\b[^.。]{0,40}\bpass|\ball\b[^.。]{0,40}\b(?:tests?|checks?)\b|\btests?\b[^.。]{0,20}\bpass|(?:测试|检查|用例)[^。]{0,20}(?:通过|全过|成功|绿)|全部通过|\d+\s*项[^。]{0,8}(?:通过|全过)/i;
  const done = /\b(?:done|complete[d]?|finished|fixed|implemented|works|ready)\b|完成|做完|修好|搞定|可以合并|没有问题/i;
  return sentences.find(item => counted.test(item)) ?? sentences.find(item => done.test(item)) ?? null;
}
