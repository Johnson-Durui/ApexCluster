import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { VideoMediaConfig } from './config.js';
import { isRegularFile } from './helpers.js';

const SKIP_SCAN_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'recovery',
  'perflogs',
  'node_modules',
  '.git',
]);

const DEFAULT_WIN_DRIVES = ['D:\\', 'E:\\', 'F:\\', 'G:\\'] as const;

function hasMinimaxComfyEntry(dir: string): boolean {
  return isRegularFile(path.join(dir, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py'));
}

/**
 * Portable install-directory resolution for MiniMax-H3:
 * 1) explicit config.installDir
 * 2) env.MINIMAX_H3_DIR
 * 3) shallow Windows drive scan (D:\..G:\ depth 0..1, skipping system dirs) for MiniMax-H3 containing ComfyUI/main.py
 */
export function resolveMinimaxInstallDir(
  configured: string,
  env: NodeJS.ProcessEnv = process.env,
  searchDrives?: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const explicit = configured.trim();
  if (explicit) return explicit;

  const fromEnv = env.MINIMAX_H3_DIR?.trim();
  if (fromEnv) return fromEnv;

  const drives = searchDrives ?? (platform === 'win32' ? DEFAULT_WIN_DRIVES : []);
  for (const drive of drives) {
    if (!existsSync(drive)) continue;
    const direct = path.join(drive, 'MiniMax-H3');
    if (hasMinimaxComfyEntry(direct)) return direct;

    let entries;
    try {
      entries = readdirSync(drive, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
      const candidate = path.join(drive, entry.name, 'MiniMax-H3');
      if (hasMinimaxComfyEntry(candidate)) return candidate;
    }
  }
  return undefined;
}

export function snapMinimaxDim(value: number): number {
  const clamped = Math.max(32, Math.min(2_048, Math.round(value)));
  return Math.max(32, Math.round(clamped / 32) * 32);
}

/** MiniMax-H3 frame length at 24fps snapped up to 17k + 5 (e.g. 5s -> 124, 15s -> 362). */
export function snapMinimaxLength(seconds: number): number {
  const raw = Math.max(5, Math.round(seconds * 24));
  return raw + ((5 - (raw % 17) + 17) % 17);
}

export interface MinimaxGraphParams {
  prompt: string;
  width: number;
  height: number;
  length: number;
  steps: number;
  seed: number;
  enableAudio: boolean;
  filenamePrefix: string;
  unetModel: string;
  loraModel: string;
  clipModel: string;
  videoVaeModel: string;
  audioVaeModel: string;
  firstFrameRef?: string;
  lastFrameRef?: string;
}

export type ComfyNodeSpec = { class_type: string; inputs: Record<string, unknown> };

/** Verified 15-17 node ComfyUI graph for MiniMax-H3 (T2V / I2V / FL2V + optional audio). */
export function buildMinimaxComfyGraph(params: MinimaxGraphParams): Record<string, ComfyNodeSpec> {
  const width = snapMinimaxDim(params.width);
  const height = snapMinimaxDim(params.height);
  const useLora = Boolean(params.loraModel.trim());
  const modelRef: [string, number] = useLora ? ['2', 0] : ['1', 0];
  const withAudio = params.enableAudio && Boolean(params.audioVaeModel.trim());

  const graph: Record<string, ComfyNodeSpec> = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: params.unetModel, weight_dtype: 'default' } },
    ...(useLora
      ? { '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: params.loraModel, strength_model: 1 } } }
      : {}),
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: params.clipModel, type: 'minimax', device: 'default' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: params.videoVaeModel } },
  };

  if (withAudio) {
    graph['5'] = { class_type: 'VAELoader', inputs: { vae_name: params.audioVaeModel } };
  }

  let firstNodeRef: [string, number] | undefined;
  let lastNodeRef: [string, number] | undefined;
  if (params.firstFrameRef) {
    graph['16'] = { class_type: 'LoadImage', inputs: { image: params.firstFrameRef } };
    firstNodeRef = ['16', 0];
  }
  if (params.lastFrameRef) {
    if (params.lastFrameRef === params.firstFrameRef && firstNodeRef) {
      lastNodeRef = firstNodeRef;
    } else {
      graph['17'] = { class_type: 'LoadImage', inputs: { image: params.lastFrameRef } };
      lastNodeRef = ['17', 0];
    }
  }

  graph['6'] = {
    class_type: 'MiniMaxH3ImageToVideo',
    inputs: {
      clip: ['3', 0],
      vae: ['4', 0],
      prompt: params.prompt,
      width,
      height,
      length: params.length,
      ...(firstNodeRef ? { first_frame: firstNodeRef } : {}),
      ...(lastNodeRef ? { last_frame: lastNodeRef } : {}),
    },
  };
  graph['7'] = { class_type: 'RandomNoise', inputs: { noise_seed: params.seed } };
  graph['8'] = { class_type: 'BasicGuider', inputs: { model: modelRef, conditioning: ['6', 0] } };
  graph['9'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } };
  graph['10'] = { class_type: 'BasicScheduler', inputs: { model: modelRef, scheduler: 'simple', steps: params.steps, denoise: 1 } };
  graph['11'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: { noise: ['7', 0], guider: ['8', 0], sampler: ['9', 0], sigmas: ['10', 0], latent_image: ['6', 1] },
  };
  graph['12'] = { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['4', 0] } };
  if (withAudio) {
    graph['13'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['11', 0], vae: ['5', 0] } };
  }
  graph['14'] = {
    class_type: 'CreateVideo',
    inputs: { images: ['12', 0], fps: 24, ...(withAudio ? { audio: ['13', 0] } : {}) },
  };
  graph['15'] = {
    class_type: 'SaveVideo',
    inputs: { video: ['14', 0], filename_prefix: params.filenamePrefix, format: 'auto', 'format.codec': 'auto', codec: 'auto' },
  };

  return graph;
}

