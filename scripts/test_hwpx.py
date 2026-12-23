#!/usr/bin/env python3
"""HWPX 작성기·양식함 회귀 시험(표준 라이브러리 unittest). 산출물은 모두 tempfile.mkdtemp() 아래에만 만든다.
실행: PYTHONDONTWRITEBYTECODE=1 python3 -I scripts/test_hwpx.py  (저장소 루트에서)"""
import os
import shutil
import sys
import tempfile
import time
import unittest
import zipfile
import xml.etree.ElementTree as ET

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
import hwpx  # noqa: E402
import templates_mgr as tm  # noqa: E402

TPL = os.path.join(ROOT, 'templates')
BAD = '회의\x0c자료\x00입니다\x0b끝\x1f￾￿\ud800말'  # 제어문자·U+FFFE/FFFF·짝 없는 서로게이트
ILLEGAL = '\x00\x0b\x0c\x1f￾￿'


def tpl_bytes(name):
    with open(os.path.join(TPL, name + '.hwpx'), 'rb') as f:
        return f.read()


def section_text(path):
    """산출 hwpx 를 zip 으로 열고 모든 XML 부분이 파싱되는지 확인한 뒤 본문 글자를 이어 돌려준다"""
    out = []
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None
        for n in z.namelist():
            if n.lower().endswith(('.xml', '.hpf', '.rdf')):
                root = ET.fromstring(z.read(n))
                if n.startswith('Contents/section'):
                    out.append(''.join(root.itertext()))
    return ''.join(out)


def rd(path):
    with open(path, 'rb') as f:
        return f.read()


def mutate_template(src_name, section_fn):
    """번들 양식의 section0.xml 만 바꾼 zip 바이트를 돌려준다"""
    import io
    buf = io.BytesIO()
    with zipfile.ZipFile(os.path.join(TPL, src_name + '.hwpx')) as zi, zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zo:
        for i in zi.infolist():
            d = zi.read(i.filename)
            if i.filename == 'Contents/section0.xml':
                d = section_fn(d.decode('utf-8')).encode('utf-8')
            zo.writestr(i.filename, d)
    return buf.getvalue()


class TmpCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='test-hwpx-')
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def out(self, name='o.hwpx'):
        return os.path.join(self.tmp, name)


class ControlChars(TmpCase):
    def check(self, path):
        t = section_text(path)  # XML 파싱 실패 시 여기서 예외
        self.assertIn('자료입니다', t)
        self.assertIn('끝', t)
        self.assertIn('�', t)  # 서로게이트 → U+FFFD
        for ch in ILLEGAL:
            self.assertNotIn(ch, t)
        leftovers = [f for f in os.listdir(os.path.dirname(path)) if f.endswith('.tmp')]
        self.assertEqual(leftovers, [])

    def test_qa(self):
        for kind in ('qa_reporter', 'qa_respondent', 'qa_written'):
            o = self.out(kind + '.hwpx')
            hwpx.fill_qa(kind, '문 1. 그날은?\n답 : ' + BAD, {'caseNo': '1234' + BAD, 'caseName': '가상체육회', 'person': BAD}, o)  # 표지 자리표시 검사 때문에 가상 사건명을 넣는다
            self.check(o)

    def test_report(self):
        for kind in ('report', 'precheck'):
            slots = {k: BAD for k in hwpx.REPORT_SLOTS.get(kind, {})}
            slots['overview'] = '사건번호: 12345678\n사건명: ' + BAD
            o = self.out(kind + '.hwpx')
            hwpx.fill_report(kind, slots, {'caseName': BAD}, o)
            self.check(o)

    def test_record_lists(self):
        rows = [['1', BAD, BAD, '2024. 1. 1.', '3']]
        o = self.out('rl.hwpx')
        hwpx.fill_record_list(rows, {'caseNo': '12345678', 'investigator': BAD}, o)
        self.check(o)
        o = self.out('rl35.hwpx')
        hwpx.fill_record_list_35(rows, {'caseNo': '12345678', 'investigator': BAD}, o)
        self.check(o)

    def test_reason_plain(self):
        o = self.out('reason.hwpx')
        hwpx.fill_reason('1. 이유\n' + BAD, {'caseNo': '12345678', 'caseName': BAD}, o)
        self.check(o)
        o = self.out('plain.hwpx')
        hwpx.fill_plain('제목' + BAD, BAD, {'caseNo': '12345678'}, o)
        self.check(o)

    def test_cover(self):
        data = {'caseNo': '12345678', 'caseName': BAD, 'reporter': BAD, 'respondent': BAD, 'note': BAD}
        o = self.out('cover.hwpx')
        hwpx.fill_case_cover(data, o)
        self.check(o)
        o = self.out('cover_rl.hwpx')
        hwpx.fill_case_cover_and_record_list(data, [['1', BAD, BAD, '2024. 1. 1.', '3']], {'caseNo': '12345678'}, o)
        self.check(o)

    def test_sanitize(self):
        self.assertEqual(hwpx.sanitize_text('a\tb\nc\rd'), 'a\tb\nc\rd')
        self.assertEqual(hwpx.sanitize_text('a\x0cb\x0bc'), 'a b c')
        self.assertEqual(hwpx.sanitize_text('a\x00￾￿b'), 'ab')
        self.assertEqual(hwpx.sanitize_text('x\ud800y'), 'x�y')
        self.assertEqual(hwpx.sanitize_text('한글😀'), '한글😀')

    def test_failed_save_leaves_nothing(self):
        d = hwpx.Doc(os.path.join(TPL, 'reason.hwpx'))
        d.x = d.x.replace('</hp:p>', '<<', 1)  # 일부러 깨뜨림
        o = self.out('broken.hwpx')
        with self.assertRaises(hwpx.FillError):
            d.save(o)
        self.assertEqual(os.listdir(self.tmp), [])

    def test_failed_save_keeps_existing(self):
        o = self.out('keep.hwpx')
        hwpx.fill_plain('가', '나', {}, o)
        before = rd(o)
        d = hwpx.Doc(os.path.join(TPL, 'reason.hwpx'))
        d.x = d.x.replace('</hp:p>', '<<', 1)
        with self.assertRaises(hwpx.FillError):
            d.save(o)
        self.assertEqual(rd(o), before)


