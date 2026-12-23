#!/usr/bin/env python3
"""저장한 한글 파일 → 워드(docx)·인쇄용 화면 시험(표준 라이브러리 unittest). 자료는 모두 지어낸 것이고 산출물은 임시 폴더에만 만든다.
실행: PYTHONDONTWRITEBYTECODE=1 python3 -I scripts/test_docx.py  (저장소 루트에서)"""
import os
import re
import shutil
import struct
import sys
import tempfile
import unittest
import zipfile
import zlib
import xml.etree.ElementTree as ET

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
import app  # noqa: E402
import docx_out  # noqa: E402
import hwpx  # noqa: E402

TPL = os.path.join(ROOT, 'templates')
META = {'caseNo': '20990101', 'caseName': '가상 도서 검수 사건', 'investigator': '나조사', 'team': '조사0팀', 'phone': '00-0000-0000', 'email': 'a@example.org'}
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


# ---------- 어려운 문서: 병합 셀, 겹친 표, 그림, 머리말·쪽 번호, 글상자, 자동 번호, 가로 구역 ----------
def png(w, h):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    raw = b''.join(b'\0' + b'\x33\x66\xcc' * w for _ in range(h))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


def P(inner, style='0', brk='0'):
    return '<hp:p id="0" paraPrIDRef="%s" styleIDRef="0" pageBreak="%s" columnBreak="0" merged="0">%s</hp:p>' % (style, brk, inner)


def R(inner, char='1'):
    return '<hp:run charPrIDRef="%s">%s</hp:run>' % (char, inner)


def T(text, char='1'):
    return R('<hp:t>%s</hp:t>' % text, char)


def TC(inner, row, col, rs=1, cs=1, w=10000, head=0):
    return ('<hp:tc name="" header="%d" hasMargin="0" borderFillIDRef="3"><hp:subList vertAlign="CENTER" textDirection="HORIZONTAL">%s</hp:subList>'
            '<hp:cellAddr colAddr="%d" rowAddr="%d"/><hp:cellSpan colSpan="%d" rowSpan="%d"/><hp:cellSz width="%d" height="2000"/></hp:tc>') % (head, inner, col, row, cs, rs, w)


def TBL(rows, extra=''):
    return '<hp:tbl id="1" repeatHeader="1" borderFillIDRef="2"><hp:inMargin left="283" right="283" top="141" bottom="141"/>%s%s</hp:tbl>' % (extra, ''.join('<hp:tr>%s</hp:tr>' % r for r in rows))


def package(out, body=None, more=()):
    """보고서 양식의 머리(header.xml)를 빌려 본문만 바꾼 hwpx 를 만든다"""
    with zipfile.ZipFile(os.path.join(TPL, 'report.hwpx')) as z:
        f = {n: z.read(n) for n in z.namelist()}
    s = f['Contents/section0.xml'].decode('utf-8')
    root, sec = re.match(r'.*?<hs:sec[^>]*>', s, re.S).group(0), re.search(r'<hp:secPr.*?</hp:secPr>', s, re.S).group(0)
    f['Contents/section0.xml'] = (root + body(sec) + '</hs:sec>').encode('utf-8')
    h = f['Contents/header.xml'].decode('utf-8')
    plain = re.search(r'<hh:paraPr id="0".*?</hh:paraPr>', h, re.S).group(0)
    none = '<hh:heading type="NONE" idRef="0" level="0"/>'
    assert none in plain
    add = ''.join(plain.replace('id="0"', 'id="%d"' % i, 1).replace(none, '<hh:heading type="%s" idRef="7" level="0"/>' % k) for i, k in ((90, 'NUMBER'), (91, 'BULLET')))
    h = h.replace('</hh:paraProperties>', add + '</hh:paraProperties><hh:numberings itemCnt="1"><hh:numbering id="7" start="0"><hh:paraHead start="1" level="1" numFormat="HANGUL_SYLLABLE">^1.</hh:paraHead>'
                  '</hh:numbering></hh:numberings><hh:bullets itemCnt="1"><hh:bullet id="7" char="□"/></hh:bullets>')
    f['Contents/header.xml'] = h.encode('utf-8')
    f['BinData/image1.png'] = png(20, 8)
    f['Contents/content.hpf'] = f['Contents/content.hpf'].replace(b'</opf:manifest>', b'<opf:item id="image1" href="BinData/image1.png" media-type="image/png"/></opf:manifest>')
    for name, make in more:
        f[name] = (root + make(sec) + '</hs:sec>').encode('utf-8')
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, x in f.items():
            z.writestr(n, x)
    return out


