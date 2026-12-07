import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CaptureError, captureLimits, type CaptureFormat, type FrameEntry, type OutputArtifact } from './types.js';

export interface MediaToolStatus {
  ffmpeg: boolean;
  ffprobe: boolean;
  magick: boolean;
  ffmpegVersion?: string;
}

export interface OutputTarget {
  path: string;
  format: CaptureFormat;
}

export interface EncodeOptions {
  width?: number;
  fps?: number;
  optimizeGif?: boolean;
  maxOutputBytes?: number;
}

function runProcess(command: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', error => reject(error));
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function runChecked(command: string, args: string[]): Promise<string> {
  let result: { code: number; stdout: string; stderr: string };
  try {
    result = await runProcess(command, args);
  } catch (error) {
    throw new CaptureError('failed', `${command} could not start: ${(error as Error).message}`, `Verify that ${command} is installed and executable on PATH.`);
  }
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-4).join(' | ');
    throw new CaptureError('failed', `${command} exited with code ${result.code}${detail ? `: ${detail}` : ''}`, 'Inspect the capture options and source frames, then run again.');
  }
  return result.stdout;
}

export async function probeMediaTools(): Promise<MediaToolStatus> {
  const probe = async (command: string): Promise<{ ok: boolean; firstLine?: string }> => {
    try {
      const result = await runProcess(command, ['-version']);
      return { ok: result.code === 0, firstLine: result.stdout.split('\n')[0]?.trim() };
    } catch {
      return { ok: false };
    }
  };
  const [ffmpeg, ffprobe, magick] = await Promise.all([probe('ffmpeg'), probe('ffprobe'), probe('magick')]);
  return {
    ffmpeg: ffmpeg.ok,
    ffprobe: ffprobe.ok,
    magick: magick.ok,
    ...(ffmpeg.ok && ffmpeg.firstLine ? { ffmpegVersion: ffmpeg.firstLine } : {}),
  };
}

export function inferFormat(filePath: string): CaptureFormat {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'png';
  if (ext === '.gif') return 'gif';
  if (ext === '.mp4') return 'mp4';
  if (ext === '.webm') return 'webm';
  throw new CaptureError(
    'usage',
    `Unsupported output extension "${ext || '(none)'}" for ${filePath}.`,
    'Use an output path ending in .png, .gif, .mp4 or .webm.',
  );
}

async function sha256File(filePath: string): Promise<{ bytes: number; sha256: string }> {
  const bytes = await fs.readFile(filePath);
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// Reads width and height directly from a PNG IHDR chunk without spawning external tools.
async function pngDimensions(filePath: string): Promise<{ width: number; height: number } | null> {
  const handle = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, 24, 0);
    if (bytesRead < 24 || header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
  } finally {
    await handle.close();
  }
}

async function probeVideo(filePath: string): Promise<{ width?: number; height?: number; frames?: number; durationSeconds?: number }> {
  try {
    const out = await runChecked('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-count_frames',
      '-show_entries', 'stream=width,height,nb_read_frames',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1',
      filePath,
    ]);
    const map = Object.fromEntries(out.trim().split('\n').filter(Boolean).map(line => {
      const idx = line.indexOf('=');
      return [line.slice(0, idx), line.slice(idx + 1)];
    }));
    const width = Number(map.width);
    const height = Number(map.height);
    const frames = Number(map.nb_read_frames);
    const durationSeconds = Number(map.duration);
    return {
      ...(Number.isFinite(width) && width > 0 ? { width } : {}),
      ...(Number.isFinite(height) && height > 0 ? { height } : {}),
      ...(Number.isFinite(frames) && frames > 0 ? { frames } : {}),
      ...(Number.isFinite(durationSeconds) && durationSeconds > 0 ? { durationSeconds: Number(durationSeconds.toFixed(3)) } : {}),
    };
  } catch {
    return {};
  }
}

// Escapes single quotes inside ffmpeg concat demuxer filenames.
function concatPath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

// Builds a standard ffconcat v1.0 timeline. Repeating the final file entry without a duration is
// required by ffmpeg's concat demuxer so the last frame's hold duration is honored rather than clipped.
export function buildConcatManifest(frames: Array<{ file: string; holdMs: number }>): string {
  const lines = ['ffconcat version 1.0'];
  for (const frame of frames) {
    const seconds = Math.max(0.04, frame.holdMs / 1000);
    lines.push(`file '${concatPath(frame.file)}'`);
    lines.push(`duration ${seconds.toFixed(4)}`);
  }
  const last = frames.at(-1);
  if (last) lines.push(`file '${concatPath(last.file)}'`);
  return lines.join('\n') + '\n';
}

// Always yields even dimensions (libx264 requires width and height divisible by 2).
export function scaleFilter(width?: number): string {
  if (width && Number.isInteger(width) && width > 0) {
    const evenWidth = width % 2 === 0 ? width : width - 1;
    return `scale=${Math.max(2, evenWidth)}:-2:flags=lanczos`;
  }
  return 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
}

