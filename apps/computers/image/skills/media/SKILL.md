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

- **Another shape** (a wide video or photo for a Story, a square post): crop only when the whole subject still fits. Otherwise put the whole picture over an enlarged, blurred copy of itself: `-filter_complex "[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=40[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2"`. That blurred copy is the only filler: never stretch the picture, and never extend its background by stretching or repeating the rows at its edges, even where they look plain. Tell the person what was cut off or added.
- **Words on a video:** draw them once as a PNG with a see-through background (`yana-page-picture words.html words.png 1920 1080 clear`, right for Arabic too) and lay it over with `overlay=…:enable='between(t,0,4)'`, never with `drawtext`, which breaks Arabic letters; large enough to read on a phone (about a twentieth of the height), and at least a tenth of the height away from the edges.
- **Speed and size:** add `-preset veryfast` for full HD and larger, and keep the file near the size of the original: `-crf 21 -maxrate` at the bitrate of the original (`ffprobe`) and `-bufsize` twice that.
- Work on a copy, keep the original's quality settings where you can, and never make a picture larger than it was without saying so.
- Cutting with `-c copy` starts at the nearest key frame: encode again when the cut must be exact.
- Matplotlib and Arabic: pass the text through `arabic_reshaper` and `bidi.algorithm.get_display`, with `plt.rcParams["font.family"] = ["Noto Sans Arabic", "Noto Sans"]` (the first has no Latin letters); or draw the chart as SVG in HTML, which needs neither.

## Verify (always)

Look at the result with `computer_look`, and check its length, size and sound with `ffprobe`. Fix what is wrong before you give it to the person.
