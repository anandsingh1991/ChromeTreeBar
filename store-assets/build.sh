#!/bin/bash
# Turns the 2x captures of the compose pages (raw/cap-*.png, see README.md) into the Store and
# README images: halves them for sharp edges and drops alpha, which the Store rejects.
# Requires ImageMagick 7 (`magick`). Run from store-assets/: ./build.sh
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p out

# fit <capture> <WxH> <output> [crop WxH+0+0 of the 2x capture first]
fit() {
  local crop=${4:+-crop $4 +repage}
  # shellcheck disable=SC2086
  magick "raw/cap-$1.png" $crop -resize "$2!" -background white -alpha remove -alpha off "out/$3"
  printf '  %-34s' "$3"; magick identify -format '%wx%h\n' "out/$3"
}

echo "Store screenshots (1280x800):"
fit shot-1-tree   1280x800 screenshot-1-tree.png
fit shot-2-search 1280x800 screenshot-2-search.png
fit shot-3-colors 1280x800 screenshot-3-colors.png
fit shot-4-saved  1280x800 screenshot-4-saved.png
fit shot-5-menu   1280x800 screenshot-5-menu.png

echo "Promo tiles:"
fit promo-marquee 1400x560 promo-marquee-1400x560.png
# Captured in an 800x600 viewport: Chrome won't lay out a window as narrow as 440px.
fit promo-small   440x280  promo-small-440x280.png 880x560+0+0

echo "GitHub (kept at 2x for retina):"
fit github-hero   1600x900 github-hero.png
fit readme-groups 880x940  panel-groups.png 880x940+0+0
fit readme-search 880x1120 panel-search.png 880x1120+0+0

cp out/github-hero.png ../docs/images/hero.png
cp out/panel-groups.png out/panel-search.png ../docs/images/
echo "Done -> out/ (hero and panels copied to docs/images/)"
