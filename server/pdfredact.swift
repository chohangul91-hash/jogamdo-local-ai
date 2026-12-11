// 사건기록 PDF 개인정보 가리기 — 모두 이 컴퓨터 안에서 처리한다(macOS PDFKit·Vision·CoreGraphics)
// scan  원본.pdf 작업폴더 [dpi]  → 작업폴더/pages/p0001.jpg …(쪽 이미지) + 작업폴더/ocr.json(줄·낱말 글자와 위치)
//                                  진행 상황은 표준 오류로 "PAGE 3 120" 처럼 출력
// apply 지시.json               → 쪽 이미지 픽셀에 검은 상자를 구워 새 PDF 저장(글자 층도 원본 이미지도 없음 → 복사·검색·이미지 추출로도 원래 글자가 나오지 않음)
import Foundation
import PDFKit
import Vision
import AppKit
import ImageIO
import UniformTypeIdentifiers

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

// 쪽을 정확한 픽셀 크기의 이미지로(회전 반영)
func render(_ page: PDFPage, dpi: CGFloat) -> CGImage? {
    let b = page.bounds(for: .mediaBox)
    var w = b.width, h = b.height
    if page.rotation % 180 != 0 { swap(&w, &h) }
    let pw = max(1, Int(w * dpi / 72)), ph = max(1, Int(h * dpi / 72))
    let thumb = page.thumbnail(of: NSSize(width: CGFloat(pw), height: CGFloat(ph)), for: .mediaBox)
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pw, pixelsHigh: ph, bitsPerSample: 8,
                                     samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: pw, height: ph).fill()
    thumb.draw(in: NSRect(x: 0, y: 0, width: pw, height: ph))
    NSGraphicsContext.restoreGraphicsState()
    return rep.cgImage
}

