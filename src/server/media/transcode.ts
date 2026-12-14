/**
 * The only place the server shells out to `ffprobe`/`ffmpeg`
 * (`docs/02-architecture.md` §6, `D-24`).
 *
 * Three rules, because the input is whatever a client uploaded:
 * - arguments are an array, never a shell string;
 * - every run is killed at 60 s and its exit code checked;
 * - at most two runs at a time, so a burst of uploads cannot starve the box.
 *
 * Failures are a typed `TranscodeError`, never a bare stderr string: the
 * upload route maps the kind onto an HTTP status and the temp files are gone by
 * the time it sees the error.
 */
import { spawn, type ChildProcess } from "node:child_process";

/** Seconds any single ffprobe/ffmpeg run may take. */
const TRANSCODE_TIMEOUT_MS = 60_000;
/** Concurrent ffmpeg/ffprobe runs across the whole process. */
const TRANSCODE_CONCURRENCY = 2;
/** Enough stderr for the cause, small enough to log. */
const STDERR_LIMIT = 8_192;
const STDOUT_LIMIT = 256 * 1_024;
/** `packet=` lines for a 25 MB upload; a partial read would be a wrong duration. */
const PACKET_STDOUT_LIMIT = 16 * 1_024 * 1_024;

export type TranscodeErrorKind = "unavailable" | "timeout" | "failed";

/** A failed probe or transcode; `kind` decides how the route answers. */
export class TranscodeError extends Error {
  readonly kind: TranscodeErrorKind;

  constructor(kind: TranscodeErrorKind, message: string) {
    super(message);
    this.name = "TranscodeError";
    this.kind = kind;
  }
}

/** What the probe found in an uploaded audio file. */
export interface AudioFacts {
  /**
   * Whole milliseconds. The container's duration when it has one, else the
   * stream's, else the end of the last packet (a MediaRecorder WebM has
   * neither). 0 only when there is no audio stream at all.
   */
  durationMs: number;
  codecs: string[];
  hasAudio: boolean;
}

export interface Transcoder {
  /** Reads the stream layout and duration; throws `TranscodeError`. */
  probe(inputPath: string): Promise<AudioFacts>;
  /** Rewrites `inputPath` as mono 32 kbit/s Opus in Ogg at `outputPath`. */
  toOpusVoice(inputPath: string, outputPath: string): Promise<void>;
}

export interface TranscoderOptions {
  concurrency?: number;
  timeoutMs?: number;
  ffprobePath?: string;
  ffmpegPath?: string;
}

/** Runs `task` immediately, or as soon as one of `limit` slots frees up. */
function createLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = (): void => {
    active -= 1;
    const next = waiting.shift();
    if (next !== undefined) next();
  };
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      release();
    }
  };
}

interface ToolResult {
  stdout: string;
}

/** One supervised child process: collected output, hard timeout, typed errors. */
function runTool(
  command: string,
  args: string[],
  timeoutMs: number,
  maxStdout: number = STDOUT_LIMIT,
): Promise<ToolResult> {
  return new Promise<ToolResult>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      reject(new TranscodeError("unavailable", `${command} could not start: ${String(error)}`));
      return;
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflow = false;
    let settled = false;

    const finish = (error: TranscodeError | null, result?: ToolResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== null) reject(error);
      else resolve(result ?? { stdout: "" });
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        new TranscodeError(
          "timeout",
          `${command} did not finish within ${Math.round(timeoutMs / 1000)} s`,
        ),
      );
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdout) {
        // A partial answer here would be a wrong duration, so it is an error.
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= STDERR_LIMIT) stderr.push(chunk);
    });

    child.on("error", (error: Error) => {
      finish(new TranscodeError("unavailable", `${command} is not usable: ${error.message}`));
    });

    child.on("close", (code, signal) => {
      if (overflow) {
        finish(
          new TranscodeError("failed", `${command} produced more output than the limit allows`),
        );
        return;
      }
      if (code === 0) {
        finish(null, { stdout: Buffer.concat(stdout).toString("utf8") });
        return;
      }
      const detail = Buffer.concat(stderr).toString("utf8").trim().split("\n").at(-1) ?? "";
      finish(
        new TranscodeError(
          "failed",
          `${command} exited ${signal ?? code ?? "unknown"}${detail === "" ? "" : `: ${detail}`}`,
        ),
      );
    });
  });
}

