# The design paper, in three forms

The text is in one place, `src/content.mjs`. This folder builds from it:

| | |
|---|---|
| `docs/FLOORGUARD-V1.md` and `docs/img/` | what people read on GitHub |
| `out/FloorGuard-v1.1-design-paper.pdf` | the designed edition |
| `out/FloorGuard-v1.1-design-paper.docx` | the same, to edit in Word |

Change the text in `src/content.mjs`, not in the Markdown: the next build would
overwrite it. The figures are drawn in `src/figures.mjs`. The one of the climbing
bid runs the contract's rules, and the ones with results repeat numbers from
`docs/ECONOMICS-REVIEW.md` and `research/royalties/`, so change them together.
The screenshots in `src/img/` are the web app in demo mode.

You need Node 22 and Google Chrome (the scripts call it headless to draw the
figures and print the PDF; the path in `src/render.mjs` is the macOS one).
`cwebp` packs the pictures for GitHub, and Poppler's `pdftotext` puts the page
numbers in the contents.

```bash
npm install
```

```bash
npm run build
```

`npm run markdown`, `npm run pdf` and `npm run docx` build one of them.
`npm run check` says whether the Markdown is what the text would give.

The PDF and the Word file are not in the repository. They are attached to a
[release](https://github.com/Goldcote/FloorGuard/releases/latest).

The Space Grotesk font is under the SIL Open Font License 1.1.