export interface ComfyOutputFileRef {
  filename: string;
  subfolder: string;
  type: string;
}

/**
 * ComfyUI SaveVideo puts `.mp4` under `outputs["15"].images[0]` (via PreviewVideo.as_dict()).
 * Scans node "15" first then all output nodes across all array fields for `.mp4`/`.webm`/`.mkv`.
 */
export function extractComfyVideoOutput(historyEntry: unknown): ComfyOutputFileRef | null {
  if (!historyEntry || typeof historyEntry !== 'object') return null;
  const outputs = (historyEntry as { outputs?: unknown }).outputs;
  if (!outputs || typeof outputs !== 'object' || Array.isArray(outputs)) return null;
  const map = outputs as Record<string, unknown>;
  const nodeOrder = ['15', ...Object.keys(map).filter(k => k !== '15')];

  for (const nodeId of nodeOrder) {
    const nodeOut = map[nodeId];
    if (!nodeOut || typeof nodeOut !== 'object' || Array.isArray(nodeOut)) continue;
    for (const value of Object.values(nodeOut as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.filename === 'string' && /\.(mp4|webm|mkv)$/i.test(rec.filename)) {
          return {
            filename: rec.filename,
            subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
            type: typeof rec.type === 'string' && rec.type ? rec.type : 'output',
          };
        }
      }
    }
  }
  return null;
}

export interface MinimaxSpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export type MinimaxSpawnResolver = (config: VideoMediaConfig['minimax'], url: URL) => MinimaxSpawnSpec;

export function defaultMinimaxSpawnSpec(
  config: VideoMediaConfig['minimax'],
  url: URL,
  env: NodeJS.ProcessEnv = process.env,
  searchDrives?: readonly string[],
): MinimaxSpawnSpec {
  const installDir = resolveMinimaxInstallDir(config.installDir, env, searchDrives);
  if (!installDir || !existsSync(installDir)) {
    throw new Error(`MiniMax-H3 安装目录不存在（请在设置中配置 installDir 或设置 MINIMAX_H3_DIR）: ${installDir || '(未找到)'}`);
  }
  const pythonExe = path.join(installDir, 'ComfyUI_windows_portable', 'python_embeded', 'python.exe');
  const mainPy = path.join(installDir, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py');
  if (!isRegularFile(pythonExe)) throw new Error(`未找到 MiniMax-H3 Python 可执行文件: ${pythonExe}`);
  if (!isRegularFile(mainPy)) throw new Error(`未找到 MiniMax-H3 ComfyUI 入口脚本: ${mainPy}`);

  const tempDir = path.join(installDir, 'work', 'temp');
  const tmpDir = path.join(installDir, 'work', 'tmp');
  const hfHome = path.join(installDir, 'work', 'cache', 'huggingface');
  const torchHome = path.join(installDir, 'work', 'cache', 'torch');
  for (const dir of [tempDir, tmpDir, hfHome, torchHome]) mkdirSync(dir, { recursive: true });

  const rawHost = url.hostname.replace(/^\[|\]$/g, '');
  const listenHost = rawHost.toLowerCase() === 'localhost' ? '127.0.0.1' : rawHost;
  const port = url.port || '8188';

  return {
    command: pythonExe,
    args: [
      '-s', mainPy,
      '--base-directory', installDir,
      '--temp-directory', tempDir,
      '--listen', listenHost,
      '--port', port,
      '--offline',
      '--disable-pinned-memory',
      '--fast-disk',
      '--cache-none',
      '--disable-auto-launch',
    ],
    cwd: installDir,
    env: { ...env, TEMP: tmpDir, TMP: tmpDir, HF_HOME: hfHome, TORCH_HOME: torchHome },
  };
}
