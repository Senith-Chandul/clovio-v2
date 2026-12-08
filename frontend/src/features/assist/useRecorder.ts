import { useEffect, useRef, useState } from 'react';

const MAX_SECONDS = 60;
const CALIBRATE_MS = 250; // the room's own noise, measured before listening for speech
const SPEECH_MS = 180; // this much sound above the room counts as someone talking (not a cough or a click)
const SILENCE_MS = 1200; // once they've spoken, this much quiet means they've finished
const NO_SPEECH_MS = 7000; // nothing said at all: stop without sending anything

export type Ending = 'done' | 'silent' | 'stopped';

/** Whether this browser can record at all (it also needs HTTPS or localhost to be allowed to). */
export const micSupported = () => typeof window !== 'undefined' && 'MediaRecorder' in window && !!navigator.mediaDevices?.getUserMedia;

/**
 * Records from the microphone and hears when you've finished: after you've spoken, a short silence stops it and
 * hands over the audio. If you say nothing it gives up (`onEnd('silent')`) without sending anything. `onLevel` gets
 * the loudness (0 to 1) every frame, for a meter that moves with your voice. Needs HTTPS or localhost.
 */
export function useRecorder(onAudio: (audio: Blob, filename: string) => void, onEnd?: (ending: Ending) => void) {
  const [recording, setRecording] = useState(false);
  const [heard, setHeard] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const cleanup = useRef<() => void>(() => {});
  const ending = useRef<Ending>('done');
  const levelListener = useRef<((level: number) => void) | null>(null);
  const latest = useRef({ onAudio, onEnd });
  useEffect(() => {
    latest.current = { onAudio, onEnd };
  }, [onAudio, onEnd]);

  const supported = micSupported();
  // Each request for the mic gets a number; stopping, closing or a newer request moves it on. A mic that opens
  // for an older number is shut at once. (A plain "wanted" flag let two overlapping opens both through: the first
  // stream was dropped without being stopped, and the browser kept the mic after voice mode closed.)
  const attempt = useRef(0);

  const finish = (why: Ending) => {
    ending.current = why;
    attempt.current++;
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  const start = async () => {
    if (recorder.current?.state === 'recording') return;
    const mine = ++attempt.current;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (mine !== attempt.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    ending.current = 'done';

    // Listen to the loudness as well as recording it.
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const context = new AudioCtx();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const began = performance.now();
    let floor = 0;
    let floorFrames = 0;
    let voiced = 0; // ms of sound above the room
    let spoke = false;
    let quietSince = 0;
    let last = began;
    let frame = 0;

    const tick = (now: number) => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      const rms = Math.sqrt(sum / samples.length);
      const dt = now - last;
      last = now;
      if (now - began < CALIBRATE_MS) {
        floor = (floor * floorFrames + rms) / ++floorFrames;
      } else {
        const threshold = Math.max(0.012, floor * 2.8);
        if (rms > threshold) {
          voiced += dt;
          quietSince = 0;
          if (!spoke && voiced >= SPEECH_MS) {
            spoke = true;
            setHeard(true);
          }
        } else {
          voiced = Math.max(0, voiced - dt / 2);
          if (!quietSince) quietSince = now;
          if (spoke && now - quietSince >= SILENCE_MS) return finish('done');
        }
        if (!spoke && now - began >= NO_SPEECH_MS) return finish('silent');
      }
      levelListener.current?.(Math.min(1, rms * 9));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const limit = window.setTimeout(() => finish('done'), MAX_SECONDS * 1000);

    cleanup.current = () => {
      cleanup.current = () => {};
      cancelAnimationFrame(frame);
      window.clearTimeout(limit);
      stream.getTracks().forEach((track) => track.stop()); // turns the browser's mic indicator off
      void context.close().catch(() => {});
      levelListener.current?.(0);
    };
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = () => {
      cleanup.current();
      setRecording(false);
      setHeard(false);
      const why = ending.current;
      latest.current.onEnd?.(why);
      if (why !== 'done' || !chunks.length) return;
      const type = rec.mimeType || 'audio/webm';
      const extension = type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : 'webm';
      latest.current.onAudio(new Blob(chunks, { type }), `voice.${extension}`);
    };
    rec.start();
    recorder.current = rec;
    setRecording(true);
  };

  useEffect(() => {
    // Leaving the page mid-recording releases the mic and sends nothing.
    const [current, attempts, release] = [recorder, attempt, cleanup];
    return () => {
      ending.current = 'stopped';
      attempts.current++;
      if (current.current?.state === 'recording') current.current.stop();
      release.current(); // release the mic now, not when the recorder gets round to "stop"
    };
  }, []);

  return {
    supported,
    recording,
    /** They've started talking (so a silence now ends it). */
    heard,
    start,
    /** Finish now and send what was said. */
    stop: () => finish('done'),
    /** Stop and throw the recording away. */
    cancel: () => finish('stopped'),
    /** Called every frame with the loudness, 0 to 1. */
    onLevel: (listener: ((level: number) => void) | null) => {
      levelListener.current = listener;
    },
  };
}
