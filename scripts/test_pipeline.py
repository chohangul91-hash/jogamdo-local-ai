#!/usr/bin/env python3
"""게이트형 파이프라인 서버 쪽 실패 경로 시험(표준 라이브러리만).

G1 원문 보존 정제: 같은 답변·금액·날짜가 여러 번 나오는 문답을 지우지 않고, 쪽번호·쪽 경계 머리말만 지우며,
지운 줄은 목록으로 돌려준다. (G0은 test_security.py UploadPrecheck, G7은 test_hwpx.py ControlChars,
G2~G6은 test_gates.mjs 가 맡는다.)

사용법: python3 -I scripts/test_pipeline.py
"""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
sys.dont_write_bytecode = True

import app  # noqa: E402


def qa_pages(n):
    """쪽마다 같은 머리말·쪽번호·같은 답변이 되풀이되는 문답조서."""
    pages = []
    for i in range(1, n + 1):
        pages.append('\n'.join([
            '○○센터 진술조서',
            '문 그 자리에 있었습니까?',
            '답 그렇습니다',
            '문 받은 돈은 얼마입니까?',
            '답 50,000원',
            '5/14',
            '- %d -' % i,
        ]))
    return '\x0c'.join(pages)


class RefineGate(unittest.TestCase):
    def test_answers_amounts_dates_kept(self):
        text = qa_pages(4)
        r = app.refine_record_text(text)
        out = r['text']
        self.assertEqual(out.count('답 그렇습니다'), 4)
        self.assertEqual(out.count('답 50,000원'), 4)
        self.assertEqual(out.count('5/14'), 4, '날짜만 있는 줄을 쪽번호로 오인해 지움')
        self.assertNotIn('- 3 -', out)
        self.assertEqual(text, qa_pages(4), '입력 원문이 바뀜')

    def test_edge_header_removed_and_listed(self):
        r = app.refine_record_text(qa_pages(4))
        self.assertNotIn('○○센터 진술조서', r['text'])
        kinds = {x['kind'] for x in r['removed']}
        self.assertTrue(kinds, r['removed'])
        self.assertTrue(any('진술조서' in x['text'] for x in r['removed']), r['removed'])
        self.assertGreater(r['removedLines'], 0)

    def test_no_page_breaks_no_repeat_removal(self):
        body = '\n'.join(['문 확인합니까?', '답 그렇습니다'] * 5)
        r = app.refine_record_text(body)
        self.assertEqual(r['text'].count('답 그렇습니다'), 5)

    def test_page_counter_fraction_removed(self):
        pages = ['본문 %d 내용입니다\n%d/3' % (i, i) for i in range(1, 4)]
        r = app.refine_record_text('\x0c'.join(pages))
        self.assertNotIn('2/3', r['text'])
        self.assertIn('본문 2 내용입니다', r['text'])

    def test_page_number_forms(self):
        pages = ['본문 %d쪽 내용입니다\n제 %d 쪽' % (i, i) for i in range(1, 4)]
        r = app.refine_record_text('\x0c'.join(pages))
        self.assertNotIn('제 2 쪽', r['text'])
        self.assertIn('본문 2쪽 내용입니다', r['text'])

    def test_short_denial_lines_preserved(self):
        for phrase in ('기억나지 않습니다.', '그런 적 없음', '사실이 아닙니다.', '부인합니다.', '인정합니다.'):
            pages = ['본문 %d\n%s' % (i, phrase) for i in range(1, 5)]
            r = app.refine_record_text('\x0c'.join(pages))
            self.assertEqual(r['text'].count(phrase), 4, phrase)

    def test_redact_rules_boundaries_and_formats(self):
        import redact
        # 1) 전화번호·주민번호 숫자 경계(더 긴 숫자 내부 오탐 방지) + 외국인/2000년대 성별번호 5~8
        self.assertEqual(redact.name_leak('문서_901012345678', []), '')
        self.assertEqual(redact.name_leak('문서_99010123456789', []), '')
        self.assertEqual(redact.name_leak('문서_010-1234-5678', []), '010-1234-5678')
        self.assertEqual(redact.name_leak('문서_990101-5123456', []), '990101-5123456')
        # 2) 하이픈 없는 13자리 주민번호(유효 생년월일만 탐지, 무효 날짜 배제)
        self.assertEqual(redact.name_leak('문서_9005151234567', []), '9005151234567')
        self.assertEqual(redact.name_leak('문서_9013451234567', []), '')
        # 3) 라벨 있는 하이픈 없는 계좌번호 탐지
        matched = []
        for kind, pat in redact.RULES:
            if kind == '계좌번호':
                for m in __import__('re').finditer(pat, '계좌번호: 110123456789 입금'):
                    matched.append(m.group(1) if m.lastindex else m.group(0))
        self.assertIn('110123456789', matched)


if __name__ == '__main__':
    unittest.main()
