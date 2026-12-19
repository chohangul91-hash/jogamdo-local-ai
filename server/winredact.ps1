# 윈도우용 사건기록 PDF·이미지 처리 도구 (macOS 의 pdfredact 를 대신한다) — 윈도우에 들어 있는 기능만 쓴다(인터넷 불필요)
#   scan  원본(.pdf 또는 이미지) 작업폴더 [dpi]            → 작업폴더\pages\p0001.jpg … + 작업폴더\ocr.json (pdfredact 와 같은 형식)
#                                                          진행 상황은 표준 오류로 "PAGE 3 120"
#   ocr   원본(.pdf 또는 이미지) 출력.json [dpi] [maxPages] → JPEG·얼굴·도장 탐색 없이 앞쪽만 고속 OCR해 JSON 저장(표지 파싱용)
#   burn  지시.json                                       → 쪽 이미지에 검은 상자를 그려 작업폴더\out\p0001.jpg … 로 저장(PDF 묶기는 파이썬이 한다)
# 좌표는 쪽 크기에 대한 비율, 왼쪽 아래 원점(macOS Vision 과 같게 맞춘다)
param([string]$Mode, [string]$Src, [string]$Dir, [int]$Dpi = 200, [int]$MaxPages = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Web.Extensions

Add-Type -ReferencedAssemblies System.Core, System.Drawing, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

public static class Redactor {
    class Word { public int S, E; public double[] Box; }
    class Line { public StringBuilder Text = new StringBuilder(); public List<Word> Words = new List<Word>(); public double[] Box; }
    class Page { public string Img; public int W, H; public List<Line> Lines = new List<Line>(); public List<double[]> Faces = new List<double[]>(), Stamps = new List<double[]>(), Ink = new List<double[]>(); }
    static List<Page> pages = new List<Page>();
    static Page cur;

    // 픽셀 좌표(왼쪽 위 원점) → 비율(왼쪽 아래 원점)
    static double[] Norm(double x, double y, double w, double h) {
        return new double[] { x / cur.W, 1 - (y + h) / cur.H, w / cur.W, h / cur.H };
    }
    public static void BeginPage(string img, int w, int h) { cur = new Page { Img = img, W = w, H = h }; pages.Add(cur); }
    public static void BeginLine() { cur.Lines.Add(new Line()); }
    public static void AddWord(string text, double x, double y, double w, double h) {
        var l = cur.Lines[cur.Lines.Count - 1];
        if (l.Text.Length > 0) l.Text.Append(' ');
        int s = l.Text.Length;
        l.Text.Append(text);
        var b = Norm(x, y, w, h);
        l.Words.Add(new Word { S = s, E = l.Text.Length, Box = b });
        if (l.Box == null) l.Box = (double[])b.Clone();
        else {
            double x0 = Math.Min(l.Box[0], b[0]), y0 = Math.Min(l.Box[1], b[1]);
            double x1 = Math.Max(l.Box[0] + l.Box[2], b[0] + b[2]), y1 = Math.Max(l.Box[1] + l.Box[3], b[1] + b[3]);
            l.Box = new double[] { x0, y0, x1 - x0, y1 - y0 };
        }
    }
    public static void AddFace(double x, double y, double w, double h) {  // 여유 30%
        double px = w * 0.3, py = h * 0.3;
        double x0 = Math.Max(0, x - px), y0 = Math.Max(0, y - py);
        double x1 = Math.Min(cur.W, x + w + px), y1 = Math.Min(cur.H, y + h + py);
        cur.Faces.Add(Norm(x0, y0, x1 - x0, y1 - y0));
    }

    // 빨간 도장·파란 펜 서명: 색 덩어리를 찾아 합친 뒤 크기·모양·흰 바탕 비율로 거른다(macOS 판과 같은 방법)
    public static void FindInk(string jpg) {
        using (var src = new Bitmap(jpg)) {
            int W = 600, H = Math.Max(1, (int)((double)src.Height * 600 / src.Width));
            using (var bmp = new Bitmap(W, H, PixelFormat.Format24bppRgb)) {
                using (var g = Graphics.FromImage(bmp)) g.DrawImage(src, 0, 0, W, H);
                var data = bmp.LockBits(new Rectangle(0, 0, W, H), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                var px = new byte[data.Stride * H];
                Marshal.Copy(data.Scan0, px, 0, px.Length);
                bmp.UnlockBits(data);
                int stride = data.Stride;
                // 픽셀마다 int[] 배열을 만들지 않고 바이트 배열을 직접 읽어 GC 부하와 처리 시간을 줄인다
                cur.Stamps.AddRange(Blobs(W, H, px, stride, (r, g, b) => r > 110 && r - g > 45 && r - b > 25, 0.4, 2.5, 0.3));
                cur.Ink.AddRange(Blobs(W, H, px, stride, (r, g, b) => b > 90 && b - r > 40 && b - g > 20, 0.3, 10, 0.45));
            }
        }
    }
    static List<double[]> Blobs(int W, int H, byte[] px, int stride, Func<int, int, int, bool> isInk, double aMin, double aMax, double maxSize) {
        var ink = new bool[W * H];
        for (int y = 0; y < H; y++) {
            int row = y * stride, baseIdx = y * W;
            for (int x = 0; x < W; x++) {
                int i = row + x * 3;
                ink[baseIdx + x] = isInk(px[i + 2], px[i + 1], px[i]);
            }
        }
        var seen = new bool[W * H];
        var blobs = new List<int[]>();
        var stack = new Stack<int>();
        for (int st = 0; st < W * H; st++) {
            if (!ink[st] || seen[st]) continue;
            seen[st] = true; stack.Push(st);
            var b = new[] { st % W, st / W, st % W, st / W, 0 };
            while (stack.Count > 0) {
                int i = stack.Pop(), x = i % W, y = i / W;
                b[0] = Math.Min(b[0], x); b[1] = Math.Min(b[1], y); b[2] = Math.Max(b[2], x); b[3] = Math.Max(b[3], y); b[4]++;
                for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) {
                    int nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                    int j = ny * W + nx;
                    if (ink[j] && !seen[j]) { seen[j] = true; stack.Push(j); }
                }
            }
            if (b[4] >= 12) blobs.Add(b);
        }
        bool merged = true;
        while (merged) {
            merged = false;
            for (int i = 0; i < blobs.Count; i++) {
                for (int j = i + 1; j < blobs.Count; ) {
                    int[] a = blobs[i], c = blobs[j]; int gap = 6;
                    if (a[0] - gap <= c[2] && c[0] - gap <= a[2] && a[1] - gap <= c[3] && c[1] - gap <= a[3]) {
                        blobs[i] = new[] { Math.Min(a[0], c[0]), Math.Min(a[1], c[1]), Math.Max(a[2], c[2]), Math.Max(a[3], c[3]), a[4] + c[4] };
                        blobs.RemoveAt(j); merged = true;
                    } else {
                        j++;
                    }
                }
            }
        }
        var outp = new List<double[]>();
        foreach (var b in blobs) {
            double w = b[2] - b[0] + 1, h = b[3] - b[1] + 1;
            if (Math.Max(w, h) < W * 0.03 || Math.Min(w, h) < W * 0.008 || w > W * maxSize || h > W * maxSize) continue;
            if (w / h < aMin || w / h > aMax || b[4] < 60) continue;
            int other = 0, whites = 0;
            for (int y = b[1]; y <= b[3]; y++) {
                int row = y * stride, baseIdx = y * W;
                for (int x = b[0]; x <= b[2]; x++) {
                    int i = row + x * 3;
                    int r = px[i + 2], g = px[i + 1], bl = px[i];
                    bool white = r > 200 && g > 200 && bl > 200, dark = Math.Max(r, Math.Max(g, bl)) < 100;
                    if (!white && !dark && !ink[baseIdx + x]) other++;
                    if (white) whites++;
                }
            }
            if (other / (w * h) > 0.25 || whites / (w * h) < 0.35) continue;  // 사진 속 붉은 부분은 제외
            double pad = Math.Max(w, h) * 0.15;
            outp.Add(new[] { (b[0] - pad) / W, 1 - (b[3] + 1 + pad) / H, (w + pad * 2) / W, (h + pad * 2) / H });
        }
        return outp;
    }

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static string Arr(double[] a) { return "[" + string.Join(",", a.Select(v => v.ToString("R", System.Globalization.CultureInfo.InvariantCulture))) + "]"; }
    static string Str(string s) { return Json.Serialize(s); }
    public static void Save(string path, int dpi) {
        var sb = new StringBuilder();
        sb.Append("{\"dpi\":").Append(dpi).Append(",\"pages\":[");
        for (int p = 0; p < pages.Count; p++) {
            var pg = pages[p];
            if (p > 0) sb.Append(',');
            sb.Append("{\"img\":").Append(Str(pg.Img)).Append(",\"w\":").Append(pg.W).Append(",\"h\":").Append(pg.H).Append(",\"lines\":[");
            // 위에서 아래, 왼쪽에서 오른쪽
            var lines = pg.Lines.Where(l => l.Box != null).OrderByDescending(l => Math.Round(l.Box[1] + l.Box[3] / 2, 2)).ThenBy(l => l.Box[0]).ToList();
            for (int i = 0; i < lines.Count; i++) {
                var l = lines[i];
                if (i > 0) sb.Append(',');
                sb.Append("{\"text\":").Append(Str(l.Text.ToString())).Append(",\"box\":").Append(Arr(l.Box)).Append(",\"words\":[");
                sb.Append(string.Join(",", l.Words.Select(w => "{\"s\":" + w.S + ",\"e\":" + w.E + ",\"box\":" + Arr(w.Box) + "}")));
                sb.Append("],\"chars\":[]}");
            }
            sb.Append("],\"faces\":[").Append(string.Join(",", pg.Faces.Select(Arr))).Append("]");
            sb.Append(",\"stamps\":[").Append(string.Join(",", pg.Stamps.Select(Arr))).Append("]");
            sb.Append(",\"ink\":[").Append(string.Join(",", pg.Ink.Select(Arr))).Append("]}");
        }
        sb.Append("]}");
        File.WriteAllText(path, sb.ToString(), new UTF8Encoding(false));
    }

    // 지시.json: {"dir": 작업폴더, "pages": [{"img": "p0001.jpg", "boxes": [[x,y,w,h]…], "areas": [[x,y,w,h]…]}]}
    public static void Burn(string spec) {
        var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        var j = (Dictionary<string, object>)ser.DeserializeObject(File.ReadAllText(spec, Encoding.UTF8));
        string dir = (string)j["dir"], outDir = Path.Combine(dir, "out");
        Directory.CreateDirectory(outDir);
        var enc = ImageCodecInfo.GetImageEncoders().First(e => e.MimeType == "image/jpeg");
        var prm = new EncoderParameters(1); prm.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
        var list = (object[])j["pages"];
        for (int n = 0; n < list.Length; n++) {
            Console.Error.WriteLine("PAGE " + (n + 1) + " " + list.Length);
            var p = (Dictionary<string, object>)list[n];
            string img = (string)p["img"];
            using (var src = new Bitmap(Path.Combine(dir, "pages", img)))
            using (var bmp = new Bitmap(src.Width, src.Height, PixelFormat.Format24bppRgb)) {
                using (var g = Graphics.FromImage(bmp)) {
                    g.DrawImage(src, 0, 0, src.Width, src.Height);
                    foreach (var key in new[] { "boxes", "areas" }) {
                        if (!p.ContainsKey(key) || p[key] == null) continue;
                        foreach (object[] b in (object[])p[key]) {
                            double x = Convert.ToDouble(b[0]), y = Convert.ToDouble(b[1]), w = Convert.ToDouble(b[2]), h = Convert.ToDouble(b[3]);
                            if (key == "boxes") {  // 글자 상자는 위아래 15%, 좌우 글자 높이 10% 넓힌다
                                double ph = h * 0.15, pw = h * src.Height / src.Width * 0.10;
                                x -= pw; w += pw * 2; y -= ph; h += ph * 2;
                            }
                            float px = (float)(x * src.Width), py = (float)((1 - y - h) * src.Height);
                            g.FillRectangle(Brushes.Black, px, py, (float)(w * src.Width), (float)(h * src.Height));
                        }
                    }
                }
                bmp.Save(Path.Combine(outDir, img), enc, prm);
            }
        }
    }
}
'@

# ---------- WinRT 비동기 호출 ----------
$asTaskOp = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$asTaskAct = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Await($op, [Type]$type) { $t = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait() | Out-Null; $t.Result }
function AwaitAction($op) { $t = $asTaskAct.Invoke($null, @($op)); $t.Wait() | Out-Null }

[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]

function Get-Ocr {
    $e = $null
    foreach ($tag in 'ko', 'ko-KR') {
        try { $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language $tag)) } catch { }
        if ($e) { return $e }
    }
    try { $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() } catch { }
    if ($e) { return $e }
    try {
        $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
        if ($avail -and $avail.Count -gt 0) {
            $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0])
            if ($e) { return $e }
        }
    } catch { }
    throw '윈도우 한국어 문자 인식(OCR)을 쓸 수 없습니다. 설정 > 시간 및 언어 > 언어에서 한국어 언어 팩(광학 문자 인식 포함)을 확인하세요.'
}