interface FfprobeOutput {
  streams?: Array<{ codec_name?: unknown; codec_type?: unknown; duration?: unknown }>;
  format?: { duration?: unknown };
}

/** ffprobe writes `"N/A"` for "no duration", which is not a number. */
function seconds(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function createTranscoder(options: TranscoderOptions = {}): Transcoder {
  const timeoutMs = options.timeoutMs ?? TRANSCODE_TIMEOUT_MS;
  const ffprobePath = options.ffprobePath ?? "ffprobe";
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const limit = createLimiter(options.concurrency ?? TRANSCODE_CONCURRENCY);

  /**
   * A MediaRecorder WebM is streamed (`-live 1`): neither the container nor the
   * stream carries a duration. The audio timeline is then the end of the last
   * packet, read from `pts_time` + `duration_time` for `a:0`.
   */
  const measurePackets = async (inputPath: string): Promise<number> => {
    const result = await runTool(
      ffprobePath,
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "packet=pts_time,duration_time",
        "-of",
        "csv=p=0",
        inputPath,
      ],
      timeoutMs,
      PACKET_STDOUT_LIMIT,
    );
    let end = 0;
    for (const line of result.stdout.split("\n")) {
      if (line.length === 0) continue;
      const [ptsRaw = "", durationRaw = ""] = line.split(",");
      const pts = Number.parseFloat(ptsRaw);
      if (!Number.isFinite(pts)) continue;
      const duration = Number.parseFloat(durationRaw);
      const packetEnd = pts + (Number.isFinite(duration) ? duration : 0);
      if (packetEnd > end) end = packetEnd;
    }
    if (end <= 0) {
      throw new TranscodeError("failed", "The audio stream has no measurable duration");
    }
    return Math.round(end * 1000);
  };

  return {
    probe(inputPath: string): Promise<AudioFacts> {
      return limit(async () => {
        const result = await runTool(
          ffprobePath,
          [
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name,codec_type,duration",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            inputPath,
          ],
          timeoutMs,
        );
        let parsed: FfprobeOutput;
        try {
          parsed = JSON.parse(result.stdout) as FfprobeOutput;
        } catch {
          throw new TranscodeError("failed", "ffprobe returned output that is not JSON");
        }
        const audio = (parsed.streams ?? []).filter((stream) => stream.codec_type === "audio");
        const codecs = audio.map((stream) =>
          typeof stream.codec_name === "string" ? stream.codec_name : "unknown",
        );
        if (codecs.length === 0) return { durationMs: 0, codecs, hasAudio: false };

        // The container is authoritative when it knows; otherwise the stream.
        const containerSeconds = seconds(parsed.format?.duration);
        const streamSeconds = seconds(audio[0]?.duration);
        const declared = containerSeconds > 0 ? containerSeconds : streamSeconds;
        if (declared > 0) {
          return { durationMs: Math.round(declared * 1000), codecs, hasAudio: true };
        }

        const durationMs = await measurePackets(inputPath);
        return { durationMs, codecs, hasAudio: true };
      });
    },

    toOpusVoice(inputPath: string, outputPath: string): Promise<void> {
      return limit(async () => {
        // `-vn` drops any video stream, `-map_metadata -1` drops tags, and the
        // `.ogg` extension selects the Ogg muxer.
        await runTool(
          ffmpegPath,
          [
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-i",
            inputPath,
            "-vn",
            "-map_metadata",
            "-1",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-c:a",
            "libopus",
            "-b:a",
            "32k",
            outputPath,
          ],
          timeoutMs,
        );
      });
    },
  };
}
