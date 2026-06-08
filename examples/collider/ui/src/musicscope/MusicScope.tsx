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
 * MusicScope — a floating overlay that listens to a PCM source and shows:
 *   - a scrolling note-bucketed spectrogram (octave rows labeled),
 *   - a live 12-bin chroma strip, and
 *   - an estimated chord (Tonal) + key (Krumhansl-Schmuckler) readout.
 *
 * Phase 1: the source is the mic or a synthetic test tone, so this runs fully in
 * the browser via the Vite dev server. Phase 2: swap in a `PushSource` fed by
 * the engine's generated audio over the native bridge — nothing else changes.
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import { SpectralAnalyzer, SpectralFrame } from './chroma';
import { detectChord, estimateKey, ChordGuess, KeyGuess } from './chordKey';
import { MicSource, TestToneSource, PushSource, PcmSource } from './audioSource';
import { PITCH_CLASSES, MIN_MIDI, MAX_MIDI, midiToName, isOctaveMarker } from './pitch';

const NOTE_COUNT = MAX_MIDI - MIN_MIDI + 1;
const SPEC_W = 300;
const SPEC_H = 200;

type SourceId = 'off' | 'tone' | 'mic' | 'model';

/** Map a 0..1 energy to an rgba heat color (dark → magenta → cyan-white). */
function heat(v: number): string {
  const x = Math.max(0, Math.min(1, v));
  // Two-stop gradient through the app's magenta/cyan palette.
  const r = Math.round(255 * Math.min(1, x * 1.6));
  const g = Math.round(255 * Math.max(0, x * 1.4 - 0.5));
  const b = Math.round(255 * (0.4 + 0.6 * x));
  const a = 0.15 + 0.85 * x;
  return `rgba(${r},${g},${b},${a})`;
}

