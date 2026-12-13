# Lato

The font of the IntraFind look (`client/src/styles/looks/intrafind.css`). Self-hosted: iHub never loads a font from a CDN.

- **Version:** Lato 2.015 (2015-08-06), from the npm package [`lato-font@3.0.0`](https://www.npmjs.com/package/lato-font). Lato 2 has Medium (500) and Semibold (600), which iHub's `font-medium` and `font-semibold` need, and covers Latin, Greek and Cyrillic.
- **Faces:** Regular, Italic, Medium, Semibold, Bold, Bold Italic, as `woff2`. `lato.css` declares them; a browser downloads a face only when a page uses it.
- **Licence:** SIL Open Font License 1.1, see `OFL.txt`. `REUSE.toml` annotates this folder.

## Why the files are not subset

The fonts carry the Reserved Font Name "Lato". Under the OFL, a subset is a modified version, and a modified version must not use the reserved name without the authors' permission. So the files here are the package's files, byte for byte, and each face is about 185 KB.

If you get written permission, or rename the subset family, you can cut each face into a Latin and a Greek/Cyrillic file with `unicode-range`:

```bash
pip install fonttools brotli
pyftsubset lato-normal.woff2 --flavor=woff2 --layout-features='*' \
  --unicodes='U+0000-024F,U+0259,U+1E00-1EFF,U+2000-206F,U+20AC,U+2122,U+2190-21FF,U+2212' \
  --output-file=lato-normal-latin.woff2
```

## How to update

```bash
cd "$(mktemp -d)"
npm pack lato-font@3.0.0 && tar xzf lato-font-3.0.0.tgz
for face in normal normal-italic medium semibold bold bold-italic; do
  cp "package/fonts/lato-$face/lato-$face.woff2" <repo>/client/public/fonts/Lato/
done
```
