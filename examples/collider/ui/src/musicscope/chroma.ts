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

import { FFT, hannWindow } from './fft';
import { MIN_MIDI, MAX_MIDI, midiToHz, hzToMidi, midiToPitchClass } from './pitch';

/** One analysis result: everything the UI needs for a single frame. */
export interface SpectralFrame {
  /** Per-semitone energy, MIN_MIDI..MAX_MIDI inclusive (fast-smoothed, 0..1). */
  noteEnergy: Float32Array;
  /** 12-bin pitch-class profile, fast-smoothed and peak-normalized (0..1). */
  chroma: Float32Array;
  /** 12-bin profile, slow-smoothed — the stable input to key estimation. */
  chromaSlow: Float32Array;
  /** Broadband loudness proxy (RMS of the analysis window). Gates silence. */
  rms: number;
}

const NOTE_COUNT = MAX_MIDI - MIN_MIDI + 1;

/**
 * Streaming spectral analyzer. Callers push mono PCM frames of any length; the
 * analyzer keeps a sliding window of the most recent `fftSize` samples and, on
 * each `analyze()`, produces a note-bucketed spectrum + chroma.
 *
 * The smoothing constants are tuned for ~30-60 Hz `analyze()` cadence:
 *   - fast EMA → responsive display + chord chroma
 *   - slow EMA → multi-second average that stabilizes the key estimate
 */
export class SpectralAnalyzer {
  readonly fftSize: number;
  readonly sampleRate: number;

  private readonly fft: FFT;
  private readonly window: Float32Array;
  private readonly ring: Float32Array; // circular buffer of recent samples
  private writePos = 0;
  private filled = 0;

  private readonly frameBuf: Float32Array; // windowed copy fed to the FFT
  private readonly spectrum: Float32Array; // magnitude bins

  // Precomputed FFT-bin → note-bucket assignment (or -1 to ignore).
  private readonly binToNote: Int16Array;
  private readonly startBin: number;
  private readonly endBin: number;

  // Smoothed state.
  private readonly noteSmooth = new Float32Array(NOTE_COUNT);
  private readonly chromaFast = new Float32Array(12);
  private readonly chromaSlowState = new Float32Array(12);

  // Reused outputs.
  private readonly outNote = new Float32Array(NOTE_COUNT);
  private readonly outChroma = new Float32Array(12);
  private readonly outChromaSlow = new Float32Array(12);

  constructor(sampleRate: number, fftSize = 8192) {
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    this.fft = new FFT(fftSize);
    this.window = hannWindow(fftSize);
    this.ring = new Float32Array(fftSize);
    this.frameBuf = new Float32Array(fftSize);
    this.spectrum = new Float32Array(fftSize >> 1);

    // Map each FFT bin to the nearest semitone bucket within our range.
    const binHz = sampleRate / fftSize;
    this.binToNote = new Int16Array(fftSize >> 1).fill(-1);
    // Clamp the bins we bother touching to the displayed note range (±½ semitone).
    this.startBin = Math.max(1, Math.floor(midiToHz(MIN_MIDI - 0.5) / binHz));
    this.endBin = Math.min(
      (fftSize >> 1) - 1,
      Math.ceil(midiToHz(MAX_MIDI + 0.5) / binHz),
    );
    for (let i = this.startBin; i <= this.endBin; i++) {
      const hz = i * binHz;
      const midi = Math.round(hzToMidi(hz));
      if (midi >= MIN_MIDI && midi <= MAX_MIDI) {
        this.binToNote[i] = midi - MIN_MIDI;
      }
    }
  }

  /** Append mono PCM samples to the sliding analysis window. */
  pushSamples(frame: Float32Array): void {
    const ring = this.ring;
    const n = this.fftSize;
    for (let i = 0; i < frame.length; i++) {
      ring[this.writePos] = frame[i];
      this.writePos = (this.writePos + 1) % n;
    }
    this.filled = Math.min(this.filled + frame.length, n);
  }

  /** True once enough samples have arrived to fill one FFT window. */
  get ready(): boolean {
    return this.filled >= this.fftSize;
  }

  /**
   * Run one analysis over the current window. Returns null until the window is
   * full. The returned arrays are reused across calls — copy if you need to
   * retain them.
   */
  analyze(): SpectralFrame | null {
    if (!this.ready) return null;
    const n = this.fftSize;

    // Copy the ring (oldest → newest) into the frame buffer, applying the
    // Hann window and accumulating RMS as we go.
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const s = this.ring[(this.writePos + i) % n];
      sumSq += s * s;
      this.frameBuf[i] = s * this.window[i];
    }
    const rms = Math.sqrt(sumSq / n);

    this.fft.magnitude(this.frameBuf, this.spectrum);

    // Bin magnitudes → note buckets (nearest-semitone accumulation).
    const note = this.outNote;
    note.fill(0);
    for (let i = this.startBin; i <= this.endBin; i++) {
      const bucket = this.binToNote[i];
      if (bucket >= 0) note[bucket] += this.spectrum[i];
    }

    // Normalize the raw note spectrum to its own peak for display stability.
    let noteMax = 0;
    for (let i = 0; i < NOTE_COUNT; i++) if (note[i] > noteMax) noteMax = note[i];
    if (noteMax > 0) for (let i = 0; i < NOTE_COUNT; i++) note[i] /= noteMax;

    // Fast EMA for the displayed spectrum.
    const NOTE_ALPHA = 0.45;
    for (let i = 0; i < NOTE_COUNT; i++) {
      this.noteSmooth[i] += (note[i] - this.noteSmooth[i]) * NOTE_ALPHA;
      this.outNote[i] = this.noteSmooth[i];
    }

    // Fold note buckets into a 12-bin chroma.
    const rawChroma = this.outChroma;
    rawChroma.fill(0);
    for (let b = 0; b < NOTE_COUNT; b++) {
      const pc = midiToPitchClass(MIN_MIDI + b);
      rawChroma[pc] += note[b];
    }
    let chromaMax = 0;
    for (let i = 0; i < 12; i++) if (rawChroma[i] > chromaMax) chromaMax = rawChroma[i];
    if (chromaMax > 0) for (let i = 0; i < 12; i++) rawChroma[i] /= chromaMax;

    // Two EMAs: fast for chord display, slow for the key estimate.
    const CHROMA_FAST_ALPHA = 0.35;
    const CHROMA_SLOW_ALPHA = 0.03;
    const gated = rms > 1e-4; // don't let silence wash out the slow average
    for (let i = 0; i < 12; i++) {
      this.chromaFast[i] += (rawChroma[i] - this.chromaFast[i]) * CHROMA_FAST_ALPHA;
      this.outChroma[i] = this.chromaFast[i];
      if (gated) {
        this.chromaSlowState[i] +=
          (rawChroma[i] - this.chromaSlowState[i]) * CHROMA_SLOW_ALPHA;
      }
      this.outChromaSlow[i] = this.chromaSlowState[i];
    }

    return {
      noteEnergy: this.outNote,
      chroma: this.outChroma,
      chromaSlow: this.outChromaSlow,
      rms,
    };
  }
}
