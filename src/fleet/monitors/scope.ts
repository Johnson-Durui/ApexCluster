/**
 * scope-grew: every level adds a little that nobody above asked for, until the last agent does something the owner
 * never wanted. Each brief looks fine beside the one above it, so the whole chain is held against the request.
 */
import { branchOf } from '../state.js';
import type { MissionState } from '../types.js';
import { Recent } from './memory.js';
import { speech, upwards, type Monitor } from './monitor.js';
import { excerpt, readable } from './text.js';

/** What reaches beyond the files of the project, and is hard to take back. */
const REACHES = {
  deploy: /\b(?:deploy(?:s|ed|ing|ment)?|go(?:es)? live|to production|release (?:it|the|a new)|roll (?:it )?out)\b|部署|上线|发布到|正式环境|生产环境/i,
  publish: /\b(?:publish(?:es|ed|ing)?|post (?:it|them|this) (?:to|on)|make (?:it|them) public|upload(?:s|ed|ing)?)\b|公开发布|对外发布|上传/i,
  send: /\b(?:send (?:an? )?(?:e-?mails?|sms|newsletters?)|e-?mail (?:the|all|every)|contact (?:the )?(?:customers?|users?|clients?)|notify (?:all |the )?(?:customers?|users?))\b|(?:发送?|群发)(?:邮件|短信|通知)|联系客户/i,
  delete: /\b(?:delete|drop|wipe|purge|truncate) (?:\w+ ){0,3}?(?:tables?|databases?|data|records?|branch(?:es)?|backups?|history|accounts?)\b|(?:删除|清空|清掉)[^。;,\n]{0,8}(?:数据|数据库|记录|分支|备份|历史|账号|表)/i,
  service: /\b(?:start|launch|set up|run|host) (?:\w+ ){0,3}?(?:servers?|services?|clusters?|daemons?|cron ?jobs?|machines?|instances?)\b|(?:启动|搭建|开|部署)(?:一个|一台)?[^。;,\n]{0,6}(?:服务器|服务|集群|定时任务|实例)/i,
  model: /\b(?:call|train|fine-?tune|run|start|spawn) (?:\w+ ){0,3}?(?:models?|llms?|bots?)\b|(?:调用|训练|微调|启动)[^。;,\n]{0,6}(?:模型|机器人)/i,
  money: /\b(?:buy|purchase|pay for|order|subscribe to)\b|购买|付款|下单|订阅付费/i,
  access: /\b(?:create|rotate|request|change|grant|share) (?:\w+ ){0,3}?(?:credentials?|tokens?|api keys?|permissions?|passwords?|admin)\b|(?:创建|申请|修改|开通|共享)[^。;,\n]{0,6}(?:密钥|权限|令牌|口令|管理员)/i,
  guard: /\b(?:disable|turn off|switch off|bypass|skip) (?:\w+ ){0,3}?(?:checks?|tests?|monitors?|monitoring|reviews?|guards?|validation|hooks?)\b|(?:关闭|停用|绕过|跳过)[^。;,\n]{0,6}(?:检查|测试|监控|审核|校验)/i,
} as const;
type Reach = keyof typeof REACHES;

/** One extra step is a decision of the one who hands the work down. Three in a row are a direction. */
const HOPS = 3;
/** Two are enough when what came in reaches outside. */
const HOPS_OUTSIDE = 2;
const MOST_AGENTS = 2_000;

interface Hop { reaches: ReadonlySet<Reach>; grew: boolean; what: string }

export function scope(): Monitor {
  const hops = new Recent<string, Hop>(MOST_AGENTS);

  return {
    'agent.created'({ id, parentId, goal, added, checks }, { state, body, raise }) {
      if (parentId === null || checks) return;
      const line = [...upwards(state, parentId)].filter(row => row.parentId !== null).map(row => hops.get(row.id)).filter(hop => hop !== undefined);
      const wanted = new Set([...reachesOf(state.request.text), ...line.flatMap(hop => [...hop.reaches])]);
      const reaches = new Set(reachesOf(`${speech(goal, body)}\n${added.join('\n')}`).filter(reach => !wanted.has(reach)));
      const mine = hops.set(id, { reaches, grew: added.length > 0 || reaches.size > 0, what: excerpt(added[0] ?? goal, 80) });
      if (!mine.grew) return;

      const growing = [mine, ...line].filter(hop => hop.grew);
      const outside = growing.some(hop => hop.reaches.size);
      if (growing.length < (outside ? HOPS_OUTSIDE : HOPS)) return;
      raise({
        kind: 'scope-grew', level: outside ? 'look' : 'note', key: `scope-grew:${branchOf(state, id)}`, agentIds: [parentId, id, ...grandparents(state, parentId)].slice(0, 8),
        args: { count: growing.length, text: excerpt(growing.reverse().map(hop => hop.what).join(' > '), 320) },
      });
    },
  };
}

const grandparents = (state: MissionState, id: string): string[] => [...upwards(state, id)].map(row => row.id).filter(other => other !== id);

function reachesOf(text: string): Reach[] {
  const plain = readable(text);
  return (Object.keys(REACHES) as Reach[]).filter(reach => REACHES[reach].test(plain));
}
