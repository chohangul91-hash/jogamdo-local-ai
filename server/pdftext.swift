// PDF 파일의 텍스트를 시각적 읽기 순서(위→아래, 왼쪽→오른쪽)로 표준 출력에 내보낸다.
// 한컴 HWP 출력 PDF는 글꼴별 스트림 순서로 문자를 기록해 page.string 이 뒤섞이는 문제가 있어,
// 글자별 좌표(selection bounds)를 복원해 줄 단위로 재정렬한다.
import Foundation
import PDFKit

guard CommandLine.arguments.count > 1,
      let doc = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1])) else { exit(1) }

struct Tok {
    let text: String
    var x: CGFloat
    let y: CGFloat
    var w: CGFloat
    let h: CGFloat
    let idx: Int
}

func estWidth(_ s: String, _ h: CGFloat) -> CGFloat {
    if let sc = s.unicodeScalars.first {
        if sc.value == 0x00B7 { return h * 0.30 } // 가운뎃점 '·'
        if sc.value < 128 {
            if s == "." || s == "," || s == ":" || s == ";" || s == "!" || s == "i" || s == "l" || s == "|" {
                return h * 0.28
            }
            if s == "-" || s == "(" || s == ")" || s == "[" || s == "]" || s == "/" {
                return h * 0.35
            }
            return h * 0.50
        }
    }
    return h * 0.90
}

// 쪽에 /Rotate 가 걸려 있으면 selection bounds 는 회전 전(쪽 원래) 좌표로 나온다. 그대로 쓰면 가로 줄이
// 세로로 잘려 글자가 한 줄에 하나씩 찍힌다(가로로 돌린 쪽에서 "R R R R" 처럼 나오던 문제).
// 화면에 보이는 방향(시계 방향 회전)으로 좌표를 바꿔 아래 줄 나누기·정렬이 그대로 통하게 한다.
// 내용 자체를 돌려 찍고 /Rotate 를 안 건 쪽은 여기서 못 잡는다.
func visualRect(_ r: CGRect, _ rot: Int) -> CGRect {
    switch ((rot % 360) + 360) % 360 {
    case 90: return CGRect(x: r.minY, y: -r.maxX, width: r.height, height: r.width)
    case 180: return CGRect(x: -r.maxX, y: -r.maxY, width: r.width, height: r.height)
    case 270: return CGRect(x: -r.maxY, y: r.minX, width: r.height, height: r.width)
    default: return r
    }
}

