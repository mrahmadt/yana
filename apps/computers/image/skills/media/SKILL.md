# Pictures, video, sound and charts on the computer

To make a new picture from words use `generate_image`, and `generate_video` for a video, when you have them. This is for changing what exists, and for drawings that must be exact.

| Task | Approach |
|---|---|
| Resize, crop, rotate, convert, join pictures | `convert` (ImageMagick) or Pillow. Turn a photo the right way first: `-auto-orient` |
| A logo, diagram, poster, card, or a picture with exact text | Write SVG or HTML, then a picture of it: `yana-page-picture in.html out.png 1200 630` (width and height; ends in .png). Never draw text with Pillow when HTML can |
| A chart | `matplotlib` for a picture; in an Excel or PowerPoint file a real chart of that program instead. A title that says what it shows, units, few colors, no 3D, `dpi=200`, `bbox_inches="tight"` |
| Cut, join, resize, convert video or sound | `ffmpeg -hide_banner -loglevel error -y …`. For everyone: `-c:v libx264 -pix_fmt yuv420p -crf 20 -movflags +faststart -c:a aac` |
| A GIF from a video | `-vf "fps=12,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse"` |
| A smaller file | video: a higher `-crf` (24 to 30) and `scale=-2:720`; pictures: JPEG or WebP at quality 80 |
| What a file is | `ffprobe -hide_banner file`, `identify file` |
| Read a video | `computer_look` with the file shows pictures from its whole length, with their times |
| Text in a picture | `computer_look`; for much text also `tesseract in.png - -l eng+ara` |

- Work on a copy, keep the original's quality settings where you can, and never make a picture larger than it was without saying so.
- Cutting with `-c copy` starts at the nearest key frame: encode again when the cut must be exact.
- Matplotlib and Arabic: pass the text through `arabic_reshaper` and `bidi.algorithm.get_display`, with `plt.rcParams["font.family"] = ["Noto Sans Arabic", "Noto Sans"]` (the first has no Latin letters); or draw the chart as SVG in HTML, which needs neither.

## Verify (always)

Look at the result with `computer_look`, and check its length, size and sound with `ffprobe`. Fix what is wrong before you give it to the person.
