import type { ChatAttachment, ChatRecord } from '../types.js';

export const VIDEO_PROVIDER_IDS = ['builtin-ffmpeg', 'minimax', 'seedance', 'flow'] as const;
export type VideoProviderId = (typeof VIDEO_PROVIDER_IDS)[number];

export const GPT_IMAGE_MODEL_PRESETS = ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] as const;
export type GptImageMode = 'local-http' | 'local-cli' | 'openai-api';
export type GptImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type GptImageComplexity = 'auto' | 'low' | 'medium' | 'high';
export type GptImageOutputFormat = 'png' | 'jpeg' | 'webp';

export type VideoMotionEffect = 'ken-burns' | 'zoom-in' | 'pan-left' | 'static';
export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4';

export interface ImageInspectFile {
  name: string;
  mime: string;
  bytes: Buffer;
}

export interface ImageInspectResult {
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  bytes: number;
}

export type ImageInspector = (file: ImageInspectFile, signal: AbortSignal) => Promise<ImageInspectResult>;

export type MediaReadFile = (chat: ChatRecord, fileId: string) => { metadata: ChatAttachment; bytes: Buffer };

export interface VideoProviderRuntimeStatus {
  provider: VideoProviderId;
  ready: boolean;
  running?: boolean;
  managedByWorkbench?: boolean;
  pid?: number;
  endpoint?: string;
  binaryPath?: string;
  installDirExists?: boolean;
  queueRunning?: number;
  queuePending?: number;
  detail: string;
}

export interface VideoMediaStatusResponse {
  enabled: boolean;
  activeProvider: VideoProviderId;
  providers: Record<VideoProviderId, VideoProviderRuntimeStatus>;
}

export interface StagedMediaFile {
  fileId: string;
  name: string;
  mime: string;
  hash: string;
  bytes: Buffer;
}

export interface VideoGenerateInput {
  prompt: string;
  provider?: VideoProviderId;
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: number;
  aspectRatio?: VideoAspectRatio;
  imageFileIds?: string[];
  firstFrameFileId?: string;
  lastFrameFileId?: string;
  audioFileId?: string;
  motionEffect?: VideoMotionEffect;
  seed?: number;
  enableAudio?: boolean;
  steps?: number;
}

export interface VideoEngineOutput {
  bytes: Buffer;
  mime: 'video/mp4' | 'video/webm' | 'video/quicktime';
  extension: 'mp4' | 'webm' | 'mov';
  width?: number;
  height?: number;
  durationSec?: number;
  fps?: number;
  inputHashes: string[];
  summary: string;
  metadata?: Record<string, unknown>;
}
