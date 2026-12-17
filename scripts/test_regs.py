#!/usr/bin/env python3
"""규정 보관함의 인용 조문 확인(server/regs.py verify) 시험. 사용법(저장소 루트): python3 -I -B scripts/test_regs.py
규정은 모두 지어낸 것이고, 사용자의 규정 보관함(data/regs)은 읽지 않는다."""
import os
import sys
import tempfile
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


class SkillsAnnexVerify(unittest.TestCase):
    """동봉 스킬 조문 검증(server/skills.py verify_regs)의 규정별 별표 스코프 및 외부 법령 제외 시험."""

    REGS = [
        {
            'name': '징계규정',
            'articles': [{'no': '제1조', 'title': '목적', 'text': '제1조(목적) 징계 기준은 [별표 1]과 같다.'}],
        },
        {
            'name': '복무규정',
            'articles': [{'no': '제1조', 'title': '목적', 'text': '제1조(목적) 직원은 성실히 근무한다.'}],
        },
    ]

    def test_cross_reg_annex_is_flagged_per_regulation(self):
        import skills
        res = skills.verify_regs('복무규정 별표 1에 따라 조치한다.', self.REGS)
        self.assertTrue(any('복무규정' in p and '별표 1' in p for p in res['problems']), res)
        ok = skills.verify_regs('징계규정 별표 1에 따라 조치한다.', self.REGS)
        self.assertFalse(any('별표' in p for p in ok['problems']), ok)

    def test_external_law_and_same_law_annex_not_false_warned(self):
        import skills
        res = skills.verify_regs('근로기준법 [별표 5] 및 근로기준법 제76조의2, 같은 법 별표 3을 참고한다.', self.REGS)
        self.assertEqual([p for p in res['problems'] if '별표' in p], [], res)

    def test_unbound_and_chained_missing_annex(self):
        import skills
        solo = skills.verify_regs('관련 기준 별표 9에 해당한다.', self.REGS)
        self.assertTrue(any('별표 9' in p for p in solo['problems']), solo)
        chained = skills.verify_regs('징계규정 별표 1, 별표 9에 따른다.', self.REGS)
        annex_warns = [p for p in chained['problems'] if '별표' in p]
        self.assertTrue(any('징계규정' in p and '별표 9' in p and '별표 1' not in p for p in annex_warns), annex_warns)


    def test_long_gap_and_backref_after_external_law(self):
        import skills
        long_gap = skills.verify_regs(
            '징계규정 제1조에서 정한 직무상 비위행위 및 복무 위반의 징계 양정 기준에 관한 별표 9에 따라 조치한다.',
            self.REGS,
        )
        self.assertTrue(
            any('징계규정' in p and '별표 9' in p for p in long_gap['problems']),
            long_gap,
        )
        after_ext = skills.verify_regs(
            '징계규정 제1조와 근로기준법 제76조의2를 검토한 결과, 같은 규정 별표 9에 해당한다.',
            self.REGS,
        )
        self.assertTrue(
            any('징계규정' in p and '별표 9' in p for p in after_ext['problems']),
            after_ext,
        )

    def test_unregistered_internal_rules_annex_not_false_warned(self):
        import skills
        res = skills.verify_regs('사내 취업규칙 별표 2 및 인사지침 별표 4를 참고한다.', self.REGS)
        self.assertEqual([p for p in res['problems'] if '별표' in p], [], res)

    def test_same_law_after_registered_reg_stays_external_and_explicit_cross_reg_warn(self):
        import skills
        ext_backref = skills.verify_regs(
            '징계규정 제1조와 근로기준법 제76조의2를 검토한 결과, 같은 법 별표 9를 참고한다.',
            self.REGS,
        )
        self.assertEqual([p for p in ext_backref['problems'] if '별표 9' in p], [], ext_backref)

        two_regs = [
            {'name': '징계규정', 'articles': [
                {'no': '제1조', 'title': '목적', 'text': '제1조(목적) 목적이다.'},
                {'no': '제5조', 'title': '사유', 'text': '제5조(사유) ① 징계 기준은 [별표 1]과 같다.'},
            ]},
            {'name': '복무규정', 'articles': [
                {'no': '제1조', 'title': '목적', 'text': '제1조(목적) 복무 규정이다.'},
            ]},
        ]
        explicit = skills.verify_regs('「징계규정」 제5조 및 「복무규정」 제5조에 따른다.', two_regs)
        self.assertTrue(any('복무규정' in p and '제5조' in p for p in explicit['problems']), explicit)
        bare = skills.verify_regs('제5조에 따라 처리한다.', two_regs)
        self.assertFalse(any('복무규정' in p and '제5조' in p for p in bare['problems']), bare)

    def test_modifier_joined_annex_in_regs_verify(self):
        with tempfile.TemporaryDirectory() as td:
            orig_dir, orig_idx = regs.DIR, regs.INDEX
            try:
                regs.DIR, regs.INDEX = td, os.path.join(td, 'index.json')
                regs.add('가상복무규정', '2025-01-01', '가상복무규정.txt',
                         '제1조(목적) 목적이다.\n제5조(징계사유) ① 품위를 유지한다.\n[별표 1] 기준\n1. 감봉\n')
                res = regs.verify('「가상복무규정」 제5조 제1항에 따른 별표 9의 기준을 적용한다.')
                self.assertTrue(any(c['no'] == '별표9' and c['found'] is False and '별표' in (c.get('why') or '') for c in res), res)
                ext = regs.verify('「근로기준법」 제5조 제1항에 따른 별표 9를 참고한다.')
                self.assertFalse(any(c['found'] is False for c in ext), ext)
            finally:
                regs.DIR, regs.INDEX = orig_dir, orig_idx


if __name__ == '__main__':
    unittest.main()