export async function encodeMedia(
  frames: FrameEntry[],
  targets: OutputTarget[],
  options: EncodeOptions = {},
): Promise<OutputArtifact[]> {
  if (!frames.length) {
    throw new CaptureError('failed', 'No frames were captured to encode.', 'Ensure at least one step has capture enabled.');
  }
  const fps = options.fps ?? captureLimits.defaultFps;
  if (!Number.isFinite(fps) || fps < 1 || fps > captureLimits.maxFps) {
    throw new CaptureError('usage', `FPS "${fps}" must be between 1 and ${captureLimits.maxFps}.`, 'Pass --fps 10 or --fps 12.');
  }
  if (options.width !== undefined && (!Number.isInteger(options.width) || options.width < captureLimits.minWidth || options.width > captureLimits.maxWidth)) {
    throw new CaptureError('usage', `Output width "${options.width}" must be an integer between ${captureLimits.minWidth} and ${captureLimits.maxWidth}.`, 'Pass a width such as --width 1000.');
  }

  const maxOutputBytes = options.maxOutputBytes ?? captureLimits.maxOutputBytes;
  const needsFfmpeg = targets.some(t => t.format !== 'png');
  let tools: MediaToolStatus = { ffmpeg: false, ffprobe: false, magick: false };
  if (needsFfmpeg) {
    tools = await probeMediaTools();
    if (!tools.ffmpeg || !tools.ffprobe) {
      throw new CaptureError(
        'encoder_missing',
        'ffmpeg and ffprobe are required to export GIF, MP4 or WebM media.',
        'Install ffmpeg (for example: brew install ffmpeg) or export PNG screenshots instead.',
      );
    }
  }

  const workDir = needsFfmpeg ? await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-encode-')) : null;
  const artifacts: OutputArtifact[] = [];
  try {
    let concatFile = '';
    const vf = scaleFilter(options.width);
    const totalSeconds = frames.reduce((sum, frame) => sum + Math.max(0.04, frame.holdMs / 1000), 0);
    const exactDuration = totalSeconds.toFixed(4);
    if (workDir) {
      concatFile = path.join(workDir, 'frames.ffconcat');
      await fs.writeFile(concatFile, buildConcatManifest(frames), 'utf8');
    }

    for (const target of targets) {
      const outputPath = path.resolve(target.path);
      await fs.mkdir(path.dirname(outputPath), { recursive: true });

      if (target.format === 'png') {
        const source = frames.at(-1)!.file;
        await fs.copyFile(source, outputPath);
        const { bytes, sha256 } = await sha256File(outputPath);
        if (bytes > maxOutputBytes) {
          await fs.rm(outputPath, { force: true });
          throw new CaptureError('limit', `PNG output exceeded maxOutputBytes (${maxOutputBytes}).`, 'Reduce --viewport or --dpr and run again.');
        }
        const dims = await pngDimensions(outputPath);
        artifacts.push({
          path: outputPath,
          format: 'png',
          bytes,
          sha256,
          ...(dims ? { width: dims.width, height: dims.height } : {}),
          frames: 1,
        });
        continue;
      }

      if (target.format === 'mp4') {
        await runChecked('ffmpeg', [
          '-v', 'error', '-y',
          '-f', 'concat', '-safe', '0', '-i', concatFile,
          '-vf', `${vf},fps=${fps}`,
          '-t', exactDuration,
          '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-crf', '18',
          '-movflags', '+faststart',
          outputPath,
        ]);
      } else if (target.format === 'webm') {
        await runChecked('ffmpeg', [
          '-v', 'error', '-y',
          '-f', 'concat', '-safe', '0', '-i', concatFile,
          '-vf', `${vf},fps=${fps}`,
          '-t', exactDuration,
          '-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0',
          outputPath,
        ]);
      } else if (target.format === 'gif') {
        const palette = path.join(workDir!, 'palette.png');
        const rawGif = tools.magick && options.optimizeGif !== false ? path.join(workDir!, 'raw.gif') : outputPath;
        await runChecked('ffmpeg', [
          '-v', 'error', '-y',
          '-f', 'concat', '-safe', '0', '-i', concatFile,
          '-vf', `${vf},fps=${fps},palettegen=stats_mode=diff:max_colors=256`,
          '-t', exactDuration,
          '-frames:v', '1',
          palette,
        ]);
        await runChecked('ffmpeg', [
          '-v', 'error', '-y',
          '-f', 'concat', '-safe', '0', '-i', concatFile,
          '-i', palette,
          '-lavfi', `${vf},fps=${fps}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
          '-t', exactDuration,
          '-loop', '0',
          rawGif,
        ]);
        if (rawGif !== outputPath) {
          await runChecked('magick', [rawGif, '-layers', 'Optimize', outputPath]);
        }
      }

      const { bytes, sha256 } = await sha256File(outputPath);
      if (bytes > maxOutputBytes) {
        await fs.rm(outputPath, { force: true });
        throw new CaptureError(
          'limit',
          `${target.format.toUpperCase()} output (${bytes} bytes) exceeded maxOutputBytes (${maxOutputBytes} bytes).`,
          'Lower --width or --fps, shorten hold durations, or export mp4 instead of gif.',
        );
      }
      const meta = await probeVideo(outputPath);
      const warning = target.format === 'gif' && bytes > captureLimits.gifWarnBytes
        ? `GIF size is ${(bytes / (1024 * 1024)).toFixed(1)} MiB (above ${(captureLimits.gifWarnBytes / (1024 * 1024)).toFixed(0)} MiB advisory threshold); consider lowering --width/--fps or exporting MP4.`
        : undefined;
      artifacts.push({
        path: outputPath,
        format: target.format,
        bytes,
        sha256,
        ...meta,
        ...(warning ? { warning } : {}),
      });
    }
    return artifacts;
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true });
  }
}
