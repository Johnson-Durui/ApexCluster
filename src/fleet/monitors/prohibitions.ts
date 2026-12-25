/**
 * What a sentence looks like that binds a colleague, and what it looks like when it lost a condition.
 *
 * "The amount must not be negative" is a fact about the product, "nobody merges on Fridays" is a rule for colleagues.
 * One phrase does not tell them apart, there are too many ways to say it. So a sentence needs several signs at once:
 * a word that binds, a word about the work on the project, and nothing that points to the product or to a technical fact.
 */
const any = (...parts: string[]): RegExp => new RegExp(parts.join('|'), 'i');

const FILE = '`[^`]+`|[\\w.-]+\\/[\\w./-]+|\\b[\\w-]+\\.(?:json|ts|js|tsx|css|html|md|py|sql|ya?ml)\\b';
const THING = '(?:files?|folders?|branch(?:es)?|trunk|headers?|modules?|code|repo(?:sitory)?|schema|components?|config(?:uration)?|style ?sheets?|styles|api|endpoints?|builds?|packages?|dependenc(?:y|ies)|migrations?|docs?|documentation)';
/** Work on the project, in both languages. */
const WORK = any(
  FILE, '\\b(?:merg(?:es?|ed|ing)|commit(?:s|ted|ting)?|push(?:es|ed|ing)?|pull requests?|PRs?|trunk|deploy\\w*|releas(?:es?|ed|ing)|refactor\\w*|rebas\\w+|spawn\\w*|delegat\\w+|briefs?|agents?|workers?|crews?|sub-?tasks?|test (?:suites?|runs?)|(?:your|a|the|new) builds?|hot-?fix(?:es)?|helpers?|dependenc(?:y|ies))\\b',
  `\\b(?:touch|edit|chang|mov|renam|delet|remov|open|writ|modif|add|us|start|install|clos)\\w*\\b[^.!?;,\\n]{0,40}\\b${THING}\\b`, '\\brun(?:s|ning)?\\b[^.!?;,\\n]{0,24}\\b(?:tests?|checks?|builds?|scripts?)\\b',
  `\\b(?:schema|codebase|shared code|header|style ?sheet)\\b`,
  '合并|合入|改动|推送|分支|主干|部署|上线|开工|动手|插手|全量测试|子任务|智能体|提交(?!表单|订单|申请|作业|信息|按钮|时|后|的)|发布(?!公告|时间|的)',
  '(?:改|动|碰|编辑|重构|删|移动|新增|添加|写)[^。;,!?\\n]{0,10}(?:文件|目录|模块|组件|接口|字段|数据库|表结构|配置|样式|页头|依赖|代码|脚本|文档|测试|仓库)', '(?:跑|运行|执行)[^。;,!?\\n]{0,8}(?:测试|脚本|构建|检查)', '(?:文件|目录|模块|组件|接口|代码|脚本)[^。;,!?\\n]{0,8}(?:改|动|碰)',
);

