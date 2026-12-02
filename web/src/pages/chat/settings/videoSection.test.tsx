import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api: request, ApiError: class ApiError extends Error {}, initSession: vi.fn() }));

import {
  getVideoMediaStatus,
  startMinimaxVideo,
  stopMinimaxVideo,
  type ChatSettings,
  type VideoMediaStatusResponse,
} from '../../../lib/chat-api';
import { countSettingsChanges } from './settingsDraft';
import { defaultVideoMedia, effectiveVideoMedia, updateVideoMedia, VideoSettingsSection } from './VideoSection';

const baseSettings = (): ChatSettings => ({
  version: 1,
  skills: [],
  mcp: [],
  media: {
    codex: { enabled: false, allowSubscriptionCalls: false, timeoutMs: 180_000 },
  },
  documentWorker: { enabled: true, url: 'http://127.0.0.1:18781' },
});

const statusFixture = (overrides?: Partial<VideoMediaStatusResponse['providers']>): VideoMediaStatusResponse => ({
  enabled: true,
  activeProvider: 'minimax',
  providers: {
    'builtin-ffmpeg': {
      provider: 'builtin-ffmpeg',
      ready: true,
      binaryPath: 'F:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
      detail: '已检测到本机 FFmpeg',
    },
    minimax: {
      provider: 'minimax',
      ready: true,
      running: true,
      managedByWorkbench: true,
      pid: 9527,
      endpoint: 'http://127.0.0.1:8188',
      installDirExists: true,
      queueRunning: 1,
      queuePending: 2,
      detail: 'ComfyUI MiniMax-H3 在线',
    },
    seedance: {
      provider: 'seedance',
      ready: false,
      running: false,
      endpoint: 'http://127.0.0.1:19876/mcp',
      detail: '未检测到 HTTP MCP 服务',
    },
    flow: {
      provider: 'flow',
      ready: false,
      running: false,
      endpoint: 'http://127.0.0.1:18792/v1/videos/generations',
      detail: '回环网关未响应',
    },
    ...overrides,
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  request.get.mockResolvedValue(statusFixture());
  request.post.mockResolvedValue({ ok: true, status: statusFixture().providers.minimax });
});

describe('video media HTTP client helpers', () => {
  it('calls GET /api/media/video/status and POST start/stop routes for MiniMax', async () => {
    const controller = new AbortController();
    await getVideoMediaStatus(controller.signal);
    await startMinimaxVideo();
    await stopMinimaxVideo();

    expect(request.get).toHaveBeenCalledWith('/api/media/video/status', controller.signal);
    expect(request.post).toHaveBeenNthCalledWith(1, '/api/media/video/minimax/start', {});
    expect(request.post).toHaveBeenNthCalledWith(2, '/api/media/video/minimax/stop', {});
  });
});

describe('VideoSection config helpers', () => {
  it('returns the exact frozen default video configuration', () => {
    const defaults = defaultVideoMedia();
    expect(defaults).toEqual({
      enabled: false,
      provider: 'builtin-ffmpeg',
      timeoutMs: 600_000,
      maxOutputBytes: 100 * 1024 * 1024,
      builtin: {
        ffmpegPath: '',
        ffprobePath: '',
        defaultFps: 24,
        defaultDurationSec: 5,
        defaultWidth: 1280,
        defaultHeight: 720,
        motionEffect: 'ken-burns',
      },
      minimax: {
        endpoint: 'http://127.0.0.1:8188',
        installDir: '',
        autoStart: false,
        startupTimeoutMs: 120_000,
        pollIntervalMs: 2_000,
        defaultWidth: 864,
        defaultHeight: 480,
        defaultDurationSec: 5,
        steps: 8,
        enableAudio: true,
        unetModel: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        loraModel: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
        clipModel: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
        videoVaeModel: 'minimax_h3_video_vae_int8_convrot.safetensors',
        audioVaeModel: 'minimax_h3_audio_vae_fp32.safetensors',
      },
      seedance: {
        transport: 'mcp-http',
        endpoint: 'http://127.0.0.1:19876/mcp',
        statusEndpoint: '',
        mcpToolName: '',
        jianyingKind: 'hub',
        apiKeyEnv: '',
        tokenFilePath: '',
        command: '',
        args: [],
        pollIntervalMs: 3_000,
      },
      flow: {
        transport: 'local-http',
        endpoint: 'http://127.0.0.1:18792/v1/videos/generations',
        statusEndpoint: '',
        model: 'veo-3.1-lite',
        apiKeyEnv: '',
        allowPaidCalls: false,
        command: '',
        args: [],
        pollIntervalMs: 3_000,
      },
    });
  });

  it('merges partial provider updates without clobbering sibling video engines or image media settings', () => {
    const s0 = baseSettings();
    const s1 = updateVideoMedia(s0, { enabled: true, provider: 'minimax', minimax: { autoStart: true, steps: 10 } });
    const s2 = updateVideoMedia(s1, { seedance: { transport: 'local-cli', command: 'python', args: ['seedance.py'] } });

    expect(s2.media.codex).toEqual(s0.media.codex);
    expect(s2.media.video?.enabled).toBe(true);
    expect(s2.media.video?.provider).toBe('minimax');
    expect(s2.media.video?.minimax.autoStart).toBe(true);
    expect(s2.media.video?.minimax.steps).toBe(10);
    expect(s2.media.video?.minimax.endpoint).toBe('http://127.0.0.1:8188');
    expect(s2.media.video?.seedance.transport).toBe('local-cli');
    expect(s2.media.video?.seedance.args).toEqual(['seedance.py']);
    expect(s2.media.video?.flow.model).toBe('veo-3.1-lite');
    expect(effectiveVideoMedia(s0).provider).toBe('builtin-ffmpeg');
    expect(countSettingsChanges(s0, s2)).toBe(1);
  });
});

describe('VideoSettingsSection rendering', () => {
  it('renders builtin-ffmpeg detected path, motionEffect options, and resolution/fps/duration fields', () => {
    const html = renderToStaticMarkup(
      <VideoSettingsSection
        settings={updateVideoMedia(baseSettings(), { enabled: true, provider: 'builtin-ffmpeg' })}
        onChange={vi.fn()}
        initialStatus={statusFixture()}
        disableLiveFetch
      />,
    );
    expect(html).toContain('id="env-video"');
    expect(html).toContain('内置 FFmpeg 合成');
    expect(html).toContain('本地 MiniMax-H3');
    expect(html).toContain('本地 Seedance');
    expect(html).toContain('本地 Flow');
    expect(html).toContain('F:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
    expect(html).toContain('ken-burns');
    expect(html).toContain('zoom-in');
    expect(html).toContain('pan-left');
    expect(html).toContain('static');
    expect(html).toContain('1280');
    expect(html).toContain('720');
  });

  it('renders MiniMax live status, PID, queue counts, and toggles 一键启动 / 停止 disabled states based on running status', () => {
    const settings = updateVideoMedia(baseSettings(), {
      enabled: true,
      provider: 'minimax',
      minimax: { installDir: 'F:\\Models\\MiniMax-H3' },
    });
    const runningHtml = renderToStaticMarkup(
      <VideoSettingsSection settings={settings} onChange={vi.fn()} initialStatus={statusFixture()} disableLiveFetch />,
    );
    expect(runningHtml).toContain('http://127.0.0.1:8188');
    expect(runningHtml).toContain('F:\\Models\\MiniMax-H3');
    expect(runningHtml).toContain('MINIMAX_H3_DIR');
    expect(runningHtml).toContain('PID 9527');
    expect(runningHtml).toContain('工作台托管');
    expect(runningHtml).toContain('队列 1 运行 / 2 等待');
    expect(runningHtml).toContain('autoStart');
    expect(runningHtml).toContain('enableAudio');
    expect(runningHtml).toMatch(/<button[^>]*disabled=""[^>]*>一键启动<\/button>/);
    expect(runningHtml).toMatch(/<button[^>]*class="button compact danger"[^>]*>停止<\/button>/);
    expect(runningHtml).not.toMatch(/<button[^>]*class="button compact danger"[^>]*disabled=""[^>]*>停止<\/button>/);

    const stoppedStatus = statusFixture({
      minimax: {
        provider: 'minimax',
        ready: false,
        running: false,
        endpoint: 'http://127.0.0.1:8188',
        installDirExists: true,
        detail: 'MiniMax-H3 当前未启动',
      },
    });
    const stoppedHtml = renderToStaticMarkup(
      <VideoSettingsSection settings={settings} onChange={vi.fn()} initialStatus={stoppedStatus} disableLiveFetch />,
    );
    expect(stoppedHtml).toContain('MiniMax-H3 当前未启动');
    expect(stoppedHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>一键启动<\/button>/);
    expect(stoppedHtml).toMatch(/<button[^>]*class="button compact danger"[^>]*disabled=""[^>]*>停止<\/button>/);
  });

  it('renders Seedance mcp-http and local-cli fields cleanly', () => {
    const mcpHtml = renderToStaticMarkup(
      <VideoSettingsSection
        settings={updateVideoMedia(baseSettings(), {
          enabled: true,
          provider: 'seedance',
          seedance: { transport: 'mcp-http', mcpToolName: 'seedance_gen', tokenFilePath: 'C:\\tok' },
        })}
        onChange={vi.fn()}
        initialStatus={statusFixture()}
        disableLiveFetch
      />,
    );
    expect(mcpHtml).toContain('http://127.0.0.1:19876/mcp');
    expect(mcpHtml).toContain('seedance_gen');
    expect(mcpHtml).toContain('jianyingKind');
    expect(mcpHtml).toContain('C:\\tok');

    const cliHtml = renderToStaticMarkup(
      <VideoSettingsSection
        settings={updateVideoMedia(baseSettings(), {
          enabled: true,
          provider: 'seedance',
          seedance: { transport: 'local-cli', command: 'F:\\bin\\seedance.exe', args: ['--prompt-file', 'in.json'] },
        })}
        onChange={vi.fn()}
        initialStatus={null}
        disableLiveFetch
      />,
    );
    expect(cliHtml).toContain('F:\\bin\\seedance.exe');
    expect(cliHtml).toContain('--prompt-file');
    expect(cliHtml).toContain('尚未读取实时状态');
  });

  it('renders Flow local-http (with allowPaidCalls for remote HTTPS) and local-cli fields cleanly', () => {
    const httpHtml = renderToStaticMarkup(
      <VideoSettingsSection
        settings={updateVideoMedia(baseSettings(), {
          enabled: true,
          provider: 'flow',
          flow: { transport: 'local-http', model: 'veo-3.1-lite', allowPaidCalls: true },
        })}
        onChange={vi.fn()}
        initialStatus={statusFixture()}
        disableLiveFetch
      />,
    );
    expect(httpHtml).toContain('http://127.0.0.1:18792/v1/videos/generations');
    expect(httpHtml).toContain('veo-3.1-lite');
    expect(httpHtml).toContain('allowPaidCalls');

    const cliHtml = renderToStaticMarkup(
      <VideoSettingsSection
        settings={updateVideoMedia(baseSettings(), {
          enabled: true,
          provider: 'flow',
          flow: { transport: 'local-cli', command: 'python', args: ['flow.py'] },
        })}
        onChange={vi.fn()}
        initialStatus={statusFixture()}
        disableLiveFetch
      />,
    );
    expect(cliHtml).toContain('flow.py');
    expect(cliHtml).not.toContain('allowPaidCalls');
  });
});
