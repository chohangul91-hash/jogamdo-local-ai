// 이미지(또는 스캔 PDF) 속 글자를 macOS 내장 문자 인식(Vision)으로 읽어 표준 출력으로 내보낸다
// 사용: imgocr 파일경로   — 줄마다 "[왼쪽]/[가운데]/[오른쪽]" 위치 표시를 붙인다(카카오톡 말풍선 구분용)
import Foundation
import Vision
import PDFKit
import AppKit

func recognize(_ cg: CGImage, withPos: Bool) {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.recognitionLanguages = ["ko-KR", "en-US"]
    req.usesLanguageCorrection = true
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
    let obs = (req.results ?? []).sorted { $0.boundingBox.maxY > $1.boundingBox.maxY }
    for o in obs {
        guard let t = o.topCandidates(1).first?.string else { continue }
        let b = o.boundingBox
        if !withPos { print(t); continue }
        let pos = b.minX > 0.45 ? "[오른쪽]" : b.maxX < 0.55 ? "[왼쪽]" : abs(b.midX - 0.5) < 0.08 ? "[가운데]" : b.midX > 0.5 ? "[오른쪽]" : "[왼쪽]"
        print("\(pos) \(t)")
    }
}

guard CommandLine.arguments.count > 1 else { exit(1) }
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let withPos = CommandLine.arguments.contains("--pos")
if url.pathExtension.lowercased() == "pdf" {
    // 수백 쪽 스캔 PDF 를 한꺼번에 메모리에 올리지 않고 쪽마다 렌더링·인식·해제한다
    guard let doc = PDFDocument(url: url), doc.pageCount > 0 else { exit(2) }
    var recognized = false
    for i in 0..<doc.pageCount {
        autoreleasepool {
            guard let page = doc.page(at: i) else { return }
            let box = page.bounds(for: .mediaBox), scale: CGFloat = 2.5
            let img = page.thumbnail(of: NSSize(width: box.width * scale, height: box.height * scale), for: .mediaBox)
            guard let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return }
            recognized = true
            if doc.pageCount > 1 { print("[\(i + 1)쪽]") }
            recognize(cg, withPos: withPos)
        }
    }
    if !recognized { exit(2) }
} else {
    guard let img = NSImage(contentsOf: url),
          let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
    recognize(cg, withPos: withPos)
}
