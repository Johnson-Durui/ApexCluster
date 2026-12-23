export const roleLabel = { claude: 'Claude', astra: 'Astra', sol: 'Sol', grok: 'Grok', both: '两边一致' };
export const phaseLabels: Record<string, string> = { intake: '录入需求', clarify: '澄清提问', qgroup: '问题分组提示', digest: '构建摘要', answering: '回答问题', propose: '独立提案', review: '交叉评审', framework_gate: '确认框架 G2', recheck: '复核分歧', adjudicate: 'Ultra 裁决', docs: '文档撰写', docs_gate: '文档确认 G3', validate: 'MVP 构建', build: 'MVP 构建', evaluate: '独立评审', final_review: 'Claude 终审', final_gate: '验收 G4', prd_writing: 'PRD 撰写', prd_gate: 'PRD 确认 G5', done: '已结束', probe: '环境探测', handbook: '架构说明手册', devdoc: '开发文档', prd: 'PRD' };
export const statusLabels: Record<string, string> = { queued: '排队中', running: '进行中', succeeded: '生成完成', failed: '失败', cancelled: '已取消', timed_out: '已超时', interrupted: '已中断', waiting_user: '等待你确认', blocked: '已阻塞', completed: '已完成', pending: '待校验', valid: '输出合法', repaired: '输出已修复', invalid: '输出不合法', 'n/a': '无需校验', viable: '可行', conditional: '有条件', eliminated: '已淘汰', preparing: '准备中', verifying: '核验中', evaluating: '独立评审中', final_review: 'Claude 终审中', passed: '已通过', inconclusive: '证据不足', awaiting_manual: '等待人工验收', verified_pass: '日志核验通过', verified_fail: '日志核验失败', not_observed: '未观察到', awaiting_user: '等待人工确认', user_pass: '人工通过', user_fail: '人工未通过', pass: '满足', fail: '不满足', cannot_verify: '无法复现核验', accept: '接受', accept_with_notes: '带意见接受', reject: '拒绝', rework: '需返工', exhausted: '预算耗尽', stopped: '已停止', unknown: '未知', disputed: '有分歧', done: '已完成', open: '未回答', answered: '已回答', skipped: '采用默认', unsure: '暂不确定' };
export const statusLabel = (value: string) => statusLabels[value] ?? value;
export const outcomeLabels: Record<string, string> = { recommend: '推荐方案', single: '唯一可行方案', tie: '方案平局', needs_verification: '需要先验证', none_viable: '暂无可行方案' };
/** 实时日志里的事件类型 */
export const progressKindLabels: Record<string, string> = { started: '启动', tool: '工具', message: '输出', retry: '重试', usage: '用量', stderr: '错误输出', info: '进度' };
export const taskStatusTone = (status: string) => status === 'succeeded' ? 'ok' : status === 'failed' || status === 'timed_out' ? 'bad' : status === 'running' ? 'info' : status === 'interrupted' || status === 'cancelled' ? 'warn' : '';
export const validityTone = (value: string) => value === 'valid' ? 'ok' : value === 'repaired' ? 'warn' : value === 'invalid' ? 'bad' : '';
export const formatDate = (value: string) => new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export const formatTime = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
/** The first line of a message as a title: whole words, and a mark where something was left out. */
export function titleOf(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0]!.trim();
  const letters = Array.from(line);
  if (letters.length <= 48) return line;
  const cut = letters.slice(0, 47).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > 28 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
export const duration = (ms: number) => ms < 1000 ? `${ms} 毫秒` : ms < 60000 ? `${(ms / 1000).toFixed(1)} 秒` : ms < 3600000 ? `${Math.floor(ms / 60000)} 分 ${Math.round(ms % 60000 / 1000)} 秒` : `${Math.floor(ms / 3600000)} 小时 ${Math.round(ms % 3600000 / 60000)} 分`;