def hard(out):
    pic = '<hp:pic><hp:sz width="20000" height="8000"/><hc:img binaryItemIDRef="image1"/></hp:pic>'
    head = ('<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList>%s</hp:subList></hp:header></hp:ctrl>'
            '<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>') % P(T('머리말 글') + R(pic))
    note = ('<hp:ctrl><hp:footNote number="1" suffixChar="41"><hp:subList>%s</hp:subList></hp:footNote></hp:ctrl>'
            % P(R('<hp:ctrl><hp:autoNum num="1" numType="FOOTNOTE"/></hp:ctrl><hp:t> 각주 글</hp:t>', '5'), '5'))
    big = TBL([TC(P(T('머리가')), 0, 0, head=1) + TC(P(T('머리나')), 0, 1, cs=2, w=20000, head=1),
               TC(P(T('세로로 합친 칸')), 1, 0, rs=2) + TC(P(T('둘')), 1, 1) + TC(P(R(TBL([TC(P(T('안쪽표')), 0, 0, w=4000)]))), 1, 2),
               TC(P(T('넷')), 2, 1) + TC(P(T('다섯')), 2, 2)], '<hp:caption side="BOTTOM"><hp:subList>%s</hp:subList></hp:caption>' % P(T('표 설명')))
    box = '<hp:rect><hp:drawText><hp:subList>%s</hp:subList></hp:drawText></hp:rect>' % P(T('글상자 글'))

    def first(sec):
        return ''.join((
            P(R(sec + head) + T('제목 &lt;A&amp;B&gt;', '3')), P(R('<hp:t>앞<hp:tab/>탭 뒤<hp:lineBreak/>다음 줄<hp:nbSpace/>끝</hp:t>' + note)),
            P(T('번호 하나'), '90'), P(T('번호 둘'), '90'), P(T('글머리표'), '91'), P(R(big)), P(R(TBL([TC(P(T('붙은 표')), 0, 0)]))),
            P(R(pic)), P(R(box)), P(T('새 쪽'), brk='1'), P(R('<hp:equation><hp:script>a over b</hp:script></hp:equation>'))))
    return package(out, first, [('Contents/section1.xml', lambda sec: P(R(sec.replace('WIDELY', 'NARROWLY')) + T('가로 구역')) + P(R(TBL([TC(P(T('끝 표')), 0, 0)]))))])


class TmpCase(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix='test-docx-'))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def out(self, name):
        return os.path.join(self.tmp, name)

    def convert(self, src, lost=()):
        out = self.out('o.docx')
        self.assertEqual(docx_out.convert(src, out), list(lost), os.path.basename(src))
        with zipfile.ZipFile(out) as z:
            self.assertIsNone(z.testzip())
            f = {n: z.read(n) for n in z.namelist()}
        self.check(f)
        return f

    def check(self, f):
        """워드가 '읽을 수 없는 내용'이라고 하는 흔한 원인을 막는다"""
        types = f['[Content_Types].xml'].decode('utf-8')
        for n, data in f.items():
            if n.endswith('.rels'):
                base = os.path.dirname(os.path.dirname(n))
                for r in ET.fromstring(data):
                    self.assertIn('/'.join(x for x in (base, r.get('Target')) if x), f, n)
                continue
            if n.startswith('word/media/'):
                self.assertIn('Extension="%s"' % n.rsplit('.', 1)[1], types)
                continue
            root = ET.fromstring(data)
            if n.startswith('word/'):
                self.assertIn('PartName="/%s"' % n, types)
                rel = f.get('word/_rels/%s.rels' % os.path.basename(n), b'').decode('utf-8')
                for i in re.findall(r'r:(?:embed|id)="(\w+)"', data.decode('utf-8')):
                    self.assertIn('Id="%s"' % i, rel, n)
            for tc in root.iter(W + 'tc'):
                self.assertEqual(tc[-1].tag, W + 'p', '셀이 문단으로 끝나지 않음')
            for e in root.iter():
                tags = [k.tag for k in e]
                self.assertNotIn((W + 'tbl', W + 'tbl'), list(zip(tags, tags[1:])), '맞붙은 표는 워드에서 하나로 합쳐진다')
            for tbl in root.iter(W + 'tbl'):
                grid = [int(g.get(W + 'w')) for g in tbl.find(W + 'tblGrid')]
                self.assertTrue(all(g > 0 for g in grid))
                for tr in tbl.findall(W + 'tr'):
                    spans = [tc.find('%stcPr/%sgridSpan' % (W, W)) for tc in tr.findall(W + 'tc')]
                    self.assertEqual(sum(int(s.get(W + 'val')) if s is not None else 1 for s in spans), len(grid), '줄마다 칸 수가 같아야 한다')


