# Makes the Office files of the tests, in this folder. Run it in the computer image, which has pandoc, python-docx and
# openpyxl, from the repository's root:
#   docker run --rm --network none -u 0 -v "$PWD/apps/server/test/fixtures/office:/made" -w /made \
#     --entrypoint python3 yana-computer:local make.py
# locked.docx is contract.docx with the password "open", by msoffcrypto-tool: `msoffcrypto-tool -e -p open`.
import datetime
import io
import re
import subprocess
import zipfile

import docx
import openpyxl

WORDS = """---
title: Flat 12, Salmiya
subtitle: For the family
---

# Rental contract

The flat in Salmiya is rented for one year.[^late]

مدة العقد سنة واحدة

| Item | KWD |
| ---- | --- |
| Rent | 450 |
| Deposit | 900 |

+-------+---------------------+
| Floor | - Lift              |
|       | - Stairs            |
|       +---------------------+
|       | Roof                |
+-------+---------------------+

[^late]: The late fee is capped at 40 KWD.
"""
made = subprocess.run(["pandoc", "-f", "markdown", "-t", "docx", "-s"], input=WORDS.encode(), capture_output=True, check=True)
document = docx.Document(io.BytesIO(made.stdout))
document.sections[0].header.paragraphs[0].text = "HEADER-ONLY"
document.save("contract.docx")

book = openpyxl.Workbook()
budget = book.active
budget.title = "Budget"
budget.append(["Date", "Item", "KWD"])
budget.append([datetime.date(2026, 3, 1), "Groceries", 194])
budget.append([datetime.datetime(2026, 3, 2, 14, 30), "Fuel", 21.5])
budget.append([None, "Total", "=SUM(C2:C3)"])
budget.append([None, "Half", "=C4/2"])
budget.append([None, '=IF(C4>999,"Too much","")', "end"])
hidden = book.create_sheet("ميزانية")
hidden.append(["مدرسة", 1200])
hidden.sheet_state = "hidden"
log = book.create_sheet("Log")
for number in range(1, 5201):
    log.append([number, f"reading {number}"])
saved = io.BytesIO()
book.save(saved)
# Excel stores each formula's result, and openpyxl none. Here: none for the total, a number, and an empty text.
with zipfile.ZipFile(saved) as made, zipfile.ZipFile("budget.xlsx", "w", zipfile.ZIP_DEFLATED) as file:
    for name in made.namelist():
        xml = made.read(name)
        if name == "xl/worksheets/sheet1.xml":
            xml, halves = re.subn(rb"(<f>C4/2</f>)<v */?>(</v>)?", rb"\1<v>107.75</v>", xml)
            xml, texts = re.subn(rb'<c r="B6"([^>]*)>', rb'<c r="B6"\1 t="str">', xml)
            assert halves == texts == 1
        file.writestr(name, xml)

# A presentation whose slides were moved: slide2.xml comes first, and its notes are in notesSlide1.xml.
A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def shape(*paragraphs):
    body = "".join(f"<a:p>{each}</a:p>" for each in paragraphs)
    return f'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>{body}</p:txBody></p:sp>'


def page(tag, *shapes):
    tree = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
    return f"{HEAD}<p:{tag} {A} {P} {R}><p:cSld><p:spTree>{tree}{''.join(shapes)}</p:spTree></p:cSld></p:{tag}>"


def links(*each):
    rows = "".join(f'<Relationship Id="{id}" Type="{TYPE}/{kind}" Target="{to}"/>' for id, kind, to in each)
    return f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rows}</Relationships>'


run = lambda text: f"<a:r><a:t>{text}</a:t></a:r>"
number = '<a:fld id="{B1}" type="slidenum"><a:t>1</a:t></a:fld>'
kind = "application/vnd.openxmlformats-officedocument.presentationml"
with zipfile.ZipFile("trip.pptx", "w", zipfile.ZIP_DEFLATED) as file:
    file.writestr(
        "[Content_Types].xml",
        f'{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        f'<Override PartName="/ppt/presentation.xml" ContentType="{kind}.presentation.main+xml"/>'
        f'<Override PartName="/ppt/slides/slide1.xml" ContentType="{kind}.slide+xml"/>'
        f'<Override PartName="/ppt/slides/slide2.xml" ContentType="{kind}.slide+xml"/>'
        f'<Override PartName="/ppt/slides/slide3.xml" ContentType="{kind}.slide+xml"/>'
        f'<Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="{kind}.notesSlide+xml"/></Types>',
    )
    file.writestr("_rels/.rels", links(("rId1", "officeDocument", "ppt/presentation.xml")))
    file.writestr(
        "ppt/presentation.xml",
        f'{HEAD}<p:presentation {A} {P} {R}><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/>'
        '<p:sldId id="258" r:id="rId3"/>'
        "</p:sldIdLst></p:presentation>",
    )
    file.writestr(
        "ppt/_rels/presentation.xml.rels",
        links(("rId1", "slide", "slides/slide1.xml"), ("rId2", "slide", "slides/slide2.xml"), ("rId3", "slide", "slides/slide3.xml")),
    )
    file.writestr("ppt/slides/slide1.xml", page("sld", shape(run("الميزانية"), run("Bud") + run("get"))))
    file.writestr("ppt/slides/slide2.xml", page("sld", shape(run("Flights"))))
    cell = lambda text: f"<a:tc><a:txBody><a:bodyPr/><a:p>{run(text) if text else ''}</a:p></a:txBody></a:tc>"
    row = lambda *texts: f'<a:tr h="1">{"".join(map(cell, texts))}</a:tr>'
    table = f"<p:graphicFrame><a:graphic><a:graphicData><a:tbl>{row('Hotel', '', '50')}{row('Taxi', '9', '12')}</a:tbl>"
    table += "</a:graphicData></a:graphic></p:graphicFrame>"
    file.writestr("ppt/slides/slide3.xml", page("sld", table).replace("<p:sld ", '<p:sld show="0" ', 1))
    file.writestr("ppt/slides/_rels/slide3.xml.rels", links(("rId1", "diagramData", "../diagrams/data1.xml")))
    file.writestr("ppt/diagrams/data1.xml", f"{HEAD}<dataModel {A}><t><a:p>{run('Pack, then fly')}</a:p></t></dataModel>")
    file.writestr("ppt/slides/_rels/slide2.xml.rels", links(("rId1", "notesSlide", "../notesSlides/notesSlide1.xml")))
    file.writestr(
        "ppt/notesSlides/notesSlide1.xml",
        page("notes", shape(run("Ask for aisle seats"), run("2027")), shape(number)),
    )
