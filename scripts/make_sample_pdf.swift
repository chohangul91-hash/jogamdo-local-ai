// 가상 진술조서 스캔본 샘플 생성기 (완전히 가상의 내용, 실존 인물·기관 없음)
// 실행: swiftc -O make_sample_pdf.swift -o make_sample_pdf && ./make_sample_pdf 가상_진술조서.pdf
// 글자를 비트맵(회색조, A4, 200dpi)으로 그려 JPEG 로 만든 뒤 이미지 전용 PDF(DCTDecode)로 감싼다.
// 글꼴은 PDF 에 포함되지 않는다(글꼴 라이선스 때문). 외부 의존성 없음.
import Foundation
import AppKit
import ImageIO
import UniformTypeIdentifiers

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "가상_진술조서.pdf"
let dpi = 200.0
let W = Int((8.27 * dpi).rounded()), H = Int((11.69 * dpi).rounded())

let title = "진 술 조 서"
let head = ["사건번호: 2026-가상-001", "진술인: 김가명 (참고인, 가상기관 총무팀 주임)", "조사자: 박나명 (가상기관 감사담당)", "일시: 2026. 3. 10. 14:00 / 장소: 가상기관 제2회의실"]
let body = [
 "문: 진술인은 2026. 2. 18. 주간 회의에 참석하였습니까.",
 "답: 네, 참석하였습니다. 오전 10시 30분경 3층 회의실에서 열렸습니다.",
 "문: 회의 중 어떤 일이 있었는지 말씀해 주십시오.",
 "답: 팀장이 보고서 문구를 지적하며 목소리를 높였고 서류를 책상에 내려놓았습니다.",
 "문: 그 자리에 또 누가 있었습니까.",
 "답: 박나명 담당과 팀원 세 명이 함께 있었습니다.",
 "문: 이후 업무 배정에 변화가 있었는지 아십니까.",
 "답: 다음 날부터 일부 사업 담당이 조정되었다는 이야기를 들었습니다.",
 "문: 더 하실 말씀이 있습니까.",
 "답: 사실대로 진술하였으며 더 보태거나 뺄 말은 없습니다.",
 "위 진술인에게 진술 내용을 읽어 주었더니 틀림이 없다고 하였다.",
 "진술인 김가명 (서명)        조사자 박나명 (서명)",
]

guard let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W,
                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { exit(1) }
let gc = NSGraphicsContext(cgContext: ctx, flipped: false)
NSGraphicsContext.current = gc
ctx.setFillColor(gray: 1, alpha: 1); ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))

func draw(_ s: String, size: CGFloat, y: CGFloat, centered: Bool = false, bold: Bool = false) {
    let px = size * CGFloat(dpi) / 72
    let f = NSFont(name: bold ? "AppleSDGothicNeo-Bold" : "AppleSDGothicNeo-Regular", size: px) ?? NSFont.systemFont(ofSize: px)
    let a = NSAttributedString(string: s, attributes: [.font: f, .foregroundColor: NSColor.black])
    let w = a.size().width
    a.draw(at: NSPoint(x: centered ? (CGFloat(W) - w) / 2 : 190, y: CGFloat(H) - y))
}
var y: CGFloat = 330
draw(title, size: 24, y: y, centered: true, bold: true); y += 190
for l in head { draw(l, size: 13, y: y); y += 85 }
y += 60
for l in body { draw(l, size: 13, y: y); y += 95 }

guard let img = ctx.makeImage() else { exit(1) }
let jd = NSMutableData()
let dest = CGImageDestinationCreateWithData(jd, UTType.jpeg.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.6] as CFDictionary)
CGImageDestinationFinalize(dest)
let jpeg = jd as Data

// 이미지 전용 PDF 직접 조립(A4 = 595.28 x 841.89 pt)
var pdf = Data(); var offs: [Int] = []
func add(_ s: String) { pdf.append(s.data(using: .ascii)!) }
func obj(_ s: String) { offs.append(pdf.count); add(s) }
add("%PDF-1.4\n")
obj("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
obj("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")
obj("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n")
offs.append(pdf.count)
add("4 0 obj\n<< /Type /XObject /Subtype /Image /Width \(W) /Height \(H) /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode /Length \(jpeg.count) >>\nstream\n")
pdf.append(jpeg); add("\nendstream\nendobj\n")
let cs = "q 595.28 0 0 841.89 0 0 cm /Im0 Do Q"
obj("5 0 obj\n<< /Length \(cs.count) >>\nstream\n\(cs)\nendstream\nendobj\n")
let xr = pdf.count
add("xref\n0 6\n0000000000 65535 f \n")
for o in offs { add(String(format: "%010d 00000 n \n", o)) }
add("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n\(xr)\n%%EOF\n")
try! pdf.write(to: URL(fileURLWithPath: out))
print("wrote \(out) \(pdf.count) bytes")