# 쪽을 $Dpi 로 그린다. 윈도우는 화면 배율(125%·200%)만큼 더 크게 그려 주므로, 실제로 나온 크기를 재어 맞춘다.
# 맞추지 않으면 저장한 PDF 의 쪽이 A4 보다 커지고(200% 면 A2), 처리할 화소도 배율의 제곱으로 늘어난다.
$script:RenderScale = 1.0
function Render-Page($page) {
    $w = $page.Size.Width * $Dpi / 96; $h = $page.Size.Height * $Dpi / 96   # Size 는 96dpi 기준
    for ($try = 0; ; $try++) {
        $opt = New-Object Windows.Data.Pdf.PdfPageRenderOptions
        $opt.DestinationWidth = [uint32][Math]::Max(1, $w / $script:RenderScale)
        $opt.DestinationHeight = [uint32][Math]::Max(1, $h / $script:RenderScale)
        $st = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
        AwaitAction ($page.RenderToStreamAsync($st, $opt))
        $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $got = $dec.PixelWidth / $opt.DestinationWidth
        if ($try -ge 1 -or [Math]::Abs($got - $script:RenderScale) -lt 0.02) { return $st }
        $script:RenderScale = $got
        $st.Dispose()
    }
}

# 텍스트 추출 전용 경량 OCR(JPEG 저장·얼굴·도장 탐색 생략)
function Ocr-Only-Page($stream, [string]$name, $ocr) {
    $sb = $null; $osb = $null; $tmp = $null
    try {
        $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $sb = Await ($dec.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $w = $sb.PixelWidth; $h = $sb.PixelHeight
        [Redactor]::BeginPage($name, $w, $h)
        $scale = 1.0; $osb = $sb
        $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
        if ([Math]::Max($w, $h) -gt $max) {
            $scale = $max / [Math]::Max($w, $h)
            $tmp = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
            $be = Await ([Windows.Graphics.Imaging.BitmapEncoder]::CreateAsync([Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId, $tmp)) ([Windows.Graphics.Imaging.BitmapEncoder])
            $be.SetSoftwareBitmap($sb); $be.BitmapTransform.ScaledWidth = [uint32]($w * $scale); $be.BitmapTransform.ScaledHeight = [uint32]($h * $scale)
            AwaitAction ($be.FlushAsync())
            $d2 = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($tmp)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $osb = Await ($d2.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        }
        $res = Await ($ocr.RecognizeAsync($osb)) ([Windows.Media.Ocr.OcrResult])
        foreach ($line in $res.Lines) {
            [Redactor]::BeginLine()
            foreach ($wd in $line.Words) {
                $r = $wd.BoundingRect
                [Redactor]::AddWord($wd.Text, $r.X / $scale, $r.Y / $scale, $r.Width / $scale, $r.Height / $scale)
            }
        }
    } finally {
        if ($osb -and -not [object]::ReferenceEquals($osb, $sb)) { $osb.Dispose() }
        if ($tmp) { $tmp.Dispose() }
        if ($sb) { $sb.Dispose() }
    }
}

# 쪽 하나(래스터 스트림) → JPEG 저장 + 문자 인식 + 얼굴·도장·서명 후보
function Process-Page($stream, [string]$name, $ocr, $faceDet) {
    $sb = $null; $osb = $null; $gray = $null; $tmp = $null; $net = $null; $ms = $null; $img = $null; $flat = $null; $g = $null; $prm = $null
    try {
        $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $sb = Await ($dec.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $w = $sb.PixelWidth; $h = $sb.PixelHeight
        # JPEG 저장(System.Drawing)
        $net = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream.GetInputStreamAt(0))
        $ms = New-Object System.IO.MemoryStream  # System.Drawing 은 앞뒤로 움직일 수 있는 스트림이 필요하다
        $net.CopyTo($ms); $ms.Position = 0
        $img = [System.Drawing.Image]::FromStream($ms)
        $jpg = Join-Path (Join-Path $Dir 'pages') $name
        $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
        $prm = New-Object System.Drawing.Imaging.EncoderParameters 1
        $prm.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]80)
        $flat = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $g = [System.Drawing.Graphics]::FromImage($flat); $g.Clear([System.Drawing.Color]::White); $g.DrawImage($img, 0, 0, $w, $h)
        $flat.Save($jpg, $enc, $prm)
        [Redactor]::BeginPage($name, $w, $h)
        # 문자 인식(큰 쪽은 엔진 한도에 맞춰 줄여서 인식하고 좌표를 되돌린다)
        $scale = 1.0; $osb = $sb
        $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
        if ([Math]::Max($w, $h) -gt $max) {
            $scale = $max / [Math]::Max($w, $h)
            $tmp = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
            $be = Await ([Windows.Graphics.Imaging.BitmapEncoder]::CreateAsync([Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId, $tmp)) ([Windows.Graphics.Imaging.BitmapEncoder])
            $be.SetSoftwareBitmap($sb); $be.BitmapTransform.ScaledWidth = [uint32]($w * $scale); $be.BitmapTransform.ScaledHeight = [uint32]($h * $scale)
            AwaitAction ($be.FlushAsync())
            $d2 = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($tmp)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $osb = Await ($d2.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        }
        $res = Await ($ocr.RecognizeAsync($osb)) ([Windows.Media.Ocr.OcrResult])
        foreach ($line in $res.Lines) {
            [Redactor]::BeginLine()
            foreach ($wd in $line.Words) {
                $r = $wd.BoundingRect
                [Redactor]::AddWord($wd.Text, $r.X / $scale, $r.Y / $scale, $r.Width / $scale, $r.Height / $scale)
            }
        }
        # 얼굴
        if ($faceDet) {
            try {
                $gray = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($sb, [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8)
                $faces = Await ($faceDet.DetectFacesAsync($gray)) ([System.Collections.Generic.IList[Windows.Media.FaceAnalysis.DetectedFace]])
                foreach ($f in $faces) { $b = $f.FaceBox; [Redactor]::AddFace($b.X, $b.Y, $b.Width, $b.Height) }
            } catch { [Console]::Error.WriteLine('얼굴 인식 건너뜀: ' + $_.Exception.Message) }
        }
        [Redactor]::FindInk($jpg)
    } finally {
        # 수백 쪽 PDF 처리 시 16GB PC 에서 메모리가 쌓이지 않게 WinRT·GDI 객체를 쪽마다 바로 해제한다
        if ($g) { $g.Dispose() }
        if ($flat) { $flat.Dispose() }
        if ($img) { $img.Dispose() }
        if ($prm) { $prm.Dispose() }
        if ($ms) { $ms.Dispose() }
        if ($net) { $net.Dispose() }
        if ($gray) { $gray.Dispose() }
        if ($osb -and -not [object]::ReferenceEquals($osb, $sb)) { $osb.Dispose() }
        if ($tmp) { $tmp.Dispose() }
        if ($sb) { $sb.Dispose() }
    }
}

if ($Mode -eq 'scan') {
    New-Item -ItemType Directory -Force -Path (Join-Path $Dir 'pages') | Out-Null
    $ocr = Get-Ocr
    $faceDet = $null
    foreach ($asm in 'Windows.Media.FaceAnalysis', 'Windows.Media', 'Windows.Foundation') {  # 윈도우 판마다 형식 위치가 달라 차례로 시도
        try { $ft = [Type]::GetType("Windows.Media.FaceAnalysis.FaceDetector, $asm, ContentType=WindowsRuntime"); if ($ft) { break } } catch { }
    }
    try { if ($ft -and [Windows.Media.FaceAnalysis.FaceDetector]::IsSupported) { $faceDet = Await ([Windows.Media.FaceAnalysis.FaceDetector]::CreateAsync()) ([Windows.Media.FaceAnalysis.FaceDetector]) } } catch { }
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Resolve-Path $Src).Path)) ([Windows.Storage.StorageFile])
    if ($Src -match '\.pdf$') {
        $doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
        for ($i = 0; $i -lt $doc.PageCount; $i++) {
            [Console]::Error.WriteLine("PAGE $($i + 1) $($doc.PageCount)")
            $page = $doc.GetPage([uint32]$i)
            $st = $null
            try {
                $st = Render-Page $page
                Process-Page $st ('p{0:D4}.jpg' -f ($i + 1)) $ocr $faceDet
            } finally {
                if ($st) { $st.Dispose() }
                $page.Dispose()
            }
        }
    } else {  # 이미지 한 장
        [Console]::Error.WriteLine('PAGE 1 1')
        $st = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        try {
            Process-Page $st 'p0001.jpg' $ocr $faceDet
        } finally {
            if ($st) { $st.Dispose() }
        }
    }
    [Redactor]::Save((Join-Path $Dir 'ocr.json'), $Dpi)
} elseif ($Mode -eq 'ocr') {
    $ocr = Get-Ocr
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Resolve-Path $Src).Path)) ([Windows.Storage.StorageFile])
    if ($Src -match '\.pdf$') {
        $doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
        $limit = if ($MaxPages -gt 0) { [Math]::Min([int]$doc.PageCount, $MaxPages) } else { [int]$doc.PageCount }
        for ($i = 0; $i -lt $limit; $i++) {
            $page = $doc.GetPage([uint32]$i)
            $st = $null
            try {
                $st = Render-Page $page
                Ocr-Only-Page $st ('p{0:D4}.jpg' -f ($i + 1)) $ocr
            } finally {
                if ($st) { $st.Dispose() }
                $page.Dispose()
            }
        }
    } else {
        $st = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        try {
            Ocr-Only-Page $st 'p0001.jpg' $ocr
        } finally {
            if ($st) { $st.Dispose() }
        }
    }
    [Redactor]::Save($Dir, $Dpi)
} elseif ($Mode -eq 'burn') {
    [Redactor]::Burn($Src)
} else {
    [Console]::Error.WriteLine('사용: winredact.ps1 scan 원본 작업폴더 [dpi] | winredact.ps1 ocr 원본 출력.json [dpi] [maxPages] | winredact.ps1 burn 지시.json')
    exit 1
}

# 윈도우 문자 인식(WinRT)을 쓴 PowerShell 은 일을 다 마친 뒤 정리하다가 죽어 종료 코드가 0xC0000005 가 되는 PC가 있다(윈도우 11 ARM 에서 매번).
# 결과 파일은 이미 다 썼으므로 PowerShell 의 정리 과정을 거치지 않고 바로 끝낸다. 중간 오류는 위에서 멈춰 여기까지 오지 않는다.
[Environment]::Exit(0)