class PreviewAndCover(TmpCase):
    META = {'caseNo': '20990001', 'caseName': '가상체육회'}
    QA = '문 1. 가상 질문입니다. 확인해 주세요.\n답 : 가상 답변입니다.'

    def test_prvtext_filled(self):
        for kind in ('qa_reporter', 'qa_respondent', 'qa_written'):
            o = self.out(kind + '.hwpx')
            hwpx.fill_qa(kind, hwpx.qa_for_form(self.QA), self.META, o)
            with zipfile.ZipFile(o) as z:
                prv = z.read('Preview/PrvText.txt').decode('utf-8')
            self.assertTrue(prv)
            self.assertIn('가상 질문입니다', prv)
            self.assertIn('\r\n', prv)
            self.assertLessEqual(len(prv), 1024)
            self.assertNotIn('00000000', prv)

    def test_prvtext_cut_at_1024(self):
        o = self.out('long.hwpx')
        long_qa = '\n'.join('문 가상 질문 %d번입니다.' % i for i in range(300))
        hwpx.fill_qa('qa_reporter', long_qa, self.META, o)
        with zipfile.ZipFile(o) as z:
            self.assertEqual(len(z.read('Preview/PrvText.txt').decode('utf-8')), 1024)

    def test_missing_meta_rejected(self):
        for meta in ({}, {'caseNo': '20990001'}, {'caseName': '가상체육회'}):
            o = self.out('x.hwpx')
            with self.assertRaises(hwpx.FillError) as cm:
                hwpx.fill_qa('qa_reporter', hwpx.qa_for_form(self.QA), meta, o)
            self.assertIn('사건번호·사건명이 비어 있어요', str(cm.exception))
            self.assertFalse(os.path.exists(o))

    def test_filled_has_no_placeholder(self):
        o = self.out('ok.hwpx')
        hwpx.fill_qa('qa_respondent', hwpx.qa_for_form(self.QA), self.META, o)
        t = section_text(o)
        self.assertIn('20990001', t)
        self.assertIn('가상체육회 사건', t)
        self.assertNotIn('00000000', t)
        self.assertNotIn('○○○ 사건', t)
        with zipfile.ZipFile(o) as z:
            self.assertNotIn('linesegarray', z.read('Contents/section0.xml').decode('utf-8'))

    def test_report_and_reason_checked(self):
        slots = {k: '가상 내용' for k in hwpx.REPORT_SLOTS['report']}
        with self.assertRaises(hwpx.FillError):
            hwpx.fill_report('report', slots, {}, self.out('r.hwpx'))
        with self.assertRaises(hwpx.FillError):
            hwpx.fill_reason('1. 가상 이유', {}, self.out('s.hwpx'))
        hwpx.fill_report('report', slots, self.META, self.out('r2.hwpx'))
        hwpx.fill_reason('1. 가상 이유', self.META, self.out('s2.hwpx'))

    def test_kordoc_validate(self):
        node = shutil.which('node')
        cli = os.path.join(ROOT, 'mcp', 'node_modules', 'kordoc', 'dist', 'cli.js')
        if not (node and os.path.isfile(cli)):
            self.skipTest('node 또는 kordoc 이 없어 건너뜀')
        import subprocess
        o = self.out('v.hwpx')
        hwpx.fill_qa('qa_reporter', hwpx.qa_for_form(self.QA), self.META, o)
        r = subprocess.run([node, cli, 'validate', o], capture_output=True, timeout=30, env=dict(os.environ, KORDOC_OFFLINE='1'))
        self.assertEqual(r.returncode, 0, r.stderr.decode('utf-8', 'replace'))