def words(data):
    return ''.join(t.text or '' for t in ET.fromstring(data).iter(W + 't'))


class Convert(TmpCase):
    def test_every_template(self):
        names = sorted(n for n in os.listdir(TPL) if n.endswith('.hwpx'))
        self.assertEqual(len(names), 9)
        for n in names:
            self.convert(os.path.join(TPL, n))

    def test_report_with_footnotes(self):
        slots = {'overview': '사건번호: 20990101\n사건명: 가상 사건', 'purpose': '신고인은 피신고인이 책을 빼돌렸다고 주장한다. [신고서.txt]',
                 'facts': '가. 2099. 6. 3. 책 300권 가운데 40권이 모자랐다. [검수기록.txt]', 'conclusion': '사실로 인정된다.'}
        src = hwpx.fill_report('report', slots, META, self.out('r.hwpx'), ['신고서.txt', '검수기록.txt'])
        f = self.convert(src)
        body, notes = f['word/document.xml'].decode('utf-8'), f['word/footnotes.xml'].decode('utf-8')
        self.assertEqual((body.count('<w:footnoteReference '), notes.count('<w:footnoteRef/>')), (2, 2))
        self.assertIn('책 300권 가운데 40권이 모자랐다.', words(f['word/document.xml']))
        self.assertIn('검수기록', words(f['word/footnotes.xml']))
        self.assertIn('w:eastAsia="맑은 고딕"', body)

    def test_hard_document(self):
        f = self.convert(hard(self.out('h.hwpx')), ['도형·글상자의 모양(안의 글은 본문으로 옮겼어요)', '수식'])
        body, text = f['word/document.xml'].decode('utf-8'), words(f['word/document.xml'])
        for s in ('제목 <A&B>', '가. 번호 하나', '나. 번호 둘', '□ 글머리표', '세로로 합친 칸', '안쪽표', '표 설명', '글상자 글', '새 쪽', '[수식: a over b]', '가로 구역', '끝 표'):
            self.assertIn(s, text)
        self.assertEqual((body.count('w:val="restart"'), body.count('w:val="continue"'), body.count('<w:tblHeader/>')), (1, 1, 1))
        self.assertEqual((body.count('<w:sectPr>'), body.count('w:orient="landscape"'), body.count('<w:pageBreakBefore/>')), (2, 1, 1))
        self.assertEqual((words(f['word/header1.xml']), words(f['word/footnotes.xml'])), ('머리말 글', ') 각주 글'))
        self.assertIn(' PAGE ', f['word/footer2.xml'].decode('utf-8'))
        self.assertEqual(f['word/media/image1.png'][:4], b'\x89PNG')

    def test_lost_text_is_reported(self):
        """모르는 자리에 든 글도 조용히 사라지지 않는다"""
        src = package(self.out('l.hwpx'), lambda sec: P(R(sec) + R('<hp:unknown><hp:subList>%s</hp:subList></hp:unknown>' % P(T('사라질 글')))))
        self.assertEqual(docx_out.convert(src, self.out('o.docx')), ['글자 4자(원본과 견줘 보세요)'])

    def test_hostile_document(self):
        cases = {
            '표의 칸 수': lambda sec: P(R(sec) + R(TBL([TC(P(T('가')), 0, 0, cs=999999999)]))),
            '너무 깊어': lambda sec: P(R(sec) + '<hp:run charPrIDRef="1">' + '<hp:rect><hp:drawText><hp:subList><hp:p><hp:run>' * 3000 + '</hp:run></hp:p></hp:subList></hp:drawText></hp:rect>' * 3000 + '</hp:run>'),
        }
        for why, body in cases.items():
            with self.assertRaisesRegex(hwpx.FillError, why):
                docx_out.convert(package(self.out('x.hwpx'), body), self.out('bad.docx'))
        with zipfile.ZipFile(self.out('d.hwpx'), 'w') as z:
            z.writestr('Contents/section0.xml', '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>')
        with self.assertRaisesRegex(hwpx.FillError, 'DOCTYPE'):
            docx_out.convert(self.out('d.hwpx'), self.out('bad.docx'))
        self.assertFalse([n for n in os.listdir(self.tmp) if n.startswith('bad')])
        src = package(self.out('s.hwpx'), lambda sec: P(R(sec)) + P(R(TBL([TC(P(T('가')), 0, 0, rs=999999999)]))))
        self.assertEqual(docx_out.convert(src, self.out('ok.docx')), [])  # 거짓 세로 병합은 있는 줄까지만