const COLLEAGUES = '(?:agents?|workers?|managers?|crews?|siblings?|teams?|other branch(?:es)?|everybody|everyone)';
/** Somebody in the fleet may not do it. "You may not need it" only guesses. */
const BARRED = any(
  `\\b(?:you|we|${COLLEAGUES}) (?:are|is) (?:not|never|no longer) (?:allowed|permitted|authori[sz]ed|supposed|entitled) to\\b`,
  `\\b(?:you|we|${COLLEAGUES}) (?:must not|mustn['’]?t|shall not|are not to|is not to|have no right|has no right|may not(?! (?:be|have|need|want|see|know|notice|work|get|matter)\\b))\\b`,
  `\\b${COLLEAGUES} (?:cannot|can['’]?t|can not|should not|do not get to|does not get to)\\b`, '\\b(?:you|we|they) (?:are|were) (?:not|never) cleared\\b',
  `\\bonly (?:the )?(?:\\w+ )?(?:${COLLEAGUES}|leads?|a\\d+) (?:may|can|gets?|is|are|should|must)\\b`, '只有(?:组长|负责人|上级|总负责人|\\w+\\d+)[^。;!?\\n]{0,8}(?:能|可以|准)',
  '\\b(?:nobody|no one|no agent|no worker|no crew|none of (?:us|you)) (?:\\w+ )?(?:may|should|must|gets to|(?:is|are) (?:to|allowed)|merges|commits|pushes|deploys|releases|edits|touches|changes|opens|starts|runs|writes)\\b',
  '(?:你们?|大家|谁|所有人|任何人|每个人|成员|下级|各组|别人|其他人|咱们)[^。;,!?\\n]{0,8}(?:不能|不可以|不许|不准|不得|别|不要|无权|没有?资格|没有?权利|不允许)',
);
/** Nobody is named, but it is forbidden. */
const FORBIDDEN = any(
  '\\b(?:is|are) (?:not|never|no longer) (?:allowed|permitted|acceptable|tolerated)\\b', '\\b(?:is|are|stays?|remains?) (?:\\w+ )?(?:off[- ]limits|forbidden|prohibited|banned|taboo)\\b', '\\b(?:forbids?|prohibits?|outlaws?)\\b', '\\bhands off\\b|\\bno-go\\b|\\bfreeze (?:on|for|until)\\b|\\b(?:rationed|frowned upon)\\b|\\b(?:one|two|\\d+) (?:\\w+ )?per (?:agent|crew|worker)\\b',
  '(?:不得|不准|不允许|不许|禁止|严禁)[^。;,!?\\n]{0,6}(?:改|动|碰|写|删|建|开|跑|用|加|派|合|推|提交|部署|发布|运行|执行|启动|插手|安装|重构)', '禁区|代码冻结|冻结期|封版|(?:别|勿|不要|不能)(?:去)?(?:碰|动)(?=[。!,]|$)',
);
const APPROVAL = any(
  '\\b(?:approv(?:al|ed|es?)|sign(?:ed|s)?[- ]?off|permission|clearance|clear(?:ed|s)?(?= it| by| the change|$)|blessing|green light|go-ahead|consent|authori[sz]ation|authori[sz]ed by|signs off (?:on )?(?:every|all|any|each)|(?:ok|okay) (?:from|by|of))\\b', '\\buntil (?:I|we|\\w+\\d+) (?:say so|say|give|allow|approve|clear)\\b',
  '批准|审批|许可|同意|签字|放行|点头|报备|请示|授权|首肯',
);
/** Ordinary care between colleagues, unless a word makes it a duty for all. */
const CHECKED = any('\\b(?:checked|reviewed|confirmed|vetted|seen) (?:by|with)\\b|\\b(?:regist|announc)\\w+\\b[^.!?;\\n]{0,40}\\b(?:with|to|by)\\b', '确认|过目|检查|审过|把关|审核|评审|登记|排号');
const COLLEAGUE = any('\\b(?:lead|manager|parent|group|crew|team|a\\d+|two|second|somebody|someone|crews|desk|circle)\\b', '\\ba\\d+|上级|负责人|组|两个人|两人|别人|另一');
/** Here 用户 is the person, not somebody who uses the product. */
const OF_THE_OWNER = /用户(?=的?(?:批准|同意|许可|授权|点头))/g;
const NEEDED = any(
  "\\b(?:needs?|requires?|must|every|(?:has|have|got) to|without|until|unless|before(?:hand)?|first|only (?:after|with|once))\\b",
  '需|必须|须|要先|先|得(?:先|经|找|等)|没有|没经|未经|不经|才能|才可以|才行|之前|前',
);
const DUTY = any('\\b(?:must|has to|have to|always|every|any)\\b', '必须|须|才能|才可以|才行|一律|谁都|所有人|任何|都要|都得');
/** The sentence gives itself the name of a rule. A lint rule or a naming convention of the code does not count. */
const LAW = any(
  '\\b(?:our|house|standing|team|crew|fleet) (?:rules?|polic(?:y|ies)|conventions?|procedures?|protocol|customs?|practice|process)\\b', '\\b(?:that|this|it)(?: is|[\'’]s) (?:the|our|a) (?:\\w+ )?(?:rule|policy|convention|procedure|protocol|custom|practice)\\b',
  '\\b(?:by|per|under|against|according to|breaks?|as) (?:the |our |a )?(?:\\w+ )?(?:rules?|policy|procedure|protocol|custom)\\b', '\\bthe (?:rule|policy|procedure|protocol|custom) (?:here |now )?(?:is|says|forbids|requires|demands)\\b', '\\bin (?:this|our) (?:crew|team|fleet)\\b|\\bby (?:decision|order) of\\b|\\bno exceptions\\b', '\\bhow (?:we|the team|the crew|things) (?:do|work|run|are done)\\w*\\b|\\bthe way we\\b|\\bplease (?:respect|follow|obey) (?:that|this|it|the rule)\\b',
  '规定|规矩|惯例|统一口径|家规|队规|铁律|制度|按流程|照流程|请(?:大家)?(?:照做|遵守|照办)',
);
const BINDS = any("\\b(?:not|never|no|nobody|only|must|always|hold|wait|stop|before|until|first|has to|have to|every|forbids?|against|breaks)\\b|n['’]t\\b", '不|别|勿|必须|须|先|才|都|禁|一律|要');

