# Collider + MusicScope

A fork of Google Magenta's **Collider** app with a real-time **MusicScope** overlay bolted on — so you can *see* the key and chord of whatever the model is jamming, and play along.

<p align="center">
  <img src="music-scope.png" alt="Collider running with the MusicScope overlay showing a live spectrogram" width="640">
</p>

## What is this?

[Collider](https://magenta.withgoogle.com/mrt2) is one of the example apps for [Magenta RealTime 2](https://github.com/magenta/magenta-realtime), Google's open-weights real-time music model. You drop text prompts onto a 2D surface ("Southern Rock Jam Band Piano", "Progressive Funk Clavinet", "literally just chemical plant zone," etc) and drag (or throw) a little point around to blend between them. It's pretty cool, the model generates music that morphs in semi-real time as you change the blend.

But I wanted to *play guitar over it*, and sadly you can't download ear training skill from a Claude prompt yet,So I added **MusicScope** (with help from my ol' pal Claude).

## MusicScope

The little overlay in the bottom-left of the screenshot. It taps the model's live audio output and shows you, in real time:

- 🎹 a **scrolling spectrogram** with the notes bucketed and labeled (C2–C7)
- 🎵 a **chroma strip** showing which pitch classes are ringing out
- 🎸 a best-guess **chord** (big text) plus a couple of **alternates**
- 🔑 the estimated **key / scale**

So instead of guessing, you glance down, see **"Em7 — E minor"**, and start playing. Great for practicing improv against an endlessly-morphing backing track: *"looks like we're in E minor now — think fast!"*

It's all done with plain DSP on the generated audio (own FFT → note buckets → 12-bin chroma → chord template matching + Krumhansl-Schmuckler key estimation). The model itself only emits audio, so MusicScope listens to that audio the same way you would.

## Building it locally

This is a native macOS app for **Apple Silicon**. The build matches the upstream Magenta apps — see the [official docs](https://magenta.github.io/magenta-realtime/) for the full story; the short version:

### Prerequisites

- An **Apple Silicon** Mac (M1 or newer)
- **Full Xcode** (not just the Command Line Tools) — for some inexplicable and annoying reason, MLX compiles Metal shaders with the `metal` compiler, which only ships with Xcode. On Xcode 16+ you also need the Metal toolchain component:
  ```bash
  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
  xcodebuild -downloadComponent MetalToolchain
  ```
- **Node** (for the React UI) - I use `asdf`, but i mean, you do you. nvm, brew, whatever. mise looks cool.
- **CMake** and a Python venv with the `magenta-rt` tooling (see the [main repo](https://github.com/magenta/magenta-realtime))
- The **model + shared resources** - I got these from the initial run of the app, there's a CLI in here too I think, idk, ask your LLM

### Build & run

From the repo root:

```bash
source .venv/bin/activate
cmake . -B build
cmake --build build --target deploy_mrt2_collider -j10
```

That builds the C++ engine, bundles the React UI, and deploys the app to `~/Applications/`:

```bash
open ~/Applications/MRT2\ -\ Collider.app
```

Click **Load Model…**, pick your model, drop some prompts on the surface, and start dragging. The MusicScope overlay reads the model's output automatically.

## Hacking on the overlay

The MusicScope front-end lives in [`ui/src/musicscope/`](ui/src/musicscope/):

| File | What it does |
|---|---|
| `fft.ts` | radix-2 FFT + Hann window |
| `chroma.ts` | PCM → note-bucket spectrum → 12-bin chroma |
| `chordKey.ts` | chord (template matching) + key (Krumhansl-Schmuckler) |
| `audioSource.ts` | pluggable PCM sources (mic / test tone / live model feed) |
| `MusicScope.tsx` | the overlay UI |

You can iterate on the visuals and DSP in the browser without rebuilding the whole native app:

```bash
cd examples/collider/ui
npm install
npm run dev
```

The dev server lets you drive MusicScope from your **microphone** or a built-in **test-tone progression**, so you can tune detection without launching the model every time. The live model feed only exists inside the native app (the generated audio lives in C++ and is streamed over the WebKit bridge).

---

*Built on [Magenta RealTime 2](https://github.com/magenta/magenta-realtime) by Google. The MusicScope overlay is the only addition here — all credit for the model and the Collider app itself goes to the Magenta team.*
