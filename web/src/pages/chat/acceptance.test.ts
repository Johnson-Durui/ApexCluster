import { describe, expect, it } from 'vitest';
import { acceptanceView } from './acceptance';
import { chatListState } from './chatNavigation';

describe('how a turn ended', () => {
  it('is green only when somebody else checked it', () => {
    expect(acceptanceView({ state: 'accepted', by: 'astra' })).toMatchObject({ kind: 'ok', label: '已验收 · Astra' });
    expect(acceptanceView({ state: 'reviewed', by: 'astra', reason: '看过了改动，没有实际运行测试' })).toMatchObject({ kind: 'idle', className: 'reviewed', label: '别人看过 · Astra', reason: '看过了改动，没有实际运行测试' });
    expect(acceptanceView({ state: 'unchecked', reason: '没有交给别人检查' })).toMatchObject({ kind: 'idle', className: 'unchecked', label: '没人验过', reason: '没有交给别人检查' });
    expect(acceptanceView(undefined)).toBeNull();
  });

  it('says the same in English, and shows a reason it does not know as it came', () => {
    expect(acceptanceView({ state: 'accepted', by: 'astra' }, 'en')?.label).toBe('Checked · Astra');
    expect(acceptanceView({ state: 'reviewed', by: 'astra', reason: '检查时有测试没有通过' }, 'en')).toMatchObject({ label: 'Reviewed · Astra', reason: 'a test failed during the check' });
    expect(acceptanceView({ state: 'unchecked', reason: '有步骤没有做成：写文档；负责检查的 astra 现在不能用' }, 'en'))
      .toMatchObject({ label: 'Not checked', reason: 'steps that did not work out: 写文档; astra, who should check, cannot be reached' });
    expect(acceptanceView({ state: 'unchecked', reason: '新的原因' }, 'en')?.reason).toBe('新的原因');
  });

  it('shows it in the chat list, before the plain state', () => {
    expect(chatListState({ status: 'completed' })).toEqual({ kind: 'ok', label: '已完成' });
    expect(chatListState({ status: 'completed', acceptance: { state: 'unchecked', reason: '没有交给别人检查' } })).toMatchObject({ label: '没人验过', reason: '没有交给别人检查' });
    expect(chatListState({ status: 'running', acceptance: { state: 'accepted', by: 'astra' } })).toEqual({ kind: 'run', label: '执行中' });
    expect(chatListState({ status: 'idle' }, 'en')).toEqual({ kind: 'idle', label: 'Not started' });
    expect(chatListState({ status: 'waiting_user', gate: 'A' })).toEqual({ kind: 'you', label: '等你决定 · 关卡 A' });
    expect(chatListState({ status: 'failed', problem: '这个聊天的记录损坏，暂时打不开' })).toEqual({ kind: 'err', label: '打不开', reason: '这个聊天的记录损坏，暂时打不开' });
  });
});
