import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveCommand, runProcess, type ResolvedCommand } from '../../adapters/process.js';
import type { VideoMediaConfig } from './config.js';
import { assertVideoBytes, isRegularFile, readSafeLocalFile, resolveAspectDimensions, sha256 } from './helpers.js';
import type {
  StagedMediaFile,
  VideoEngineOutput,
  VideoGenerateInput,
  VideoMotionEffect,
  VideoProviderRuntimeStatus,
} from './types.js';

export interface ResolvedFfmpegBinaries {
  ffmpegPath?: string;
  ffprobePath?: string;
  error?: string;
}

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

function discoverMediaToolRoots(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  searchDrives?: readonly string[],
): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string) => {
    const key = dir.toLowerCase();
    if (!seen.has(key) && existsSync(dir)) {
      seen.add(key);
      roots.push(dir);
    }
  };

  const fromEnv = env.MEDIA_TOOLS_DIR?.trim();
  if (fromEnv) add(path.resolve(fromEnv));

  const drives = searchDrives ?? (platform === 'win32' ? DEFAULT_WIN_DRIVES : []);
  for (const drive of drives) {
    if (!existsSync(drive)) continue;
    add(path.join(drive, 'media-tools'));
    let entries;
    try {
      entries = readdirSync(drive, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
      add(path.join(drive, entry.name, 'media-tools'));
    }
  }
  return roots;
}

function findBinaryUnderRoots(roots: readonly string[], exeName: string, maxDepth = 4): string | undefined {
  const targetLower = exeName.toLowerCase();
  const candidates: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || !existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === targetLower) {
        candidates.push(full);
      } else if (entry.isDirectory() && depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  };

  for (const root of roots) walk(root, 0);
  if (!candidates.length) return undefined;
  candidates.sort((a, b) => {
    const aBin = path.basename(path.dirname(a)).toLowerCase() === 'bin' ? 0 : 1;
    const bBin = path.basename(path.dirname(b)).toLowerCase() === 'bin' ? 0 : 1;
    return aBin - bBin || b.localeCompare(a);
  });
  return candidates[0];
}

export function resolveFfmpegBinaries(
  config: VideoMediaConfig['builtin'],
  opts: {
    env?: NodeJS.ProcessEnv;
    searchRoots?: readonly string[];
    searchDrives?: readonly string[];
    platform?: NodeJS.Platform;
  } = {},
): ResolvedFfmpegBinaries {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const roots = opts.searchRoots ?? discoverMediaToolRoots(env, platform, opts.searchDrives);
  const ffmpegExe = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const ffprobeExe = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';

  let ffmpegPath: string | undefined;
  const configuredFfmpeg = config.ffmpegPath.trim();
  if (configuredFfmpeg) {
    const resolved = path.resolve(configuredFfmpeg);
    if (!isRegularFile(resolved)) {
      return { error: `配置的 ffmpegPath 不存在: ${configuredFfmpeg}` };
    }
    ffmpegPath = resolved;
  } else {
    const envPath = env.FFMPEG_PATH?.trim();
    if (envPath && isRegularFile(envPath)) {
      ffmpegPath = path.resolve(envPath);
    } else {
      const fromPath = resolveCommand('ffmpeg', { env, platform });
      if (fromPath && isRegularFile(fromPath.file)) {
        ffmpegPath = fromPath.file;
      } else {
        ffmpegPath = findBinaryUnderRoots(roots, ffmpegExe);
      }
    }
  }

  let ffprobePath: string | undefined;
  const configuredProbe = config.ffprobePath.trim();
  if (configuredProbe) {
    const resolved = path.resolve(configuredProbe);
    if (isRegularFile(resolved)) ffprobePath = resolved;
  } else {
    const envProbe = env.FFPROBE_PATH?.trim();
    if (envProbe && isRegularFile(envProbe)) {
      ffprobePath = path.resolve(envProbe);
    } else if (ffmpegPath) {
      const sibling = path.join(path.dirname(ffmpegPath), ffprobeExe);
      if (isRegularFile(sibling)) ffprobePath = sibling;
    }
    if (!ffprobePath) {
      const fromPath = resolveCommand('ffprobe', { env, platform });
      if (fromPath && isRegularFile(fromPath.file)) ffprobePath = fromPath.file;
    }
    if (!ffprobePath) {
      ffprobePath = findBinaryUnderRoots(roots, ffprobeExe);
    }
  }

  if (!ffmpegPath) {
    return { ffprobePath, error: '未在配置、FFMPEG_PATH、PATH 或本机媒体工具目录 (MEDIA_TOOLS_DIR) 中找到 ffmpeg' };
  }
  return { ffmpegPath, ffprobePath };
}

