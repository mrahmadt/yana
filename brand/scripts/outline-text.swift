// Prints the outlines of one text, set in one weight of a variable font, as JSON.
// Usage: swift outline-text.swift <font.ttf> <wght> <text>
// Units are font units, y points down, the baseline is at 0, and each glyph's path is relative to its origin.
import CoreText
import Foundation

let args = CommandLine.arguments
guard args.count == 4, let wght = Double(args[2]) else {
  FileHandle.standardError.write("usage: swift outline-text.swift <font.ttf> <wght> <text>\n".data(using: .utf8)!)
  exit(2)
}
let path = args[1]
let text = args[3]

guard let descs = CTFontManagerCreateFontDescriptorsFromURL(URL(fileURLWithPath: path) as CFURL) as? [CTFontDescriptor],
  let first = descs.first
else {
  FileHandle.standardError.write("cannot read font: \(path)\n".data(using: .utf8)!)
  exit(1)
}
let base = CTFontCreateWithFontDescriptor(first, 0, nil)
let upem = CGFloat(CTFontGetUnitsPerEm(base))
let wghtTag = 0x7767_6874  // 'wght'
let attrs = [kCTFontVariationAttribute: [wghtTag: wght]] as CFDictionary
let font = CTFontCreateCopyWithAttributes(base, upem, nil, CTFontDescriptorCreateWithAttributes(attrs))

var appliedWght = 0.0
if let variation = CTFontCopyVariation(font) as? [NSNumber: NSNumber],
  let value = variation[NSNumber(value: wghtTag)]
{
  appliedWght = value.doubleValue
}

func num(_ value: CGFloat) -> String {
  var s = String(format: "%.2f", Double(value))
  while s.hasSuffix("0") { s.removeLast() }
  if s.hasSuffix(".") { s.removeLast() }
  return s == "-0" ? "0" : s
}

func svgPath(_ path: CGPath) -> String {
  var d = ""
  path.applyWithBlock { pointer in
    let element = pointer.pointee
    let p = element.points
    switch element.type {
    case .moveToPoint:
      d += "M\(num(p[0].x)) \(num(-p[0].y))"
    case .addLineToPoint:
      d += "L\(num(p[0].x)) \(num(-p[0].y))"
    case .addQuadCurveToPoint:
      d += "Q\(num(p[0].x)) \(num(-p[0].y)) \(num(p[1].x)) \(num(-p[1].y))"
    case .addCurveToPoint:
      d += "C\(num(p[0].x)) \(num(-p[0].y)) \(num(p[1].x)) \(num(-p[1].y)) \(num(p[2].x)) \(num(-p[2].y))"
    case .closeSubpath:
      d += "Z"
    @unknown default:
      break
    }
  }
  return d
}

let attributed = NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
let line = CTLineCreateWithAttributedString(attributed)
let utf16 = Array(text.utf16)
var glyphs: [[String: Any]] = []
for run in CTLineGetGlyphRuns(line) as! [CTRun] {
  let count = CTRunGetGlyphCount(run)
  var ids = [CGGlyph](repeating: 0, count: count)
  var positions = [CGPoint](repeating: .zero, count: count)
  var advances = [CGSize](repeating: .zero, count: count)
  var indices = [CFIndex](repeating: 0, count: count)
  CTRunGetGlyphs(run, CFRange(location: 0, length: count), &ids)
  CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
  CTRunGetAdvances(run, CFRange(location: 0, length: count), &advances)
  CTRunGetStringIndices(run, CFRange(location: 0, length: count), &indices)
  for i in 0..<count {
    let outline = CTFontCreatePathForGlyph(font, ids[i], nil).map(svgPath) ?? ""
    let char = String(utf16CodeUnits: [utf16[indices[i]]], count: 1)
    glyphs.append([
      "char": char,
      "x": Double(num(positions[i].x))!,
      "advance": Double(num(advances[i].width))!,
      "d": outline,
    ])
  }
}

let result: [String: Any] = [
  "text": text,
  "font": CTFontCopyFamilyName(font) as String,
  "wght": wght,
  "appliedWght": appliedWght,
  "unitsPerEm": Double(upem),
  "ascent": Double(num(CTFontGetAscent(font)))!,
  "descent": Double(num(CTFontGetDescent(font)))!,
  "xHeight": Double(num(CTFontGetXHeight(font)))!,
  "capHeight": Double(num(CTFontGetCapHeight(font)))!,
  "glyphs": glyphs,
]
let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
print(String(data: data, encoding: .utf8)!)
