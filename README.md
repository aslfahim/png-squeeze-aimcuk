# png-squeeze-aimcuk

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Squeeze screenshots into the smallest PNG — the grey/RGB specialist entry for make.fun's ["Squeeze screenshots into the smallest PNG, 27 November 2026" bounty](https://make.fun/bounty/png-squeeze-01-run-20261127) ($100 in USDC).

## Mechanism

1. **Aggressive colour-type reduction first.** One pass over the RGBA pixels
   detects whether the image is grey (R=G=B everywhere, alpha kept separate),
   whether alpha is uniformly 255, and whether a palette of ≤256 distinct
   colours applies. The smallest representation wins: grey (type 0) >
   grey+alpha (type 4) > palette (type 3, luminance-ordered so filtered
   index deltas stay small, tRNS for per-entry alpha) > RGB (type 2) >
   RGBA (type 6). Fully transparent pixels keep their exact RGB — nothing is
   premultiplied or normalised.
2. **Up/Sub-biased per-row filter heuristic.** Each row is scored by the sum
   of |signed byte| under Sub, Up and Paeth. Sub and Up are the candidates;
   Paeth is only a fallback and must beat the better of the two by at least
   10%. Flat rows collapse under Sub, vertical gradients under Up.
3. **Fixed zlib strategy set, smallest IDAT kept.** Level 9 with default,
   filtered, Huffman-only and RLE strategies (default + filtered only on
   large images, to stay inside the 60 s wall).

Deterministic: no clock, no randomness, fixed work per image. Node built-ins
only (`fs`, `path`, `zlib`).

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/image.png` (8× 1280×720 RGBA) and writes lossless PNGs to
`/output/<id>/image.png`.

## License

MIT — see [LICENSE](LICENSE).