function snapEven(value: number): number {
  return Math.max(64, Math.floor(value / 2) * 2);
}

function zoompanExpr(index: number, effect: VideoMotionEffect, frames: number, width: number, height: number, fps: number): string {
  const denom = Math.max(1, frames - 1);
  if (effect === 'zoom-in') {
    return `zoompan=z='1+0.20*on/${denom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
  }
  if (effect === 'pan-left') {
    return `zoompan=z='1.15':x='(iw-iw/zoom)*(1-on/${denom})':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
  }
  // ken-burns: alternate direction across storyboard frames for natural motion
  const xExpr =
    index % 2 === 0
      ? `(iw-iw/zoom)*(0.25+0.50*on/${denom})`
      : `(iw-iw/zoom)*(0.75-0.50*on/${denom})`;
  return `zoompan=z='1+0.16*on/${denom}':x='${xExpr}':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
}

function buildStoryboardArgs(opts: {
  framePaths: string[];
  audioPath?: string;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  motion: VideoMotionEffect;
}): string[] {
  const { framePaths, audioPath, outputPath, width, height, fps, durationSec, motion } = opts;
  const args: string[] = ['-hide_banner', '-loglevel', 'error'];

  if (framePaths.length === 1) {
    const frames = Math.max(2, Math.round(durationSec * fps));
    if (motion === 'static') {
      args.push('-loop', '1', '-t', durationSec.toFixed(3), '-i', framePaths[0]!);
    } else {
      args.push('-i', framePaths[0]!);
    }
    if (audioPath) args.push('-i', audioPath);

    const vFilter =
      motion === 'static'
        ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${fps},setsar=1,format=yuv420p`
        : `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},${zoompanExpr(0, motion, frames, width, height, fps)},setsar=1,format=yuv420p`;

    args.push('-vf', vFilter);
    if (audioPath) {
      args.push('-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '128k', '-shortest');
    } else {
      args.push('-an');
    }
  } else {
    const count = framePaths.length;
    const fadeSec = Math.min(0.6, Math.max(0.2, durationSec / (count * 3)));
    const clipSec = Math.max(fadeSec + 0.3, (durationSec + fadeSec * (count - 1)) / count);
    const clipFrames = Math.max(2, Math.round(clipSec * fps));

    for (const framePath of framePaths) {
      if (motion === 'static') {
        args.push('-loop', '1', '-t', clipSec.toFixed(3), '-i', framePath);
      } else {
        args.push('-i', framePath);
      }
    }
    if (audioPath) args.push('-i', audioPath);

    const filterParts: string[] = [];
    for (let i = 0; i < count; i++) {
      if (motion === 'static') {
        filterParts.push(
          `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${fps},setsar=1,format=yuv420p,settb=1/${fps}[v${i}]`,
        );
      } else {
        filterParts.push(
          `[${i}:v]scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},${zoompanExpr(i, motion, clipFrames, width, height, fps)},setsar=1,format=yuv420p,settb=1/${fps}[v${i}]`,
        );
      }
    }

    let prevLabel = 'v0';
    for (let i = 1; i < count; i++) {
      const nextLabel = i === count - 1 ? 'vout' : `x${i}`;
      const offset = i * (clipSec - fadeSec);
      filterParts.push(
        `[${prevLabel}][v${i}]xfade=transition=fade:duration=${fadeSec.toFixed(3)}:offset=${offset.toFixed(3)}[${nextLabel}]`,
      );
      prevLabel = nextLabel;
    }

    args.push('-filter_complex', filterParts.join(';'), '-map', '[vout]');
    if (audioPath) {
      args.push('-map', `${count}:a:0`, '-c:a', 'aac', '-b:a', '128k', '-shortest');
    } else {
      args.push('-an');
    }
  }

  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', outputPath);
  return args;
}