func writeJPEG(_ img: CGImage, _ url: URL) {
    guard let d = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { fail("이미지 저장 실패") }
    CGImageDestinationAddImage(d, img, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
    CGImageDestinationFinalize(d)
}

func box(_ r: CGRect) -> [Double] { [Double(r.minX), Double(r.minY), Double(r.width), Double(r.height)] }

// 사진 속 얼굴(여유 30%)
func faces(_ img: CGImage) -> [[Double]] {
    let req = VNDetectFaceRectanglesRequest()
    try? VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
    return (req.results ?? []).map { o in
        let r = o.boundingBox.insetBy(dx: -o.boundingBox.width * 0.3, dy: -o.boundingBox.height * 0.3)
        return box(r.intersection(CGRect(x: 0, y: 0, width: 1, height: 1)))
    }
}

// 빨간 인주 도장·파란 펜 서명: 쪽 이미지를 한 번만 600px 로 줄여 두 색을 함께 찾는다
func findInk(_ img: CGImage) -> ([[Double]], [[Double]]) {
    let W = 600, H = max(1, Int(Double(img.height) * 600 / Double(img.width)))
    var px = [UInt8](repeating: 0, count: W * H * 4)
    guard let ctx = CGContext(data: &px, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return ([], []) }
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
    let stamps = inkBlobs(px, W: W, H: H, { r, g, b in r > 110 && r - g > 45 && r - b > 25 }, aspect: 0.4...2.5, maxSize: 0.3)
    let ink = inkBlobs(px, W: W, H: H, { r, g, b in b > 90 && b - r > 40 && b - g > 20 }, aspect: 0.3...10, maxSize: 0.45)
    return (stamps, ink)
}

func inkBlobs(_ px: [UInt8], W: Int, H: Int, _ isInk: (Int, Int, Int) -> Bool, aspect: ClosedRange<Double>, maxSize: Double) -> [[Double]] {
    var red = [Bool](repeating: false, count: W * H)
    for i in 0..<(W * H) {
        let r = Int(px[i * 4]), g = Int(px[i * 4 + 1]), b = Int(px[i * 4 + 2])
        red[i] = isInk(r, g, b)
    }
    var seen = [Bool](repeating: false, count: W * H)
    var blobs: [[Int]] = []  // [minx, miny, maxx, maxy, 점 수]
    for st in 0..<(W * H) where red[st] && !seen[st] {
        var stack = [st]; seen[st] = true
        var b = [st % W, st / W, st % W, st / W, 0]
        while let i = stack.popLast() {
            let x = i % W, y = i / W
            b[0] = min(b[0], x); b[1] = min(b[1], y); b[2] = max(b[2], x); b[3] = max(b[3], y); b[4] += 1
            for dy in -2...2 { for dx in -2...2 {  // 끊긴 획도 이어지게 2칸까지
                let nx = x + dx, ny = y + dy
                if nx >= 0, ny >= 0, nx < W, ny < H { let j = ny * W + nx; if red[j] && !seen[j] { seen[j] = true; stack.append(j) } }
            } }
        }
        if b[4] >= 12 { blobs.append(b) }
    }
    // 가까운 덩어리 합치기(도장 테두리와 글자가 따로 잡히므로) — 합칠 때마다 처음부터 다시 돌지 않고 이어서 합친다
    var merged = true
    while merged {
        merged = false
        var i = 0
        while i < blobs.count {
            var j = i + 1
            while j < blobs.count {
                let a = blobs[i], c = blobs[j], gap = 6
                if a[0] - gap <= c[2] && c[0] - gap <= a[2] && a[1] - gap <= c[3] && c[1] - gap <= a[3] {
                    blobs[i] = [min(a[0], c[0]), min(a[1], c[1]), max(a[2], c[2]), max(a[3], c[3]), a[4] + c[4]]
                    blobs.remove(at: j); merged = true
                } else {
                    j += 1
                }
            }
            i += 1
        }
    }
    return blobs.compactMap { b in
        let w = Double(b[2] - b[0] + 1), h = Double(b[3] - b[1] + 1)
        guard max(w, h) >= Double(W) * 0.03, min(w, h) >= Double(W) * 0.008, w <= Double(W) * maxSize, h <= Double(W) * maxSize,
              aspect.contains(w / h), b[4] >= 60 else { return nil }
        // 사진 속 붉은 부분(피부·옷)은 제외: 상자 안에 흰 바탕·검은 글자·빨강 말고 중간색이 많으면 사진으로 본다
        var other = 0, whites = 0
        for y in b[1]...b[3] { for x in b[0]...b[2] {
            let i = (y * W + x) * 4
            let r = Int(px[i]), g = Int(px[i + 1]), bl = Int(px[i + 2])
            let white = r > 200 && g > 200 && bl > 200, dark = max(r, g, bl) < 100, redp = red[y * W + x]
            if !white && !dark && !redp { other += 1 }
            if white { whites += 1 }
        } }
        // 도장은 흰 종이 위의 붉은 테두리·글자라 흰 부분이 많다. 사진은 흰 부분이 적다
        if Double(other) / (w * h) > 0.25 || Double(whites) / (w * h) < 0.35 { return nil }
        let pad = max(w, h) * 0.15  // 비트맵은 위쪽이 0행 → 왼쪽 아래 원점 비율로
        return [(Double(b[0]) - pad) / Double(W), 1 - (Double(b[3]) + 1 + pad) / Double(H), (w + pad * 2) / Double(W), (h + pad * 2) / Double(H)]
    }
}

func scan(_ src: String, _ dir: String, dpi: CGFloat) {
    guard let doc = PDFDocument(url: URL(fileURLWithPath: src)) else { fail("PDF를 열 수 없습니다(암호가 걸렸거나 손상된 파일)") }
    let pagesDir = URL(fileURLWithPath: dir).appendingPathComponent("pages")
    try? FileManager.default.createDirectory(at: pagesDir, withIntermediateDirectories: true)
    var out: [[String: Any]] = []
    for i in 0..<doc.pageCount {
        autoreleasepool {
            FileHandle.standardError.write("PAGE \(i + 1) \(doc.pageCount)\n".data(using: .utf8)!)
            guard let page = doc.page(at: i), let img = render(page, dpi: dpi) else { return }
            let name = String(format: "p%04d.jpg", i + 1)
            writeJPEG(img, pagesDir.appendingPathComponent(name))
            let req = VNRecognizeTextRequest()
            req.recognitionLevel = .accurate
            req.recognitionLanguages = ["ko-KR", "en-US"]
            req.usesLanguageCorrection = false  // 이름·번호를 사전 낱말로 고치지 않게
            try? VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
            var lines: [[String: Any]] = []
            for o in (req.results ?? []) {
                guard let c = o.topCandidates(1).first else { continue }
                let t = c.string
                var words: [[String: Any]] = []
                var idx = t.startIndex
                while idx < t.endIndex {  // 공백으로 나눈 낱말마다 위치를 구한다
                    while idx < t.endIndex, t[idx].isWhitespace { idx = t.index(after: idx) }
                    if idx >= t.endIndex { break }
                    var end = idx
                    while end < t.endIndex, !t[end].isWhitespace { end = t.index(after: end) }
                    let r = idx..<end
                    if let bb = try? c.boundingBox(for: r)?.boundingBox {
                        words.append(["s": t.utf16.distance(from: t.utf16.startIndex, to: idx.samePosition(in: t.utf16)!),
                                      "e": t.utf16.distance(from: t.utf16.startIndex, to: end.samePosition(in: t.utf16)!),
                                      "box": box(bb)])
                    }
                    idx = end
                }
                // 글자마다 가로 위치(가릴 때 이름 부분만 정확히 덮기 위해): [utf16 위치, x, 너비]
                var chars: [[Double]] = []
                var ci = t.startIndex
                while ci < t.endIndex {
                    let nx = t.index(after: ci)
                    if !t[ci].isWhitespace, let bb = try? c.boundingBox(for: ci..<nx)?.boundingBox {
                        chars.append([Double(t.utf16.distance(from: t.utf16.startIndex, to: ci.samePosition(in: t.utf16)!)),
                                      Double(bb.minX), Double(bb.width)])
                    }
                    ci = nx
                }
                lines.append(["text": t, "box": box(o.boundingBox), "words": words, "chars": chars])
            }
            // 위에서 아래, 왼쪽에서 오른쪽 순서
            lines.sort { a, b in
                let ya = (a["box"] as! [Double])[1], yb = (b["box"] as! [Double])[1]
                return abs(ya - yb) > 0.005 ? ya > yb : (a["box"] as! [Double])[0] < (b["box"] as! [Double])[0]
            }
            let (stamps, ink) = findInk(img)
            out.append(["img": name, "w": img.width, "h": img.height, "lines": lines, "faces": faces(img), "stamps": stamps, "ink": ink])
        }
    }
    let data = try! JSONSerialization.data(withJSONObject: ["dpi": Double(dpi), "pages": out])
    try! data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("ocr.json"))
}

