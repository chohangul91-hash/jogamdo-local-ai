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


if __name__ == '__main__':
    unittest.main()
