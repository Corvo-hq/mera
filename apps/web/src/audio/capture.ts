// Audio capture: tab audio (getDisplayMedia) and/or microphone, mixed into one mono
// stream, resampled to 16 kHz PCM16 by an AudioWorklet, delivered as ~100 ms frames.
import { AUDIO_SAMPLE_RATE } from "@mera/shared";

export type CaptureMode = "mic" | "tab" | "tab+mic";

export interface CaptureHandle {
  stop: () => void;
  /** true when tab audio was actually obtained */
  hasTab: boolean;
  hasMic: boolean;
  setPaused: (paused: boolean) => void;
}

export interface CaptureOptions {
  mode: CaptureMode;
  onFrame: (pcm: ArrayBuffer) => void;
  onLevel?: (rms: number) => void;
  /** called if the user stops sharing the tab from the browser UI */
  onTabEnded?: () => void;
}

export async function startCapture(opts: CaptureOptions): Promise<CaptureHandle> {
  const streams: MediaStream[] = [];
  let hasTab = false;
  let hasMic = false;

  if (opts.mode === "tab" || opts.mode === "tab+mic") {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("TAB_UNSUPPORTED");
    const display = await navigator.mediaDevices
      .getDisplayMedia({
      video: true, // Chrome requires video to offer tab audio; we drop the video track right away
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } as MediaTrackConstraints,
      // @ts-expect-error Chrome-specific hints
      preferCurrentTab: false,
      selfBrowserSurface: "exclude",
      systemAudio: "include",
      suppressLocalAudioPlayback: false,
    })
      .catch((e: unknown) => {
        // The user closed the picker (or the browser policy blocked it).
        if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError")) throw new Error("TAB_CANCELLED");
        throw e;
      });
    display.getVideoTracks().forEach((t) => t.stop());
    if (display.getAudioTracks().length === 0) {
      display.getTracks().forEach((t) => t.stop());
      throw new Error("NO_TAB_AUDIO");
    }
    display.getAudioTracks()[0].addEventListener("ended", () => opts.onTabEnded?.());
    streams.push(new MediaStream(display.getAudioTracks()));
    hasTab = true;
  }
  if (opts.mode === "mic" || opts.mode === "tab+mic") {
    const mic = await navigator.mediaDevices
      .getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      })
      .catch((e: unknown) => {
        streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
        if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError")) throw new Error("MIC_BLOCKED");
        if (e instanceof DOMException && e.name === "NotFoundError") throw new Error("MIC_MISSING");
        throw e;
      });
    streams.push(mic);
    hasMic = true;
  }

  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule("/pcm-worklet.js");
  const node = new AudioWorkletNode(ctx, "mera-pcm", {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 1,
    channelCountMode: "explicit",
    processorOptions: { targetRate: AUDIO_SAMPLE_RATE },
  });
  // all sources are summed into the worklet's single mono input
  const sources = streams.map((s) => ctx.createMediaStreamSource(s));
  sources.forEach((src) => src.connect(node));

  let paused = false;
  node.port.onmessage = (ev: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
    opts.onLevel?.(ev.data.level);
    if (!paused) opts.onFrame(ev.data.pcm);
  };
  if (ctx.state === "suspended") await ctx.resume();

  return {
    hasTab,
    hasMic,
    setPaused: (p) => {
      paused = p;
    },
    stop: () => {
      node.port.onmessage = null;
      sources.forEach((s) => s.disconnect());
      node.disconnect();
      streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      void ctx.close();
    },
  };
}

/** Minimal Web Speech API typing (Chrome: webkitSpeechRecognition). */
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export function getSpeechRecognition(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
