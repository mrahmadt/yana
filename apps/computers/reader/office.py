# Reads the text of one Word, Excel or PowerPoint file. The computer service sends this script with each file and runs
# it in a container of its own (office.ts). The file comes on stdin; one JSON object goes to stdout: {"kind", "text"}.
# Exit 3: it is none of the three kinds. Exit 1: it is broken.
import datetime
import io
import json
import posixpath
import subprocess
import sys
import zipfile
from xml.etree import ElementTree

MAX_TEXT = 2_000_000
MAX_ROWS = 5000
# The type of the main part. Templates, slide shows and files with macros have others.
KINDS = {
    b"wordprocessingml.document.main+xml": "word",
    b"spreadsheetml.sheet.main+xml": "excel",
    b"presentationml.presentation.main+xml": "powerpoint",
}


# What pandoc's plain text lacks. A table is one line for each row: drawn as text, it breaks its phrases over lines, and
# a form with merged cells cannot be read. A title and the like at the start, which pandoc takes out, go back.
FILTER = """
function Table(table)
  local out = pandoc.Inlines{}
  local function add(rows)
    for _, row in ipairs(rows) do
      if #out > 0 then out:insert(pandoc.LineBreak()) end
      for i, cell in ipairs(row.cells) do
        if i > 1 then out:insert(pandoc.Str(" | ")) end
        out:extend(pandoc.utils.blocks_to_inlines(cell.contents, {pandoc.Space()}))
      end
    end
  end
  add(table.head.rows)
  for _, body in ipairs(table.bodies) do add(body.head) add(body.body) end
  add(table.foot.rows)
  return pandoc.Para(out:walk({SoftBreak = pandoc.Space}))
end

function Pandoc(doc)
  local at = 1
  for _, key in ipairs({"title", "subtitle", "author", "date", "abstract"}) do
    local value = pandoc.utils.stringify(doc.meta[key] or "")
    if value ~= "" then
      doc.blocks:insert(at, pandoc.Para(value))
      at = at + 1
    end
  end
  return doc
end
"""


def word(data):
    with open("/tmp/text.lua", "w") as file:
        file.write(FILTER)
    command = ["pandoc", "-f", "docx", "-t", "plain", "--wrap=none", "--lua-filter=/tmp/text.lua"]
    return subprocess.run(command, input=data, stdout=subprocess.PIPE, check=True).stdout.decode()


def excel(data):
    import openpyxl

    def rows(book, title, last=None):
        sheet = book[title]
        # Some programs write a wrong size, and rows would be lost.
        sheet.reset_dimensions()
        return enumerate(sheet.iter_rows(max_row=last, values_only=True), 1)

    def formula(value):
        text = getattr(value, "text", value)
        return text if isinstance(text, str) and text.startswith("=") else None

    def shown(value):
        if value is None:
            return ""
        if isinstance(value, bool):
            return str(value).upper()
        if isinstance(value, float):
            return f"{value:.15g}"
        if isinstance(value, datetime.datetime) and value.time() == datetime.time():
            return str(value.date())
        return " ".join(str(value).split())

    # Opened in this way, a book gives formulas; the other gives the values that were stored with them.
    formulas = openpyxl.load_workbook(io.BytesIO(data), read_only=True)
    # The strict form of the format, which openpyxl does not read, seems to have no sheets.
    if not formulas.sheetnames:
        raise ValueError("no sheets")
    values = None
    parts, size, found = [], 0, False
    for sheet in formulas.worksheets:
        end = sheet.max_row
        kept, cut = {}, False
        for number, row in rows(formulas, sheet.title):
            if all(value is None for value in row):
                continue
            if len(kept) == MAX_ROWS:
                cut = True
                break
            kept[number] = row
        if any(formula(value) for row in kept.values() for value in row):
            values = values or openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
            for number, row in rows(values, sheet.title, max(kept)):
                if number in kept:
                    kept[number] = [
                        (formula(made) or "") if stored is None and made is not None else stored
                        for made, stored in zip(kept[number], row)
                    ]
        lines = [f"[Sheet: {sheet.title}]" + ("" if sheet.sheet_state == "visible" else " (hidden)")]
        if cut:
            more = f" The sheet goes on to row {end}." if end and end > max(kept) else ""
            lines.append(f"[This sheet is cut: the text holds the first {MAX_ROWS} rows with content.{more}]")
        lines += ["\t".join(map(shown, row)).rstrip("\t") for row in kept.values()]
        parts.append("\n".join(lines))
        found = found or bool(kept)
        size += len(parts[-1])
        if size > MAX_TEXT:
            break
    return "\n\n".join(parts) if found else ""


def powerpoint(data):
    book = zipfile.ZipFile(io.BytesIO(data))
    names = set(book.namelist())
    local = lambda node: node.tag.rpartition("}")[2]

    # What a part links to: each link's id, kind and part.
    def links(part):
        folder, name = posixpath.split(part)
        path = f"{folder}/_rels/{name}.rels"
        if path not in names:
            return []
        at = lambda link: posixpath.normpath(posixpath.join("/", folder, link.get("Target")))[1:]
        return [
            (link.get("Id"), link.get("Type").rpartition("/")[2], at(link))
            for link in ElementTree.fromstring(book.read(path))
            if link.get("TargetMode") != "External"
        ]

    def text(node):
        if local(node) == "t":
            return node.text or ""
        if local(node) == "br":
            return " "
        if local(node) == "fld" and node.get("type") == "slidenum":
            return ""
        return "".join(map(text, node))

    # A part's paragraphs. A Fallback says again, for older programs, what is beside it.
    def paragraphs(node):
        if local(node) == "p":
            line = text(node).strip()
            return [line] if line else []
        return [line for child in node if local(child) != "Fallback" for line in paragraphs(child)]

    main = "ppt/presentation.xml"
    slides = {id: part for id, kind, part in links(main) if kind == "slide"}
    # The order on screen. The files keep their numbers when slides are moved.
    listed = [node for node in ElementTree.fromstring(book.read(main)).iter() if local(node) == "sldId"]
    order = [slides[value] for node in listed for key, value in node.items() if key.endswith("}id")]
    parts, found = [], False
    for number, part in enumerate(order, 1):
        slide = ElementTree.fromstring(book.read(part))
        lines, notes = paragraphs(slide), []
        for _, kind, target in links(part):
            if kind == "diagramData":
                lines += paragraphs(ElementTree.fromstring(book.read(target)))
            if kind == "notesSlide":
                notes += paragraphs(ElementTree.fromstring(book.read(target)))
        found = found or bool(lines or notes)
        head = f"[Slide {number}]" + (" (hidden)" if slide.get("show") == "0" else "")
        parts.append("\n".join([head, *lines, *(["Notes: " + " ".join(notes)] if notes else [])]))
    return "\n\n".join(parts) if found else ""


def main():
    data = sys.stdin.buffer.read()
    with zipfile.ZipFile(io.BytesIO(data)) as file:
        types = file.read("[Content_Types].xml") if "[Content_Types].xml" in file.namelist() else b""
    kind = next((kind for mark, kind in KINDS.items() if mark in types), None)
    if not kind:
        sys.exit(3)
    text = {"word": word, "excel": excel, "powerpoint": powerpoint}[kind](data).strip()
    if not text:
        text = "[This file has no text. It may hold only pictures.]"
    if len(text) > MAX_TEXT:
        text = f"[This text is cut: the file has more text than Yana keeps.]\n{text[:MAX_TEXT]}"
    sys.stdout.buffer.write(json.dumps({"kind": kind, "text": text}, ensure_ascii=False).encode())


main()