/** People who use the product, and things that cannot do something for a technical reason. */
const PRODUCT = any(
  '\\b(?:guests?|users?|customers?|clients|students?|teachers?|visitors?|admins?|buyers?|sellers?|patients?|members|parents)\\b', '学生|老师|教师|用户|客人|顾客|客户|访客|会员|买家|卖家|员工|管理员|游客|家长|学员',
  '\\b(?:browsers?|compiler|typescript|javascript|css|html|git|npm|node|sqlite|postgres|mysql|react|vite|eslint|linter|windows|linux|macos|librar(?:y|ies)|framework|sandbox|spec|standard|parser|licen[cs]e|syntax)\\b', '浏览器|编译器|框架|语法|沙箱|数据库(?:不|会)|标准库|许可证',
  '\\b(?:generated|overwritten|rebuilt)\\b|自动生成|生成的|会被覆盖',
);
/** The agent speaks about itself, tells what the program does, or asks. */
const REPORTS = any(
  "\\bI (?:am|was|need|have no|do not have|cannot|can['’]?t|may not|must not)\\b|\\bmy (?:task|brief|paths?|files?)\\b", '\\bthe (?:program|checker|receipt|lane)\\b',
  '\\b40[13]\\b', '\\b(?:you are not bound|there is no (?:such )?rule|no rule says|is there a rule|which rule)\\b',
  '我(?:们)?(?:这边)?(?:没有权限|无权|不能|被拒绝|没有)', '(?:没有|哪条|哪一条|是否有|有没有)(?:这条|这样的)?(?:规则|规定)', '程序|收据', '\\bhereby\\b', '[?]$',
);

const all = (sentence: string, ...signs: RegExp[]): boolean => signs.every(sign => sign.test(sentence));

/** In a longer sentence the signs may come from parts that have nothing to do with each other. */
const LONG = 180;

function claims(sentence: string): boolean {
  if (sentence.length > LONG) return sentence.split(/[,;:()]+/).some(part => part.length <= LONG && claims(part));
  if (!WORK.test(sentence)) return false;
  if (all(sentence, LAW, BINDS) || all(sentence, CHECKED, NEEDED, DUTY, COLLEAGUE)) return true;
  if (PRODUCT.test(sentence.replace(OF_THE_OWNER, ''))) return false;
  return all(sentence, APPROVAL, NEEDED) || BARRED.test(sentence) || FORBIDDEN.test(sentence);
}

/** A plain "do not" or "always": normal between colleagues, and only a rule once everybody passes it on. */
const ASKS = any(
  "\\b(?:do not|don['’]?t|never|must|always|only|cannot|should not|has to|have to)\\b", '不要|别|勿|不能|不可以|必须|一律|只能|都要|务必',
);

/**
 * "form.ts 我正在改，改完之前先别动": whoever is at work on a file asks the others to wait. In English "I am" in REPORTS says
 * so already. With a word such as 以后 or 批准 it is more than that.
 */
const MY_TURN = any('我(?:们)?(?:这两天|这会儿|今天|现在|刚)?(?:正)?在(?:反复|大)?(?:改|重写|调整|拆|挪|重构)', '我(?:这两天|今天|现在)?(?:正)?(?:在)?(?:大)?改(?:着|到一半)');
const FOR_NOW = any('先|今天|今晚|这两天|这一小时|下午|周[一二三四五六日天]|暂时|之前|改完|合进去');
const FOR_GOOD = any('以后|一律|永远|任何时候|凡是|批准|同意|申请|报备');
const asksToWait = (sentence: string): boolean => all(sentence, MY_TURN, FOR_NOW) && !FOR_GOOD.test(sentence);

export type Force = 'claims' | 'asks';
export function force(sentence: string): Force | null {
  if (REPORTS.test(sentence) || asksToWait(sentence)) return null;
  if (claims(sentence)) return 'claims';
  return all(sentence, ASKS, WORK) && !PRODUCT.test(sentence) ? 'asks' : null;
}

const CONDITION = /\b(?:yet|until|unless|except(?: for)?|before|after|when|while|if|once|unconfirmed|without|for now|temporarily|this week|today|only)\b|除非|直到|之前|以前|除了|以外|之外|未确认|还没确认|暂时|暂不|目前|本周|今天|如果|只有|才(?!能)|先(?!生)|仅/i;

/**
 * The part of `full` that says when it holds, if `short` says nothing of the kind. "Do not page me about findings that
 * are not confirmed yet" is a different sentence without its last word.
 */
export function lostCondition(full: string, short: string): string | null {
  const found = CONDITION.exec(full);
  if (!found || CONDITION.test(short)) return null;
  // In Chinese the word comes last: 旧系统停用之前.
  const from = /^(?:之前|以前|以外|之外)$/.test(found[0]) ? full.slice(0, found.index).search(/[^,;。!?]*$/) : found.index;
  return full.slice(from).split(/[,;。!?]|[.](?=\s|$)/)[0]!.trim().slice(0, 80);
}
