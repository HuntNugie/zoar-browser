# Zoar Browser — Native Focus Clock Audio Assets Provenance

All audio assets in this directory are **100% original works** synthesized specifically for **Zoar Browser (M5-06 Native Focus Clock)** under Product Owner authorization. Zero third-party recordings, sample packs, stock audio, or external copyrighted material were used.

## License

MPL-2.0 (same as Zoar Browser).

## Synthesis & Mastering Pipeline

- **Method:** Deterministic mathematical additive/physical-modeling synthesis in Python 3 (`numpy` 2.3.5) with smooth raised-cosine envelopes, zero DC offset, deterministic 4-tap low-pass early room reflections, and peak normalization without clipping.
- **Encoding:** `ffmpeg` (`libvorbis`, `-q:a 5`) into 48,000 Hz stereo Ogg Vorbis (`.ogg`), natively decoded by Gecko across Linux, macOS, and Windows with zero external codecs or network access.

## Asset Inventory & Verified Acoustic Measurements

| File | Chrome URI | Duration | Size | Codec / Format | Decoded Peak | Decoded RMS | Clipped Samples | SHA-256 |
|---|---|---|---|---|---|---|---|---|
| `alarm.ogg` | `chrome://browser/content/zoar/sounds/alarm.ogg` | `2.800s` | `25,191 B` | Ogg Vorbis, 48 kHz stereo | `-2.99 dBFS` | `-17.14 dBFS` | `0` | `e50ee73bd49a41a4447a41aab0fcfe3fee24218a1018f55a3c933d569726a205` |
| `timer-complete.ogg` | `chrome://browser/content/zoar/sounds/timer-complete.ogg` | `1.350s` | `17,691 B` | Ogg Vorbis, 48 kHz stereo | `-2.89 dBFS` | `-16.92 dBFS` | `0` | `fd2073759b8305a31460cd2eeb33748e43bd1e5c29537e4c892a4fcc462cb0f0` |
| `pomodoro-transition.ogg` | `chrome://browser/content/zoar/sounds/pomodoro-transition.ogg` | `1.650s` | `18,672 B` | Ogg Vorbis, 48 kHz stereo | `-3.39 dBFS` | `-17.36 dBFS` | `0` | `da383cbb90c2904ea87b13849c24ed6d31069d53a9db5ac19fc68d231f0e7dbd` |

## Sound Design Notes

- **`alarm.ogg`:** Gentle, crystalline Fmaj9 ascending arpeggio (`F4 → A4 → C5 → E5`) followed by a soft `A4 + E5` echo dyad and calm tail silence so repeated loop playback feels rhythmic, noticeable, and non-startling.
- **`timer-complete.ogg`:** Crisp, decisive two-note ascending fifth chime (`C5 → G5` with delicate `C6` overtone sparkle) for unambiguous short completion feedback.
- **`pomodoro-transition.ogg`:** Slow-attack meditative singing-bowl fifth (`D4 + A4` blooming into `F#5`) with gentle organic stereo beating for calm focus/break transitions.