class Server(TmpCase):
    def setUp(self):
        super().setUp()
        for mod, name, value in ((hwpx, 'OUTPUTS', self.out('outputs')), (app, 'load_state', lambda **k: {'projects': []}),
                                 (app, 'note_outputs', lambda files, owner: self.noted.append((files, owner)))):
            self.addCleanup(setattr, mod, name, getattr(mod, name))
            setattr(mod, name, value)
        self.noted = []
        os.makedirs(self.out('outputs/사건'))
        self.src = hwpx.fill_qa('qa_reporter', '문\t언제 있었나요?\n답\t2099년 6월 3일입니다. <b>&amp;', dict(META, person='나신고'), self.out('outputs/사건/문답조서.hwpx'))

    def test_word(self):
        req = {'path': self.src, 'owner': {'chat': 'c1'}}
        a, b = app.export_word(req), app.export_word(req)
        self.assertEqual([os.path.basename(x['file']) for x in (a, b)], ['문답조서.docx', '문답조서(2).docx'], '고쳐 쓴 워드 파일을 덮어쓰면 안 된다')
        self.assertEqual((a['warnings'], self.noted[0]), ([], ([a['file']], {'chat': 'c1'})))
        self.assertTrue(app.safe_to_open(a['file']))
        with open(a['file'], 'rb') as f:
            self.assertIn('2099년 6월 3일입니다', app.extract('a.docx', f.read()))

    def test_only_saved_hwpx(self):
        outside = shutil.copy(self.src, self.out('바깥.hwpx'))
        other = self.out('outputs/사건/메모.txt')
        open(other, 'w').close()
        for run in (app.export_word, app.print_page):
            for p in (outside, other, self.out('outputs/사건'), self.out('outputs/사건/../../바깥.hwpx'), self.out('outputs/없음.hwpx'), '', None):
                with self.assertRaisesRegex(hwpx.FillError, '찾을 수 없습니다'):
                    run({'path': p})
        if hasattr(os, 'symlink') and os.name != 'nt':
            os.symlink(outside, self.out('outputs/사건/링크.hwpx'))
            with self.assertRaises(hwpx.FillError):
                app.export_word({'path': self.out('outputs/사건/링크.hwpx')})
        self.assertEqual(self.noted, [])

    def test_broken_file(self):
        """깨진 파일은 서버 오류가 아니라 안내 문구로 끝나고, 만들다 만 파일을 남기지 않는다"""
        bad = self.out('outputs/사건/깨짐.hwpx')
        with zipfile.ZipFile(bad, 'w') as z:
            z.writestr('Contents/section0.xml', '<a><b></a>')
        with open(self.out('outputs/사건/가짜.hwpx'), 'wb') as f:
            f.write(b'not a zip')
        for run in (app.export_word, app.print_page):
            with self.assertRaisesRegex(hwpx.FillError, '깨져'):
                run({'path': bad})
            with self.assertRaisesRegex(hwpx.FillError, '손상'):
                run({'path': self.out('outputs/사건/가짜.hwpx')})
        self.assertEqual(sorted(os.listdir(self.out('outputs/사건'))), ['가짜.hwpx', '깨짐.hwpx', '문답조서.hwpx'])

    def test_print_page(self):
        if not (os.path.isfile(app.NODE) and os.path.isfile(app.KORDOC_CLI)):
            self.skipTest('node 또는 kordoc 이 없어 건너뜀')
        r = app.print_page({'path': self.src})
        self.assertEqual((r['title'], r['warnings']), ('문답조서', []))
        self.assertIn('<title>문답조서</title>', r['html'])
        self.assertIn('2099년 6월 3일입니다', r['html'])
        self.assertIn('lengthAdjust="spacingAndGlyphs"', r['html'])
        self.assertNotIn('lengthAdjust="spacing"', r['html'], '글자가 벌어지면 PDF 에서 낱말을 찾을 수 없다')
        self.assertIn('margin: 0', r['html'], '쪽 여백이 0 이 아니면 브라우저가 주소와 날짜를 종이에 찍는다')
        self.assertNotRegex(r['html'], r'<script|<b>|\son\w+=')


if __name__ == '__main__':
    unittest.main()