export function MusicScope({ modelSource }: { modelSource?: PushSource }) {
  // In the native app (bridge present) default to the live model feed;
  // in the browser dev server fall back to the synthetic test tone.
  const [sourceId, setSourceId] = useState<SourceId>(() =>
    modelSource && (window as any).webkit?.messageHandlers ? 'model' : 'tone',
  );
  const [collapsed, setCollapsed] = useState(false);
  const [chord, setChord] = useState<ChordGuess>({ symbol: '', alternatives: [], notes: [] });
  const [musicKey, setMusicKey] = useState<KeyGuess | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const analyzerRef = useRef<SpectralAnalyzer | null>(null);
  const sampleRateRef = useRef(0);
  const latestRef = useRef<SpectralFrame | null>(null);
  const sourceRef = useRef<PcmSource | null>(null);
  const rafRef = useRef(0);

  // ─── Source lifecycle ──────────────────────────────────────────────────────
  useEffect(() => {
    setError(null);
    let cancelled = false;

    // Tear down any previous source.
    sourceRef.current?.stop();
    sourceRef.current = null;

    if (sourceId === 'off') {
      latestRef.current = null;
      return;
    }

    let source: PcmSource;
    if (sourceId === 'mic') source = new MicSource();
    else if (sourceId === 'model' && modelSource) source = modelSource;
    else if (sourceId === 'model') { latestRef.current = null; return; } // no feed available
    else source = new TestToneSource();
    sourceRef.current = source;

    source
      .start((frame, sampleRate) => {
        if (cancelled) return;
        // (Re)build the analyzer if the source's sample rate changed.
        if (!analyzerRef.current || sampleRateRef.current !== sampleRate) {
          analyzerRef.current = new SpectralAnalyzer(sampleRate);
          sampleRateRef.current = sampleRate;
        }
        analyzerRef.current.pushSamples(frame);
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message ?? String(e));
      });

    return () => {
      cancelled = true;
      source.stop();
    };
  }, [sourceId, modelSource]);

  // ─── Analysis + spectrogram draw loop ──────────────────────────────────────
  useEffect(() => {
    if (sourceId === 'off') return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') ?? null;
    const rowH = SPEC_H / NOTE_COUNT;

    const tick = () => {
      const analyzer = analyzerRef.current;
      if (analyzer) {
        const frame = analyzer.analyze();
        if (frame) {
          latestRef.current = frame;
          if (ctx) {
            // Scroll left by 1px, then paint the newest column on the right.
            ctx.drawImage(canvas!, -1, 0);
            ctx.clearRect(SPEC_W - 1, 0, 1, SPEC_H);
            for (let b = 0; b < NOTE_COUNT; b++) {
              const y = SPEC_H - (b + 1) * rowH;
              const e = frame.noteEnergy[b];
              if (e > 0.02) {
                ctx.fillStyle = heat(e);
                ctx.fillRect(SPEC_W - 1, y, 1, Math.ceil(rowH));
              }
              // Faint octave gridline at each C.
              if (isOctaveMarker(MIN_MIDI + b)) {
                ctx.fillStyle = 'rgba(255,255,255,0.10)';
                ctx.fillRect(SPEC_W - 1, y, 1, 1);
              }
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [sourceId]);

  // ─── Throttled chord / key readout ─────────────────────────────────────────
  useEffect(() => {
    if (sourceId === 'off') return;
    const chordTimer = setInterval(() => {
      const f = latestRef.current;
      if (!f || f.rms < 1e-3) {
        setChord({ symbol: '', alternatives: [], notes: [] });
        return;
      }
      setChord(detectChord(f.chroma));
    }, 150);
    const keyTimer = setInterval(() => {
      const f = latestRef.current;
      if (!f) return;
      setMusicKey(estimateKey(f.chromaSlow));
    }, 500);
    return () => {
      clearInterval(chordTimer);
      clearInterval(keyTimer);
    };
  }, [sourceId]);

  // Live chroma snapshot for the strip (re-rendered on a light interval).
  const [chromaSnap, setChromaSnap] = useState<number[]>(() => new Array(12).fill(0));
  useEffect(() => {
    if (sourceId === 'off') return;
    const t = setInterval(() => {
      const f = latestRef.current;
      setChromaSnap(f ? Array.from(f.chroma) : new Array(12).fill(0));
    }, 80);
    return () => clearInterval(t);
  }, [sourceId]);

  const cycleSource = useCallback(() => {
    const order: SourceId[] = modelSource ? ['model', 'tone', 'mic', 'off'] : ['tone', 'mic', 'off'];
    setSourceId((s) => order[(order.indexOf(s) + 1) % order.length]);
  }, [modelSource]);

  // Octave label rows for the spectrogram gutter.
  const octaveLabels: { y: number; name: string }[] = [];
  for (let b = 0; b < NOTE_COUNT; b++) {
    const midi = MIN_MIDI + b;
    if (isOctaveMarker(midi)) {
      octaveLabels.push({ y: SPEC_H - (b + 1) * (SPEC_H / NOTE_COUNT), name: midiToName(midi) });
    }
  }

  const keyScalePcs = musicKey
    ? new Set(musicKey.scale.map((n) => PITCH_CLASSES.indexOf(n.replace(/\d+$/, '') as any)))
    : null;

  return (
    <div
      style={{
        position: 'fixed',
        left: 'var(--app-padding, 16px)',
        bottom: 'calc(var(--app-padding, 16px) + 44px)',
        zIndex: 20,
        background: 'rgba(12,12,14,0.82)',
        backdropFilter: 'blur(8px)',
        border: '1px solid rgba(255,255,255,0.12)',
        borderRadius: 12,
        padding: 12,
        color: '#fff',
        fontFamily: "'Google Sans Text', system-ui, sans-serif",
        width: collapsed ? 'auto' : SPEC_W + 70,
        boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
        userSelect: 'none',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: collapsed ? 0 : 8, gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: 0.4, opacity: 0.85 }}>
          MusicScope
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={cycleSource} title="Audio source" style={chipStyle}>
            {sourceId === 'model' ? '◉ model' : sourceId === 'tone' ? '◈ tone' : sourceId === 'mic' ? '● mic' : '○ off'}
          </button>
          <button onClick={() => setCollapsed((c) => !c)} title="Collapse" style={chipStyle}>
            {collapsed ? '▸' : '▾'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {error && (
            <div style={{ color: '#ff6b6b', fontSize: 11, marginBottom: 8 }}>{error}</div>
          )}

          {/* Chord + key readout */}
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8 }}>
            <span style={{ fontFamily: "'Google Sans', monospace", fontSize: 34, fontWeight: 700, lineHeight: 1, minWidth: 64 }}>
              {chord.symbol || '—'}
            </span>
            <div style={{ fontSize: 11, opacity: 0.8, lineHeight: 1.4 }}>
              <div>
                key:{' '}
                <strong style={{ color: '#71fade' }}>{musicKey ? musicKey.name : '…'}</strong>
              </div>
              <div style={{ opacity: 0.7 }}>
                {chord.alternatives.length ? `alt: ${chord.alternatives.join(', ')}` : ' '}
              </div>
            </div>
          </div>

          {/* Spectrogram + octave gutter */}
          <div style={{ display: 'flex', gap: 4 }}>
            <div style={{ position: 'relative', width: 28, height: SPEC_H, flexShrink: 0 }}>
              {octaveLabels.map((l) => (
                <span
                  key={l.name}
                  style={{
                    position: 'absolute',
                    top: l.y - 6,
                    right: 2,
                    fontSize: 9,
                    opacity: 0.55,
                    fontFamily: 'monospace',
                  }}
                >
                  {l.name}
                </span>
              ))}
            </div>
            <canvas
              ref={canvasRef}
              width={SPEC_W}
              height={SPEC_H}
              style={{ width: SPEC_W, height: SPEC_H, borderRadius: 6, background: 'rgba(0,0,0,0.55)' }}
            />
          </div>

          {/* Chroma strip */}
          <div style={{ display: 'flex', gap: 3, marginTop: 8, alignItems: 'flex-end', height: 46 }}>
            {PITCH_CLASSES.map((pc, i) => {
              const v = chromaSnap[i] ?? 0;
              const inKey = keyScalePcs?.has(i) ?? false;
              const isRoot = musicKey && PITCH_CLASSES[i] === musicKey.tonic;
              return (
                <div key={pc} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
                  <div
                    style={{
                      width: '100%',
                      height: `${Math.max(2, v * 100)}%`,
                      background: isRoot ? '#71fade' : inKey ? 'rgba(255,90,200,0.9)' : 'rgba(255,255,255,0.35)',
                      borderRadius: 2,
                      transition: 'height 60ms linear',
                    }}
                  />
                  <span style={{ fontSize: 8, opacity: inKey ? 0.9 : 0.4, marginTop: 2, fontFamily: 'monospace' }}>
                    {pc}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

const chipStyle: React.CSSProperties = {
  background: 'rgba(255,255,255,0.08)',
  border: '1px solid rgba(255,255,255,0.15)',
  borderRadius: 6,
  color: '#fff',
  fontSize: 11,
  fontFamily: 'monospace',
  padding: '2px 8px',
  cursor: 'pointer',
};