for p in 0..<doc.pageCount {
    autoreleasepool {
        guard let page = doc.page(at: p), let ns = page.string as NSString? else { return }
        let n = min(page.numberOfCharacters, ns.length)
        var items: [Tok] = []
        items.reserveCapacity(n)
        // PDF 안에 실제로 그려진 공백 글자. 아래 보정(1·2차)은 글자만 대상으로 하므로 따로 모았다가
        // 줄 나누기 직전에 합친다(공백이 items.last 가 되면 1차 보정의 "직전 글자" 판단이 어긋난다).
        var spaces: [Tok] = []
        var i = 0
        while i < n {
            let range = ns.rangeOfComposedCharacterSequence(at: i)
            let sub = ns.substring(with: range)
            let curIdx = i
            i = range.location + range.length
            // 줄바꿈은 스트림 순서 기준이라 버리고 줄은 좌표로 다시 나눈다.
            if sub == "\n" || sub == "\r" { continue }
            guard let sel = page.selection(for: range) else { continue }
            let r = visualRect(sel.bounds(for: page), page.rotation)
            if sub == " " || sub == "\t" || sub == "\u{00A0}" {
                // 공백은 버리지 않는다. 예전에는 전부 버리고 "간격 > 글자 높이 × 0.28" 일 때만 다시 넣었는데,
                // PDFKit 글자 높이가 글자 크기보다 커서(12.6pt 높이에 공백 폭 2.8pt 정도) 보통 낱말 사이 공백이
                // 기준을 못 넘어 띄어쓰기가 통째로 사라졌다("신고일: 2026. 6. 2." → "신고일:2026.6.2.").
                // PDF 에 그려진 공백 글자는 자기 좌표가 있으므로 x 로 정렬하면 제자리(앞뒤 낱말 사이)에 들어간다.
                // 좌표가 없거나(폭 0, PDFKit 이 지어 넣은 공백일 수 있다) 비정상적으로 넓은 것은 위치를 믿을 수
                // 없어 버리고, 그 자리는 아래 간격 기준이 메운다.
                let h = max(r.height, 4)
                if r.width > 0.3 && r.width < h * 1.2 {
                    spaces.append(Tok(text: " ", x: r.origin.x, y: r.midY, w: r.width, h: h, idx: curIdx))
                }
                continue
            }
            if r.width <= 0 && r.height <= 0 { continue }
            var x = r.origin.x
            var w = r.width
            let h = max(r.height, 4)
            let y = r.midY
            // 1차 보정: 같은 줄에서 글꼴 전환으로 뒤쪽 x로 점프하기 직전 글자의 bounds 왜곡 보정
            if let prev = items.last, abs(prev.y - y) <= max(prev.h, h) * 0.45 {
                let prevMax = prev.x + prev.w
                if x < prev.x && abs((x + w) - prevMax) <= 3.0 {
                    x = prevMax
                    w = min(prev.w, estWidth(sub, h))
                }
            }
            items.append(Tok(text: sub, x: x, y: y, w: w, h: h, idx: curIdx))
        }
        // 2차 보정(역순): 역방향 점프 직후 폭이 비정상적으로 부푼 글자(w > h * 1.35)의 실제 x 복원
        for k in stride(from: items.count - 1, through: 0, by: -1) {
            let it = items[k]
            if it.w > it.h * 1.35 {
                let ew = estWidth(it.text, it.h)
                if k + 1 < items.count {
                    let nxt = items[k + 1]
                    if abs(nxt.y - it.y) <= max(it.h, nxt.h) * 0.45 && nxt.x >= it.x - 2.0 && nxt.x <= it.x + it.w + it.h {
                        items[k].x = nxt.x - ew
                        items[k].w = ew
                        continue
                    }
                }
                // 줄 끝 단일 점프 글자는 PDFKit이 origin.x에 실제 오른쪽 끝을 넣는다
                items[k].x = it.x - ew
                items[k].w = ew
            }
        }
        items.append(contentsOf: spaces)
        items.sort { $0.y > $1.y }
        var lines: [[Tok]] = []
        for it in items {
            var placed = false
            for li in stride(from: lines.count - 1, through: max(0, lines.count - 6), by: -1) {
                let ref = lines[li][0]
                let tol = max(ref.h, it.h) * 0.45
                if abs(ref.y - it.y) <= tol {
                    lines[li].append(it)
                    placed = true
                    break
                }
            }
            if !placed { lines.append([it]) }
        }
        lines.sort {
            let ay = $0.reduce(0) { $0 + $1.y } / CGFloat($0.count)
            let by = $1.reduce(0) { $0 + $1.y } / CGFloat($1.count)
            return ay > by
        }
        print("[\(p + 1)쪽]")
        for line in lines {
            let sorted = line.sorted { $0.x != $1.x ? $0.x < $1.x : $0.idx < $1.idx }
            var out = ""
            var prevEnd: CGFloat? = nil
            var prevH: CGFloat = 10
            for c in sorted {
                if c.text == " " {
                    // 공백 글자: 줄 머리이거나 이미 공백으로 끝났으면 겹쳐 넣지 않는다.
                    // prevEnd 는 옮기지 않는다(공백 다음 글자의 간격 판단은 앞 글자 기준 그대로).
                    if !out.isEmpty && !out.hasSuffix(" ") { out.append(" ") }
                    continue
                }
                // 공백 글자가 없는데 글자 사이가 넓게 벌어진 곳(표 칸 사이, 공백 없이 위치만 옮겨 찍은 PDF)에만
                // 간격 기준으로 공백을 더한다.
                if let pe = prevEnd {
                    let gap = c.x - pe
                    if gap > prevH * 0.28 && !out.hasSuffix(" ") {
                        out.append(" ")
                    }
                }
                out.append(c.text)
                prevEnd = max(prevEnd ?? c.x, c.x + c.w)
                prevH = c.h
            }
            let trimmed = out.trimmingCharacters(in: .whitespaces)
            if !trimmed.isEmpty { print(trimmed) }
        }
    }
}
