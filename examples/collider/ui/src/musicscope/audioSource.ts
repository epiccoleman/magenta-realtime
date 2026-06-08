/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Pluggable mono-PCM frame sources.
 *
 * The whole point of this abstraction: the spectral/chord/key stack downstream
 * only ever sees `(Float32Array frame, sampleRate)`. In dev we source those from
 * the mic or a synthetic tone; in the native app (Phase 2) the same frames are
 * pushed straight from the engine's `vizRing` over the WebKit bridge via
 * `PushSource`. Nothing downstream has to change.
 */

import { midiToHz } from './pitch';

export type FrameCallback = (frame: Float32Array, sampleRate: number) => void;

export interface PcmSource {
  readonly id: string;
  readonly label: string;
  start(onFrame: FrameCallback): Promise<void>;
  stop(): void;
}

// ─── Microphone (dev) ────────────────────────────────────────────────────────

/**
 * Captures the default input device. Audio processing hints (AGC / noise
 * suppression / echo cancellation) are disabled so we analyze the raw signal —
 * point it at a guitar or speakers and it reads the real spectrum.
 */
export class MicSource implements PcmSource {
  readonly id = 'mic';
  readonly label = 'Microphone';

  private ctx?: AudioContext;
  private stream?: MediaStream;
  private processor?: ScriptProcessorNode;

  async start(onFrame: FrameCallback): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const ctx = new AudioContext();
    this.ctx = ctx;
    const src = ctx.createMediaStreamSource(this.stream);
    // ScriptProcessorNode is deprecated but needs no separate worklet module,
    // which keeps it friendly with the single-file Vite bundle. Fine for a
    // visualization tap.
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    this.processor = processor;
    processor.onaudioprocess = (e) => {
      // Copy — the event's buffer is reused after this callback returns.
      onFrame(e.inputBuffer.getChannelData(0).slice(), ctx.sampleRate);
    };
    // Route through a silent gain so the processor runs without monitoring the
    // mic back out to the speakers (which would feed back).
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(processor);
    processor.connect(mute);
    mute.connect(ctx.destination);
  }

  stop(): void {
    this.processor?.disconnect();
    this.processor && (this.processor.onaudioprocess = null);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.processor = undefined;
    this.stream = undefined;
    this.ctx = undefined;
  }
}

// ─── Synthetic test tone (dev / validation) ──────────────────────────────────

/** A short chord progression for the test tone, as MIDI note sets. */
const TEST_PROGRESSION: { name: string; midi: number[] }[] = [
  { name: 'C',   midi: [48, 52, 55, 60] },       // C major
  { name: 'Am',  midi: [45, 48, 52, 57] },       // A minor
  { name: 'F',   midi: [41, 45, 48, 53] },       // F major
  { name: 'G7',  midi: [43, 47, 50, 53, 55] },   // G dominant 7
];

const TEST_SAMPLE_RATE = 48000;
const TICK_MS = 40;
const SAMPLES_PER_TICK = (TEST_SAMPLE_RATE * TICK_MS) / 1000; // 1920
const CHORD_HOLD_MS = 2200;

/**
 * Synthesizes a looping chord progression in pure JS and feeds it to the
 * analyzer — no speaker output. Deterministic, so it's the quickest way to
 * confirm the detector says "C", "Am", "F", "G7" on cue, and it mimics the
 * real use case: a changing harmony you have to react to.
 */
export class TestToneSource implements PcmSource {
  readonly id = 'tone';
  readonly label = 'Test tone';

  private timer?: ReturnType<typeof setInterval>;
  private sampleCounter = 0;

  async start(onFrame: FrameCallback): Promise<void> {
    this.sampleCounter = 0;
    this.timer = setInterval(() => {
      const frame = new Float32Array(SAMPLES_PER_TICK);
      const sr = TEST_SAMPLE_RATE;
      for (let i = 0; i < SAMPLES_PER_TICK; i++) {
        const t = this.sampleCounter + i;
        const seconds = t / sr;
        const chordIdx =
          Math.floor((seconds * 1000) / CHORD_HOLD_MS) % TEST_PROGRESSION.length;
        const chord = TEST_PROGRESSION[chordIdx];
        let s = 0;
        for (const m of chord.midi) {
          const f = midiToHz(m);
          // Fundamental + a quiet 2nd harmonic for a slightly richer spectrum.
          s += Math.sin(2 * Math.PI * f * seconds);
          s += 0.25 * Math.sin(2 * Math.PI * 2 * f * seconds);
        }
        frame[i] = (s / (chord.midi.length * 1.25)) * 0.5;
      }
      this.sampleCounter += SAMPLES_PER_TICK;
      onFrame(frame, sr);
    }, TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

// ─── Bridge push source (Phase 2) ────────────────────────────────────────────

/**
 * Frames arrive via `push()` from outside (the native bridge). `start()` just
 * registers the callback; there is no device to open. This is the Phase 2 seam:
 * wire `updateState({ audioSamples, sampleRate })` to call `push()`.
 */
export class PushSource implements PcmSource {
  readonly id = 'bridge';
  readonly label = 'Model output';

  private onFrame?: FrameCallback;
  private sampleRate: number;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
  }

  async start(onFrame: FrameCallback): Promise<void> {
    this.onFrame = onFrame;
  }

  stop(): void {
    this.onFrame = undefined;
  }

  /** Feed externally-sourced PCM (e.g. from the native engine). */
  push(frame: Float32Array, sampleRate = this.sampleRate): void {
    this.onFrame?.(frame, sampleRate);
  }
}