class CustomStore(TmpCase):
    def setUp(self):
        super().setUp()
        self.orig = tm.CUSTOM_DIR
        tm.CUSTOM_DIR = os.path.join(self.tmp, 'custom')
        self.addCleanup(setattr, tm, 'CUSTOM_DIR', self.orig)

    def test_normal_register_and_fill(self):
        m = tm.register_template('report', 'report.hwpx', tpl_bytes('report'))
        self.assertEqual(m['kind'], 'report')
        self.assertTrue(tm.has_custom('report'))
        o = self.out('f.hwpx')
        tm.fill_custom('report', '1. 본문\n' + BAD, {'caseNo': '12345678'}, o)
        t = section_text(o)
        self.assertIn('자료입니다', t)
        for ch in ILLEGAL:
            self.assertNotIn(ch, t)

    def test_all_bundled_register(self):
        for kind, _ in tm.KINDS:
            tm.register_template(kind, kind + '.hwpx', tpl_bytes(kind))

    def test_malformed_rejected_old_kept(self):
        tm.register_template('report', 'report.hwpx', tpl_bytes('report'))
        hp, mp = tm._hwpx_path('report'), tm._map_path('report')
        h0, m0 = rd(hp), rd(mp)
        bad = mutate_template('report', lambda x: x.replace('</hp:p>', '<', 3))
        with self.assertRaises(ValueError) as cm:
            tm.register_template('report', 'bad.hwpx', bad)
        self.assertIn('XML', str(cm.exception))
        self.assertEqual(rd(hp), h0)
        self.assertEqual(rd(mp), m0)
        self.assertEqual([f for f in os.listdir(tm.CUSTOM_DIR) if f.endswith('.tmp')], [])

    def test_not_zip_rejected(self):
        tm.register_template('report', 'report.hwpx', tpl_bytes('report'))
        h0 = rd(tm._hwpx_path('report'))
        with self.assertRaises(ValueError):
            tm.register_template('report', 'x.hwpx', b'not a zip at all')
        self.assertEqual(rd(tm._hwpx_path('report')), h0)

    def test_zero_paragraph_rejected(self):
        import re
        empty = mutate_template('report', lambda x: re.sub(r'<hp:p\b.*</hp:p>', '', x, flags=re.S))
        with self.assertRaises(ValueError) as cm:
            tm.register_template('report', 'empty.hwpx', empty)
        self.assertIn('문단', str(cm.exception))
        self.assertFalse(tm.has_custom('report'))

    def test_zip_bomb_rejected_fast(self):
        try:
            import resource
        except ImportError:  # 윈도우에는 resource 모듈이 없어 메모리 측정만 건너뛴다
            resource = None
        bomb = os.path.join(self.tmp, 'bomb.hwpx')
        with zipfile.ZipFile(bomb, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('mimetype', 'application/hwp+zip')
            with z.open('Contents/section0.xml', 'w', force_zip64=True) as w:  # 조각씩 써서 시험 자체의 메모리를 아낀다
                chunk = b'0' * (1024 * 1024)
                for _ in range(200):
                    w.write(chunk)
        self.assertLess(os.path.getsize(bomb), 2 * 1024 * 1024)
        data = rd(bomb)

        def rss():  # 최대 상주 메모리(macOS 는 바이트, 리눅스는 KB, 윈도우는 측정 불가)
            if resource is None:
                return 0
            v = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            return v if sys.platform == 'darwin' else v * 1024
        before, t0 = rss(), time.time()
        with self.assertRaises(ValueError) as cm:
            tm.register_template('report', 'bomb.hwpx', data)
        self.assertLess(time.time() - t0, 2.0)
        self.assertLess(rss() - before, 50 * 1024 * 1024)
        self.assertIn('MB', str(cm.exception))
        with self.assertRaises(hwpx.FillError):
            hwpx.Doc(bomb)
        self.assertFalse(tm.has_custom('report'))

    def test_ratio_and_total_limits(self):
        p = os.path.join(self.tmp, 'ratio.hwpx')  # 항목 하나는 상한 아래라도 압축률이 비정상
        with zipfile.ZipFile(p, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('a.xml', b'0' * (20 * 1024 * 1024))
        with self.assertRaises(hwpx.FillError):
            hwpx.open_package(p)
        p = os.path.join(self.tmp, 'total.hwpx')  # 항목 여러 개의 합계가 상한 초과
        import random
        rnd = random.Random(1)
        with zipfile.ZipFile(p, 'w', zipfile.ZIP_STORED) as z:
            for i in range(3):
                z.writestr('m%d.bin' % i, rnd.randbytes(25 * 1024 * 1024))
        with self.assertRaises(hwpx.FillError):
            hwpx.open_package(p)


def cell(r, c, text):
    return {'row': r, 'col': c, 'text': text}


class NumberedBody(unittest.TestCase):
    def test_numbered_sentence_is_body_with_note(self):
        """진술요지의 "1) ~라고 진술하였다. [자료]"는 소제목이 아니라 본문이고, 자료 이름은 각주가 된다"""
        out = os.path.join(tempfile.mkdtemp(), 'a.hwpx')
        hwpx.fill_report('report', {'statements': '가. 신고인 (나신고)\n1) 신고인은 소리를 들었다고 진술하였다. [신고인 문답조서]\n신고인은 모른다고 진술하였다.'},
                         {'caseNo': '20990001', 'caseName': '가상 사건'}, out, ['신고인 문답조서.txt'])
        with zipfile.ZipFile(out) as z:
            root = ET.fromstring(z.read('Contents/section0.xml'))
        look = {}
        for p in root.iter():
            if p.tag.endswith('}p'):
                text = ''.join(p.itertext())
                for key in ('가. 신고인 (나신고)', '1) 신고인은 소리를', '신고인은 모른다고'):
                    if text.strip().startswith(key):
                        look[key] = (p.get('paraPrIDRef'), any(x.tag.endswith('}footNote') for x in p.iter()), len(text) - len(text.lstrip()))
        head, item, plain = (look[k] for k in ('가. 신고인 (나신고)', '1) 신고인은 소리를', '신고인은 모른다고'))
        self.assertNotEqual(head[0], item[0])
        self.assertEqual(item[0], plain[0])
        self.assertTrue(item[1])
        self.assertEqual(item[2], plain[2] + 2)


class HeuristicMap(unittest.TestCase):
    def fields(self, tables):
        info = {'tables': [{'index': i, 'cells': cs} for i, cs in enumerate(tables)], 'paras': []}
        m = tm._heuristic_map('report', info)
        return {(c['field']): (c['table'], c['row'], c['col']) for c in m['meta_cells']}

    def test_label_next_to_label(self):
        # [사건번호][사건명][ ] → 사건번호 오른쪽은 라벨이라 쓰지 않고, 사건명은 빈칸에 매핑
        f = self.fields([[cell(0, 0, '사건번호'), cell(0, 1, '사건명'), cell(0, 2, '')]])
        self.assertNotIn('caseNo', f)
        self.assertEqual(f['caseName'], (0, 0, 2))
        for v in f.values():
            self.assertNotEqual(v, (0, 0, 1))

    def test_duplicate_labels_prefer_empty(self):
        t0 = [cell(0, 0, '사건번호'), cell(0, 1, '2020-0001')]  # 값 있는 칸(덮으면 안 됨)
        t1 = [cell(0, 0, '사건번호'), cell(0, 1, '')]
        f = self.fields([t0, t1])
        self.assertEqual(f['caseNo'], (1, 0, 1))

    def test_filled_only_not_mapped(self):
        f = self.fields([[cell(0, 0, '사건명'), cell(0, 1, '기존 사건')]])
        self.assertNotIn('caseName', f)

    def test_placeholder_and_normal(self):
        f = self.fields([[cell(0, 0, '사건번호'), cell(0, 1, '00000000'),
                          cell(1, 0, '작성일'), cell(1, 1, '20  년  월  일'),
                          cell(2, 0, '성명'), cell(2, 1, '')]])
        self.assertEqual(f['caseNo'], (0, 0, 1))
        self.assertEqual(f['date'], (0, 1, 1))
        self.assertEqual(f['person'], (0, 2, 1))

    def test_two_fields_never_share_cell(self):
        f = self.fields([[cell(0, 0, '작성자 성명'), cell(0, 1, '')]])
        self.assertEqual(len(set(f.values())), len(f))


if __name__ == '__main__':
    unittest.main(verbosity=2)
