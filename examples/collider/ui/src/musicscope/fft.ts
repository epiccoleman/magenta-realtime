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
 * Minimal, dependency-free real-input FFT.
 *
 * We roll our own (rather than lean on a WebAudio `AnalyserNode`) so the exact
 * same magnitude-spectrum math runs in two places:
 *   - dev: PCM frames pulled from the mic / a synthetic test tone, and
 *   - native: PCM frames streamed from the engine's `vizRing` over the bridge.
 *
 * The analysis stage downstream only ever sees a magnitude spectrum, so the
 * frame source is the only thing that changes between those two worlds.
 *
 * Implementation: in-place iterative Cooley-Tukey (radix-2 DIT) with a
 * precomputed bit-reversal permutation and twiddle tables. `size` must be a
 * power of two.
 */
export class FFT {
  readonly size: number;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;
  private readonly reversal: Uint32Array;
  // Scratch buffers reused across calls to avoid per-frame allocation.
  private readonly re: Float32Array;
  private readonly im: Float32Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of two, got ${size}`);
    }
    this.size = size;
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);

    // Bit-reversal permutation indices.
    this.reversal = new Uint32Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
      let rev = 0;
      for (let b = 0; b < bits; b++) {
        rev = (rev << 1) | ((i >> b) & 1);
      }
      this.reversal[i] = rev;
    }

    // Twiddle factors for the largest stage; smaller stages stride into these.
    const half = size >> 1;
    this.cosTable = new Float32Array(half);
    this.sinTable = new Float32Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
  }

  /**
   * Compute the magnitude spectrum of a real-valued, already-windowed signal.
   *
   * @param input  length-`size` real samples (windowing is the caller's job)
   * @param out    length-`size/2` destination for bin magnitudes (linear)
   */
  magnitude(input: Float32Array, out: Float32Array): void {
    const n = this.size;
    const re = this.re;
    const im = this.im;
    const rev = this.reversal;

    // Load input into bit-reversed order; imaginary part is zero.
    for (let i = 0; i < n; i++) {
      re[rev[i]] = input[i];
      im[rev[i]] = 0;
    }

    // Butterfly stages.
    const half = n >> 1;
    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const stride = n / len;
      for (let i = 0; i < n; i += len) {
        let k = 0;
        for (let j = i; j < i + halfLen; j++) {
          const cos = this.cosTable[k];
          const sin = this.sinTable[k];
          const a = j;
          const b = j + halfLen;
          const tre = re[b] * cos - im[b] * sin;
          const tim = re[b] * sin + im[b] * cos;
          re[b] = re[a] - tre;
          im[b] = im[a] - tim;
          re[a] += tre;
          im[a] += tim;
          k += stride;
        }
      }
      // (halfLen referenced via len; `half` kept for clarity of intent.)
      void half;
    }

    // Magnitudes for the non-redundant half.
    const bins = n >> 1;
    for (let i = 0; i < bins; i++) {
      out[i] = Math.hypot(re[i], im[i]);
    }
  }
}

/** Precomputed periodic Hann window of length `n`. */
export function hannWindow(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  }
  return w;
}
