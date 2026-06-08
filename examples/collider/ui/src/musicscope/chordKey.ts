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

import { Scale } from 'tonal';
import { PITCH_CLASSES } from './pitch';

// ─── Chord detection (template matching) ─────────────────────────────────────

export interface ChordGuess {
  /** Best chord symbol, e.g. "E7" — or '' when undecided. */
  symbol: string;
  /** Next-best chord names, strongest first. */
  alternatives: string[];
  /** The salient pitch-class names present, for display. */
  notes: string[];
}

const EMPTY_CHORD: ChordGuess = { symbol: '', alternatives: [], notes: [] };

/**
 * Chord-quality templates as semitone offsets from the root, with the suffix
 * used to render the symbol. Order matters only for tie-breaking ties toward
 * simpler chords; cosine similarity already normalizes for note count.
 */
const CHORD_TEMPLATES: { suffix: string; intervals: number[] }[] = [
  { suffix: '',      intervals: [0, 4, 7] },        // major
  { suffix: 'm',     intervals: [0, 3, 7] },        // minor
  { suffix: '7',     intervals: [0, 4, 7, 10] },    // dominant 7
  { suffix: 'maj7',  intervals: [0, 4, 7, 11] },    // major 7
  { suffix: 'm7',    intervals: [0, 3, 7, 10] },    // minor 7
  { suffix: 'm7b5',  intervals: [0, 3, 6, 10] },    // half-diminished
  { suffix: 'dim',   intervals: [0, 3, 6] },        // diminished
  { suffix: 'aug',   intervals: [0, 4, 8] },        // augmented
  { suffix: '6',     intervals: [0, 4, 7, 9] },     // major 6
  { suffix: 'm6',    intervals: [0, 3, 7, 9] },     // minor 6
  { suffix: 'sus4',  intervals: [0, 5, 7] },        // suspended 4
  { suffix: 'sus2',  intervals: [0, 2, 7] },        // suspended 2
  { suffix: '5',     intervals: [0, 7] },           // power chord
];

// Precompute unit-norm template vectors at every root: [root*templates][12].
interface Candidate { symbol: string; vec: number[]; norm: number }
const CANDIDATES: Candidate[] = (() => {
  const out: Candidate[] = [];
  for (let root = 0; root < 12; root++) {
    for (const t of CHORD_TEMPLATES) {
      const vec = new Array(12).fill(0);
      for (const iv of t.intervals) vec[(root + iv) % 12] = 1;
      const norm = Math.sqrt(t.intervals.length);
      out.push({ symbol: PITCH_CLASSES[root] + t.suffix, vec, norm });
    }
  }
  return out;
})();

/** Salient pitch-class names (for display) — those above 55% of the peak. */
function salientNotes(chroma: Float32Array): string[] {
  let max = 0;
  for (let i = 0; i < 12; i++) if (chroma[i] > max) max = chroma[i];
  if (max <= 0) return [];
  const notes: string[] = [];
  for (let i = 0; i < 12; i++) if (chroma[i] >= 0.55 * max) notes.push(PITCH_CLASSES[i]);
  return notes;
}

const MIN_CHORD_SCORE = 0.5; // cosine-similarity floor to commit to a name

/**
 * Identify the chord implied by a chroma vector by cosine-matching it against
 * every (root × quality) template. Far more robust to missing/extra partials
 * than threshold-then-name, and it answers the root question directly.
 */
export function detectChord(chroma: Float32Array): ChordGuess {
  let chromaNorm = 0;
  for (let i = 0; i < 12; i++) chromaNorm += chroma[i] * chroma[i];
  chromaNorm = Math.sqrt(chromaNorm);
  if (chromaNorm <= 1e-6) return EMPTY_CHORD;

  const scored: { symbol: string; score: number }[] = [];
  for (const c of CANDIDATES) {
    let dot = 0;
    for (let i = 0; i < 12; i++) dot += chroma[i] * c.vec[i];
    scored.push({ symbol: c.symbol, score: dot / (chromaNorm * c.norm) });
  }
  scored.sort((a, b) => b.score - a.score);

  if (scored[0].score < MIN_CHORD_SCORE) {
    return { symbol: '', alternatives: [], notes: salientNotes(chroma) };
  }

  // Dedupe alternatives by symbol, drop ones sharing the winner's root spelling
  // only if identical.
  const seen = new Set<string>([scored[0].symbol]);
  const alternatives: string[] = [];
  for (let i = 1; i < scored.length && alternatives.length < 3; i++) {
    if (scored[i].score < MIN_CHORD_SCORE) break;
    if (seen.has(scored[i].symbol)) continue;
    seen.add(scored[i].symbol);
    alternatives.push(scored[i].symbol);
  }

  return { symbol: scored[0].symbol, alternatives, notes: salientNotes(chroma) };
}

// ─── Key estimation (Krumhansl-Schmuckler) ───────────────────────────────────

// Krumhansl-Kessler tonal hierarchy profiles (major / minor), C-rooted.
const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

function mean(a: number[] | Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

/** Pearson correlation between a rotated profile and the chroma. */
function correlate(chroma: Float32Array, profile: number[], rotation: number): number {
  const cMean = mean(chroma);
  const pMean = mean(profile);
  let num = 0;
  let cDen = 0;
  let pDen = 0;
  for (let i = 0; i < 12; i++) {
    const c = chroma[i] - cMean;
    const p = profile[(i - rotation + 12) % 12] - pMean;
    num += c * p;
    cDen += c * c;
    pDen += p * p;
  }
  const den = Math.sqrt(cDen * pDen);
  return den === 0 ? 0 : num / den;
}

export interface KeyGuess {
  /** Tonic pitch-class name, e.g. "A". */
  tonic: string;
  mode: 'major' | 'minor';
  /** Display name, e.g. "A minor". */
  name: string;
  /** Scale pitch-class names in order, e.g. ["A","B","C",…]. */
  scale: string[];
  /** Correlation score of the winning key (−1..1); a rough confidence. */
  confidence: number;
}

/**
 * Estimate the musical key from a (slow-averaged) chroma vector by correlating
 * against all 24 major/minor key profiles and taking the best fit.
 */
export function estimateKey(chroma: Float32Array): KeyGuess | null {
  let total = 0;
  for (let i = 0; i < 12; i++) total += chroma[i];
  if (total <= 1e-6) return null;

  let best = { score: -Infinity, tonic: 0, mode: 'major' as 'major' | 'minor' };
  for (let rot = 0; rot < 12; rot++) {
    const maj = correlate(chroma, MAJOR_PROFILE, rot);
    if (maj > best.score) best = { score: maj, tonic: rot, mode: 'major' };
    const min = correlate(chroma, MINOR_PROFILE, rot);
    if (min > best.score) best = { score: min, tonic: rot, mode: 'minor' };
  }

  const tonic = PITCH_CLASSES[best.tonic];
  const scaleName = best.mode === 'major' ? 'major' : 'minor';
  const scale = Scale.get(`${tonic} ${scaleName}`).notes;

  return {
    tonic,
    mode: best.mode,
    name: `${tonic} ${best.mode}`,
    scale,
    confidence: best.score,
  };
}