function buildProceduralCardArgs(opts: {
  prompt: string;
  audioPath?: string;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}): string[] {
  const { prompt, audioPath, outputPath, width, height, fps, durationSec } = opts;
  const digest = sha256(prompt);
  // Derive deterministic deep-toned canvas + bright accent colors from the prompt hash (no font files required).
  const r = 24 + (Number.parseInt(digest.slice(0, 2), 16) % 56);
  const g = 28 + (Number.parseInt(digest.slice(2, 4), 16) % 64);
  const b = 42 + (Number.parseInt(digest.slice(4, 6), 16) % 80);
  const baseHex = [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  const accent1 = digest.slice(6, 12);
  const accent2 = digest.slice(12, 18);

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=0x${baseHex}:s=${width}x${height}:r=${fps}:d=${durationSec.toFixed(3)}`,
  ];
  if (audioPath) args.push('-i', audioPath);

  const bar1Y = Math.round(height * 0.24);
  const bar1H = Math.max(8, Math.round(height * 0.04));
  const bar2Y = Math.round(height * 0.72);
  const bar2H = Math.max(6, Math.round(height * 0.03));
  const boxW = Math.max(32, Math.round(width * 0.36));
  const boxX1 = Math.round(width * 0.14);
  const boxX2 = Math.round(width * 0.5);

  const vFilter = [
    `hue=H='28*sin(2*PI*t/${Math.max(1, durationSec).toFixed(2)})':s=1.18`,
    `drawbox=x=${boxX1}:y=${bar1Y}:w=${boxW}:h=${bar1H}:color=0x${accent1}@0.65:t=fill`,
    `drawbox=x=${boxX2}:y=${bar2Y}:w=${boxW}:h=${bar2H}:color=0x${accent2}@0.55:t=fill`,
    'format=yuv420p',
  ].join(',');

  args.push('-vf', vFilter);
  if (audioPath) {
    args.push('-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '128k', '-shortest');
  } else {
    args.push('-an');
  }
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', outputPath);
  return args;
}

export interface FfmpegVideoEngineOptions {
  workRoot: string;
  searchRoots?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

export class FfmpegVideoEngine {
  constructor(private readonly options: FfmpegVideoEngineOptions) {}

  private toCommand(file: string): ResolvedCommand {
    if (/\.(c|m)?js$/i.test(file)) {
      return { file: process.execPath, prefixArgs: [file], via: 'node-shim' };
    }
    return { file, prefixArgs: [], via: 'direct' };
  }

  probe(config: VideoMediaConfig['builtin']): VideoProviderRuntimeStatus {
    const bins = resolveFfmpegBinaries(config, {
      env: this.options.env,
      searchRoots: this.options.searchRoots,
    });
    if (!bins.ffmpegPath) {
      return {
        provider: 'builtin-ffmpeg',
        ready: false,
        detail: bins.error ?? '未找到 ffmpeg 可执行文件',
      };
    }
    return {
      provider: 'builtin-ffmpeg',
      ready: true,
      binaryPath: bins.ffmpegPath,
      detail: bins.ffprobePath
        ? `已定位 FFmpeg (${bins.ffmpegPath}) 与 FFprobe`
        : `已定位 FFmpeg (${bins.ffmpegPath})`,
    };
  }

  private async probeOutputVideo(
    ffprobePath: string | undefined,
    videoPath: string,
    signal: AbortSignal,
  ): Promise<{ width?: number; height?: number; durationSec?: number }> {
    if (!ffprobePath) return {};
    try {
      const res = await runProcess(
        this.toCommand(ffprobePath),
        ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', videoPath],
        {
          cwd: path.dirname(videoPath),
          env: this.options.env ?? process.env,
          stdinText: null,
          timeoutMs: 10_000,
          signal,
          tailBytes: 64 * 1024,
        },
      );
      if (res.exitCode !== 0) return {};
      const parsed = JSON.parse(res.stdoutTail) as {
        streams?: Array<{ width?: unknown; height?: unknown }>;
        format?: { duration?: unknown };
      };
      const stream = parsed.streams?.[0];
      const width = typeof stream?.width === 'number' && stream.width > 0 ? stream.width : undefined;
      const height = typeof stream?.height === 'number' && stream.height > 0 ? stream.height : undefined;
      const durationRaw = Number(parsed.format?.duration);
      const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : undefined;
      return { width, height, durationSec };
    } catch {
      return {};
    }
  }

  async generate(
    input: VideoGenerateInput,
    videoConfig: VideoMediaConfig,
    staged: { images: StagedMediaFile[]; audio?: StagedMediaFile },
    signal: AbortSignal,
  ): Promise<VideoEngineOutput> {
    const bins = resolveFfmpegBinaries(videoConfig.builtin, {
      env: this.options.env,
      searchRoots: this.options.searchRoots,
    });
    if (!bins.ffmpegPath) {
      throw new Error(bins.error ?? '未找到本机 FFmpeg，请在设置中配置 builtin.ffmpegPath');
    }

    const aspectDims = resolveAspectDimensions(
      input.aspectRatio,
      videoConfig.builtin.defaultWidth,
      videoConfig.builtin.defaultHeight,
      'hd',
    );
    const width = snapEven(input.width ?? aspectDims.width);
    const height = snapEven(input.height ?? aspectDims.height);
    const fps = input.fps ?? videoConfig.builtin.defaultFps;
    const durationSec = input.durationSec ?? videoConfig.builtin.defaultDurationSec;
    const motion = input.motionEffect ?? videoConfig.builtin.motionEffect;

    const jobId = randomUUID();
    const jobDir = path.join(this.options.workRoot, 'video-tmp', jobId);
    mkdirSync(jobDir, { recursive: true });
    try {
      const framePaths: string[] = [];
      const inputHashes: string[] = [];
      for (let i = 0; i < staged.images.length; i++) {
        const img = staged.images[i]!;
        const ext = img.mime === 'image/png' ? 'png' : img.mime === 'image/webp' ? 'webp' : 'jpg';
        const framePath = path.join(jobDir, `frame-${String(i).padStart(3, '0')}.${ext}`);
        writeFileSync(framePath, img.bytes);
        framePaths.push(framePath);
        inputHashes.push(img.hash);
      }

      let audioPath: string | undefined;
      if (staged.audio) {
        const rawExt = path.extname(staged.audio.name).replace(/[^a-z0-9.]/gi, '') || '.mp3';
        audioPath = path.join(jobDir, `audio${rawExt}`);
        writeFileSync(audioPath, staged.audio.bytes);
        inputHashes.push(staged.audio.hash);
      }

      const outputPath = path.join(jobDir, 'output.mp4');
      const args = framePaths.length
        ? buildStoryboardArgs({ framePaths, audioPath, outputPath, width, height, fps, durationSec, motion })
        : buildProceduralCardArgs({ prompt: input.prompt, audioPath, outputPath, width, height, fps, durationSec });

      const result = await runProcess(this.toCommand(bins.ffmpegPath), args, {
        cwd: jobDir,
        env: this.options.env ?? process.env,
        stdinText: null,
        timeoutMs: videoConfig.timeoutMs,
        signal,
        tailBytes: 256 * 1024,
      });

      if (result.cancelled) throw new Error('FFmpeg 视频合成已取消');
      if (result.timedOut) throw new Error('FFmpeg 视频合成超时');
      if (result.spawnError) throw new Error(`FFmpeg 启动失败: ${result.spawnError}`);
      if (result.exitCode !== 0) {
        throw new Error(`FFmpeg 合成失败 (exit ${result.exitCode}): ${(result.stderrTail || result.stdoutTail).trim().slice(-400)}`);
      }

      const bytes = readSafeLocalFile(outputPath, videoConfig.maxOutputBytes);
      const checked = assertVideoBytes(bytes, 'output.mp4', videoConfig.maxOutputBytes);
      const probed = await this.probeOutputVideo(bins.ffprobePath, outputPath, signal);

      return {
        bytes,
        mime: checked.mime,
        extension: checked.extension,
        width: probed.width ?? width,
        height: probed.height ?? height,
        durationSec: probed.durationSec ?? durationSec,
        fps,
        inputHashes: [...new Set(inputHashes)],
        summary: framePaths.length
          ? `内置 FFmpeg 已根据 ${framePaths.length} 张分镜图合成视频 (${motion}, ${probed.width ?? width}x${probed.height ?? height})`
          : `内置 FFmpeg 已生成程序化动态视觉卡片视频 (${probed.width ?? width}x${probed.height ?? height})`,
        metadata: {
          mode: framePaths.length ? 'storyboard' : 'procedural-card',
          frameCount: framePaths.length,
          motionEffect: motion,
          hasAudio: Boolean(audioPath),
          ffmpegPath: bins.ffmpegPath,
        },
      };
    } finally {
      rmSync(jobDir, { recursive: true, force: true });
    }
  }
}
