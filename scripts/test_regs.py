#!/usr/bin/env python3
"""규정 보관함의 인용 조문 확인(server/regs.py verify) 시험. 사용법(저장소 루트): python3 -I -B scripts/test_regs.py
규정은 모두 지어낸 것이고, 사용자의 규정 보관함(data/regs)은 읽지 않는다."""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
import regs  # noqa: E402

with open(os.path.join(ROOT, 'samples', '가상규정', '가상_조사감사규정.txt'), encoding='utf-8') as f:
    SAMPLE = f.read()
REGS = [('a', '가상 조사감사규정', SAMPLE),
        ('b', '가상 개정규정', '제1조(목적) 시험용이다.\n제2조 삭제 <2025. 1. 1.>\n제3조(삭제) 삭제 <2025. 1. 1.>\n제4조(삭제 요청) 자료의 삭제를 요청할 수 있다.\n제30조(휴가) 휴가는 15일로 한다.')]


def check(text):
    return [(c['no'], c['found'], c.get('why')) for c in regs.verify(text)]


class Verify(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        arts = [({'id': i, 'name': n, 'date': '2026-01-01'}, a) for i, n, t in REGS for a in regs.split_articles(t)]
        cls.real, regs.articles = regs.articles, lambda: arts

    @classmethod
    def tearDownClass(cls):
        regs.articles = cls.real

    def test_other_law_is_not_confirmed(self):
        for t in ('형법 제30조에 따라', '가상진흥법 제24조를 위반', '체육회 정관 제23조를 위반', '「윤리위원회 규정」 제23조', '제30조에 따라'):
            self.assertEqual([c[1] for c in check(t)], [None], t)

    def test_named(self):
        for t in ('「가상 조사감사규정」 제24조 제2항', '「가상 조사감사규정」 (2026-01-01 시행) 제24조', '가상 조사감사규정 제24조', '조사감사규정 제24조'):
            self.assertEqual(check(t), [('제24조', True, None)], t)
        self.assertEqual([c[1] for c in check('「가상 조사감사규정」 제23조 및 제24조, 같은 규정 제30조')], [True, True, True])

    def test_returns_text_of_the_named_regulation_only(self):
        got = regs.verify('「가상 개정규정」 제30조')[0]['articles']
        self.assertEqual([a['reg'] for a in got], ['가상 개정규정'])
        self.assertIn('휴가는 15일', got[0]['text'])

    def test_missing_and_deleted(self):
        self.assertEqual(check('「가상 조사감사규정」 제99조'), [('제99조', False, '등록 규정에 없는 조문')])
        for n in ('제2조', '제3조'):
            self.assertEqual(check('「가상 개정규정」 ' + n), [(n, False, '삭제된 조문')])
        self.assertEqual(check('「가상 개정규정」 제4조'), [('제4조', True, None)])

    def test_search_still_finds_named_cites(self):
        rs = list({r['id']: r for r, _ in regs.articles()}.values())
        self.assertEqual([([r['id'] for r in hit], no) for hit, no in regs.named_cites('「가상 조사감사규정」 제23조 제1항 및 제24조. 형법 제30조. 제30조.', rs)], [(['a'], '제23조'), (['a'], '제24조')])

    def test_bracketed_deleted_articles(self):
        for body in ('[삭제 2024. 3. 1.]', '(삭제 2023. 5. 1.)', '〈삭제 2022. 1. 1.〉', '<삭제>'):
            self.assertTrue(regs._DEAD.match(body), body)


if __name__ == '__main__':
    unittest.main()