// 지시.json: {"dir": 작업폴더, "dpi": 200, "out": 저장경로, "pages": [{"img": "p0001.jpg", "boxes": [[x,y,w,h], …]}]}
// 상자 좌표는 쪽 크기에 대한 비율(왼쪽 아래 원점, Vision 좌표 그대로)
//
// 왜 픽셀에 굽는가: 예전에는 원본 쪽 JPEG 를 PDF 에 그대로 넣고 그 위에 검은 사각형을 덧그렸다.
// 화면에는 가려 보여도 PDF 에서 이미지를 뽑아내면(이미지 추출 도구, 편집기에서 사각형 지우기) 가린 개인정보가
// 그대로 나왔다. 그래서 원본 이미지에 검은 칸을 먼저 칠한 새 이미지를 만들고, 그 구운 이미지만 PDF 에 넣는다.
// 가릴 것이 없는 쪽은 바뀐 픽셀이 없으니 원본 JPEG 를 그대로 넣는다(다시 압축해 화질을 잃을 이유가 없다).
// 다시 압축하는 품질 0.85: 쪽 이미지를 만들 때(writeJPEG) 0.8 로 한 번 압축했으므로, 두 번째 압축에서 글자가
// 더 뭉개지지 않게 조금 높였다. 0.9 이상은 크기만 커지고 200dpi 문서 글자 가독성은 차이가 거의 없었다.
let bakeQuality = 0.85

