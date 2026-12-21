#!/usr/bin/env python3
"""스캔 문자 인식(OCR) 결과 정제(app.clean_ocr_text) 회귀 시험. 표준 라이브러리만, 시험 글은 모두 지어낸 것.
실행: python3 -I -B scripts/test_ocr_clean.py"""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
sys.dont_write_bytecode = True

import app  # noqa: E402  (임포트하면서 offline_guard 가 켜진다)

C = app.clean_ocr_text


class JoinSplitWords(unittest.TestCase):
    def test_examples(self):
        self.assertEqual(C('가방을 넣었 습니다.'), '가방을 넣었습니다.')
        self.assertEqual(C('옷을 입혔습 니다.'), '옷을 입혔습니다.')
        self.assertEqual(C('문 밖으 로 나갔다'), '문 밖으로 나갔다')

    def test_newline_and_tab(self):
        self.assertEqual(C('가방을 넣었\n습니다.'), '가방을 넣었습니다.')
        self.assertEqual(C('가방을 넣었 \n  습니다.'), '가방을 넣었습니다.')
        self.assertEqual(C('밖으\t로 나갔다'), '밖으로 나갔다')

    def test_newline_with_position_tag(self):
        # 위치 형식 글: 다음 줄 앞의 [왼쪽] 표시는 붙이면서 버린다
        self.assertEqual(C('[왼쪽] 가방을 넣었\n[왼쪽] 습니다.\n[오른쪽] 네'), '[왼쪽] 가방을 넣었습니다.\n[오른쪽] 네')
        self.assertEqual(C('[왼쪽] 첫 줄\n[오른쪽] 둘째 줄'), '[왼쪽] 첫 줄\n[오른쪽] 둘째 줄')

    def test_da(self):
        self.assertEqual(C('그렇게 했 다.'), '그렇게 했다.')
        self.assertEqual(C('사실이 아니었 다'), '사실이 아니었다')

    def test_other_pieces(self):
        self.assertEqual(C('선수에게 말했 습니까?'), '선수에게 말했습니까?')
        self.assertEqual(C('협회 에서 보냈다'), '협회에서 보냈다')
        self.assertEqual(C('사무국 께서 확인했다'), '사무국께서 확인했다')

    def test_must_not_join(self):
        for s in ('금 은 동', '이 사건은 처음이다', '1만 원', '그 다음 날', '문 앞에서 기다렸다',
                  '3 으로 나눈다', 'A 는 B', '결과는 아래와 같다', '그 일이 있었다 다음',
                  '메달 은 없다', '선수 의 이름', '두 사람 이 만났다', '여기 도 마찬가지', '백 만 원',
                  '확인했 다음에 말했다', '밖으로 나갔다', '넣었습니다. 그리고 갔다'):
            self.assertEqual(C(s), s, s)

    def test_digital_sentence_untouched(self):
        s = '피신고인은 2024. 3. 5. 대회장에서 심판에게 항의했고, 이후 사무국에 서면으로 사과문을 제출했습니다.'
        self.assertEqual(C(s), s)


class JunkAndDitto(unittest.TestCase):
    def test_junk_removed(self):
        self.assertEqual(C('가방\ufffd을 넣\ufeff었다\x00\x0c\ue001.'), '가방을 넣었다.')
        self.assertEqual(C('줄\n바꿈\t탭'), '줄\n바꿈\t탭')  # 줄바꿈·탭·캐리지리턴은 지우지 않는다
        self.assertEqual(C('가\r\n나'), '가\r\n나')

    def test_ditto_to_quote(self):
        self.assertEqual(C('〃안녕하세요〃 라고 말했다'), '"안녕하세요" 라고 말했다')
        self.assertEqual(C('말했다〃'), '말했다"')

    def test_ditto_kept_alone(self):
        self.assertEqual(C('성명  〃  〃'), '성명  〃  〃')
        self.assertEqual(C('〃'), '〃')
        self.assertEqual(C('위 〃\n〃'), '위 〃\n〃')

    def test_empty(self):
        self.assertEqual(C(''), '')
        self.assertIsNone(C(None))


if __name__ == '__main__':
    unittest.main(verbosity=2)
