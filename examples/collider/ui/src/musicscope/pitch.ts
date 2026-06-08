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

/** Pitch / frequency helpers shared by the spectrum and chroma stages. */

export const PITCH_CLASSES = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B',
] as const;

/** Note-bucket range for the spectrogram (inclusive), as MIDI note numbers. */
export const MIN_MIDI = 36; // C2
export const MAX_MIDI = 96; // C7

/** Concert-A reference. */
const A4_HZ = 440;
const A4_MIDI = 69;

/** MIDI note number → fundamental frequency (Hz), 12-TET. */
export function midiToHz(midi: number): number {
  return A4_HZ * Math.pow(2, (midi - A4_MIDI) / 12);
}

/** Frequency (Hz) → fractional MIDI note number. */
export function hzToMidi(hz: number): number {
  return A4_MIDI + 12 * Math.log2(hz / A4_HZ);
}

/** MIDI note number → pitch class index (0 = C … 11 = B). */
export function midiToPitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

/** MIDI note number → display name, e.g. 60 → "C4". */
export function midiToName(midi: number): string {
  const pc = PITCH_CLASSES[midiToPitchClass(midi)];
  const octave = Math.floor(midi / 12) - 1;
  return `${pc}${octave}`;
}

/** True for the C of each octave — used to place octave gridlines/labels. */
export function isOctaveMarker(midi: number): boolean {
  return midiToPitchClass(midi) === 0;
}