// 상자 하나를 쪽 좌표(포인트, 왼쪽 아래 원점)로 — 패딩 계산은 예전 덧그리기와 똑같이 둔다(가려지는 위치가 바뀌면 안 됨)
func boxRects(_ p: [String: Any], _ media: CGRect) -> [CGRect] {
    var rects: [CGRect] = []
    for b in (p["boxes"] as? [[Double]] ?? []) where b.count >= 4 {
        // 글자 가장자리가 삐져나오지 않게 위아래 15%, 좌우 글자 높이의 10%만큼 넓힌다
        let w = b[2] * Double(media.width), h = b[3] * Double(media.height)
        let padY = h * 0.15, padX = h * 0.10
        rects.append(CGRect(x: b[0] * Double(media.width) - padX, y: b[1] * Double(media.height) - padY,
                            width: w + padX * 2, height: h + padY * 2))
    }
    for b in (p["areas"] as? [[Double]] ?? []) where b.count >= 4 {
        rects.append(CGRect(x: b[0] * Double(media.width), y: b[1] * Double(media.height), width: b[2] * Double(media.width), height: b[3] * Double(media.height)))
    }
    return rects
}

// 원본 이미지 + 검은 칸 → 새 JPEG 데이터. 원본 픽셀은 이 함수 밖으로 나가지 않는다.
func bake(_ img: CGImage, _ rects: [CGRect], _ media: CGRect) -> Data? {
    let W = img.width, H = img.height
    guard let bc = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0,
                             space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
    bc.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
    bc.setFillColor(CGColor(gray: 0, alpha: 1))
    // 경계 픽셀이 반투명 회색으로 섞이면 원본이 희미하게 남으므로 안티앨리어싱을 끄고,
    // 상자를 바깥쪽 정수 픽셀로 넓혀(integral) 예전 벡터 사각형이 덮던 범위를 빠짐없이 덮는다
    bc.setShouldAntialias(false)
    let sx = CGFloat(W) / media.width, sy = CGFloat(H) / media.height  // 포인트 → 픽셀(비트맵도 왼쪽 아래 원점)
    for r in rects {
        bc.fill(CGRect(x: r.minX * sx, y: r.minY * sy, width: r.width * sx, height: r.height * sy).integral)
    }
    guard let baked = bc.makeImage() else { return nil }
    let out = NSMutableData()
    guard let d = CGImageDestinationCreateWithData(out as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(d, baked, [kCGImageDestinationLossyCompressionQuality: bakeQuality] as CFDictionary)
    guard CGImageDestinationFinalize(d) else { return nil }
    return out as Data
}

func apply(_ spec: String) {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: spec)),
          let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
          let dir = j["dir"] as? String, let outPath = j["out"] as? String,
          let pages = j["pages"] as? [[String: Any]] else { fail("지시 파일 형식 오류") }
    let dpi = CGFloat(j["dpi"] as? Double ?? 200)
    let tmp = URL(fileURLWithPath: outPath + ".tmp")
    guard let ctx = CGContext(tmp as CFURL, mediaBox: nil, nil) else { fail("PDF를 만들 수 없습니다") }
    // 한 쪽이라도 못 만들면 저장 전체를 멈춘다: 쪽이 빠지거나(읽기 실패) 원본이 그대로 들어간(굽기 실패) PDF 가
    // 정상 결과처럼 저장되면 조사관이 모르고 그대로 쓸 수 있기 때문이다
    var err: String? = nil
    for (i, p) in pages.enumerated() {
        autoreleasepool {
            FileHandle.standardError.write("PAGE \(i + 1) \(pages.count)\n".data(using: .utf8)!)
            guard let name = p["img"] as? String else { err = "\(i + 1)쪽 정보가 잘못되었습니다"; return }
            let url = URL(fileURLWithPath: dir).appendingPathComponent("pages").appendingPathComponent(name)
            // CGImage(jpegDataProviderSource:) 와 ImageIO 상태 검사는 머리만 보고 통과시켜서, 뒤가 잘린 JPEG 도
            // 그릴 때 조용히 아래쪽이 회색으로 빈 채 들어간다(시험해 보니 statusComplete 로도 못 걸렀다).
            // 그래서 JPEG 시작(FFD8)과 끝 표지(FFD9)가 다 있는지 직접 본다. scan 이 쓴 쪽 이미지는 항상 FFD9 로 끝난다
            guard let jd = try? Data(contentsOf: url), jd.count > 4, jd[jd.startIndex] == 0xFF, jd[jd.startIndex + 1] == 0xD8,
                  { () -> Bool in let t = [UInt8](jd.suffix(32)); return zip(t, t.dropFirst()).contains { $0 == 0xFF && $1 == 0xD9 } }(),
                  let prov = CGDataProvider(data: jd as CFData),
                  let src = CGImage(jpegDataProviderSource: prov, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else {
                err = "\(i + 1)쪽 이미지를 읽지 못했습니다(작업 폴더의 쪽 이미지가 없거나 손상됨). 가리기를 처음부터 다시 해 주세요"; return
            }
            var media = CGRect(x: 0, y: 0, width: CGFloat(src.width) * 72 / dpi, height: CGFloat(src.height) * 72 / dpi)
            let rects = boxRects(p, media)
            var img = src
            if !rects.isEmpty {
                // JPEG 데이터 공급자로 만든 이미지는 CoreGraphics 가 압축 데이터를 그대로 PDF 에 넣으므로 크기가 작다
                guard let data = bake(src, rects, media), let bp = CGDataProvider(data: data as CFData),
                      let b = CGImage(jpegDataProviderSource: bp, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else {
                    // 굽지 못한 쪽을 원본 그대로 넣으면 개인정보가 새므로 저장 자체를 멈춘다
                    err = "\(i + 1)쪽 가린 이미지를 만들지 못했습니다(메모리 부족일 수 있습니다)"; return
                }
                img = b
            }
            ctx.beginPage(mediaBox: &media)
            ctx.draw(img, in: media)
            ctx.endPage()
        }
        if err != nil { break }
    }
    ctx.closePDF()
    if let e = err {
        try? FileManager.default.removeItem(at: tmp)
        fail(e)
    }
    // 기존 결과 파일은 새 파일이 제자리에 들어간 뒤에만 바뀌게 한다(먼저 지웠다가 이동이 실패하면 둘 다 잃는다).
    // replaceItemAt 은 같은 볼륨에서 바꿔치기를 한 번에 하고, 실패하면 기존 파일을 그대로 둔다
    let dst = URL(fileURLWithPath: outPath)
    do {
        if FileManager.default.fileExists(atPath: outPath) {
            _ = try FileManager.default.replaceItemAt(dst, withItemAt: tmp)
        } else {
            try FileManager.default.moveItem(at: tmp, to: dst)
        }
    } catch {
        try? FileManager.default.removeItem(at: tmp)
        fail("가린 PDF를 저장하지 못했습니다: \(error.localizedDescription)")
    }
}

let a = CommandLine.arguments
if a.count >= 4 && a[1] == "scan" { scan(a[2], a[3], dpi: a.count > 4 ? CGFloat(Double(a[4]) ?? 200) : 200) }
else if a.count >= 3 && a[1] == "apply" { apply(a[2]) }
else { fail("사용: pdfredact scan 원본.pdf 작업폴더 [dpi] | pdfredact apply 지시.json") }
