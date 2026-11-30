import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock('./api', () => ({ api: request, ApiError: class ApiError extends Error {}, initSession: vi.fn() }));

import {
  chatApi,
  createChat,
  deployBot,
  fetchBotsStatus,
  fetchBuiltinSkillDetail,
  fetchBuiltinSkillsCatalog,
  orchestrateWithFabelApi,
  previewChatRoute,
  sendBotChat,
  sendMessage,
  stopBot,
} from './chat-api';

beforeEach(() => {
  vi.clearAllMocks();
  request.get.mockResolvedValue({});
  request.post.mockResolvedValue({});
  request.delete.mockResolvedValue({});
});

describe('Wave 2 chat-api client endpoints & payloads', () => {
  it('calls POST /api/chat-route/preview and POST /api/fabel/orchestrate with exact payloads', async () => {
    await previewChatRoute({ prompt: '做一份产品路演 PPT', chatId: 'chat-1', hasAttachments: false });
    await orchestrateWithFabelApi({ prompt: '重构认证模块并补充测试', effort: 'low', createChat: true, title: '重构认证' });

    expect(request.post).toHaveBeenNthCalledWith(1, '/api/chat-route/preview', {
      prompt: '做一份产品路演 PPT',
      chatId: 'chat-1',
      hasAttachments: false,
    });
    expect(request.post).toHaveBeenNthCalledWith(2, '/api/fabel/orchestrate', {
      prompt: '重构认证模块并补充测试',
      effort: 'low',
      createChat: true,
      title: '重构认证',
    });
  });

  it('calls Bot status, deploy, stop, and direct chat routes', async () => {
    await fetchBotsStatus();
    await deployBot('grokbot', { mode: 'local', port: 18782, mockMode: true });
    await stopBot('muse');
    await sendBotChat('grokbot', { message: '你好 GrokBot', chatId: 'chat-1', autoDeployIfStopped: true });

    expect(request.get).toHaveBeenCalledWith('/api/bots', undefined);
    expect(request.post).toHaveBeenNthCalledWith(1, '/api/bots/grokbot/deploy', { mode: 'local', port: 18782, mockMode: true });
    expect(request.post).toHaveBeenNthCalledWith(2, '/api/bots/muse/stop', {});
    expect(request.post).toHaveBeenNthCalledWith(3, '/api/bots/grokbot/chat', {
      message: '你好 GrokBot',
      chatId: 'chat-1',
      autoDeployIfStopped: true,
    });
  });

  it('calls Built-in Skills catalog and detail routes with URL-encoded skill ids', async () => {
    await fetchBuiltinSkillsCatalog();
    await fetchBuiltinSkillDetail('frontend-design');

    expect(request.get).toHaveBeenNthCalledWith(1, '/api/skills/catalog', undefined);
    expect(request.get).toHaveBeenNthCalledWith(2, '/api/skills/catalog/frontend-design', undefined);
  });

  it('supports Wave 2 createChat and sendMessage flags without breaking plain calls', async () => {
    await createChat({
      title: '论文润色',
      autoScenePrompt: '请帮我撰写一篇 NeurIPS 学术论文摘要',
      autoSceneRoute: true,
    });
    await sendMessage('chat-2', '请帮我写一段摘要', 'msg-1', true, undefined, {
      autoSceneRoute: true,
      bypassSmallModelGuard: true,
    });
    await chatApi.send('chat-2', '@muse 今天天气如何', 'msg-2', true, undefined, {
      directBot: 'muse',
      autoDeployIfStopped: true,
    });

    expect(request.post).toHaveBeenNthCalledWith(1, '/api/chats', {
      title: '论文润色',
      autoScenePrompt: '请帮我撰写一篇 NeurIPS 学术论文摘要',
      autoSceneRoute: true,
    });
    expect(request.post).toHaveBeenNthCalledWith(2, '/api/chats/chat-2/messages', {
      text: '请帮我写一段摘要',
      clientMessageId: 'msg-1',
      confirmCost: true,
      autoSceneRoute: true,
      bypassSmallModelGuard: true,
    });
    expect(request.post).toHaveBeenNthCalledWith(3, '/api/chats/chat-2/messages', {
      text: '@muse 今天天气如何',
      clientMessageId: 'msg-2',
      confirmCost: true,
      directBot: 'muse',
      autoDeployIfStopped: true,
    });
  });
});
