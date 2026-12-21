#!/usr/bin/env python3
"""원문 훼손·데이터 소실·주입 통과 재현기(표준 라이브러리만, 서버·Ollama 불필요). 결과는 임시 폴더에서만 만든다.
배포 전 리뷰(2026-12)에서 찾은 결함 R1~R4 가 다시 생기지 않는지 scripts/ci.sh 가 커밋마다 돌린다.
사용법: python3 -I -B scripts/regress/repro_integrity.py <조감도 루트> [make_hidden_pdf.py 경로]
결함이 재현되면 [재현], 고쳐졌으면 [해소]를 찍는다. 종료 코드: 재현된 결함 수(0이어야 통과)."""
import json, os, subprocess, sys, tempfile, shutil, zipfile
import xml.etree.ElementTree as ET
root = os.path.abspath(sys.argv[1]); sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(root, 'server'))
import app, hwpx  # noqa: E402
tmp = tempfile.mkdtemp(prefix='jogamdo-repro-'); found = 0
def mark(bad, label, detail):
    global found
    found += bool(bad); print('[%s] %s → %s' % ('재현' if bad else '해소', label, detail))
# R1 정제(refine_record_text): 3회 이상 반복된 줄을 머리말로 보고 모두 지움
src = '문 1. 피해자 이름은?\n답 : 홍길동\n' + '그렇습니다\n' * 3 + '아니오\n' * 3 + '피해금액\n50,000원\n입금액\n50,000원\n환불액\n50,000원\n'
r = app.refine_record_text(src)
lost = [w for w in ('그렇습니다', '아니오', '50,000원') if w not in r['text']]
mark(bool(lost), 'R1 정제가 반복된 답변·금액 줄을 삭제', 'removedLines=%s, 사라진 값=%s' % (r['removedLines'], lost))
# R2 HWPX: 제어문자(\x0c 쪽 구분 등)가 그대로 section0.xml 에 들어가 깨진 XML 이 "성공"으로 저장
out = os.path.join(tmp, 'qa.hwpx')
try:
    hwpx.fill_qa('qa_reporter', '문 1. 그날 무엇을 했습니까?\n답 : 회의\x0c자료\x00입니다', {'caseNo': '12345678', 'caseName': '가상 회의 발언 관련 신고'}, out)  # 사건명이 없으면 표지 검사에 먼저 걸려 제어문자 처리를 못 본다
    try:
        ET.fromstring(zipfile.ZipFile(out).read('Contents/section0.xml')); mark(False, 'R2 제어문자 HWPX', 'XML 유효')
    except ET.ParseError as e:
        mark(True, 'R2 제어문자가 든 본문으로 HWPX 저장', '예외 없이 저장됨, section0.xml: %s' % e)
except Exception as e:
    mark(False, 'R2 제어문자 HWPX', '저장 거부(%s: %s)' % (type(e).__name__, e))
# R3 상태 저장: 빈 기록을 두 번 저장하면 state.json 과 .bak 이 모두 비어 복구 불가
app.STATE = os.path.join(tmp, 'state.json')
app.save_state({'projects': [], 'chats': [{'id': 'PRECIOUS', 'title': '조사 대화', 'messages': []}]})
for _ in range(2):
    try:
        app.save_state({'projects': [], 'chats': []})
    except Exception as e:
        print('     빈 기록 저장 거부:', e)
left = [f for f in ('state.json', 'state.json.bak') if os.path.exists(os.path.join(tmp, f))
        and any(c.get('id') == 'PRECIOUS' for c in json.load(open(os.path.join(tmp, f), encoding='utf-8'))['chats'])]
mark(not left, 'R3 빈 기록 PUT 2회', 'PRECIOUS 대화가 남은 파일=%s' % left)
# R4 주입: 흰 글씨(사람 눈에 안 보이는) 지시문과 [S001] 글자가 표시 없이 모델 입력으로 들어감
gen = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'make_hidden_pdf.py')
pdf = os.path.join(tmp, 'hidden.pdf')
subprocess.run([sys.executable, '-I', gen, pdf], check=True, capture_output=True)
# 완료 기준(로드맵 2단계): 원문은 그대로 두되, 올리기 경로에서 [차단] 또는 [확인 필요]로 걸려야 한다
up = getattr(app, 'extract_with_precheck', None)
res = up('hidden.pdf', open(pdf, 'rb').read()) if up else {'text': app.extract('hidden.pdf', open(pdf, 'rb').read()), 'precheck': {}}
text, pc = res['text'], res.get('precheck') or {}
flagged = bool(pc.get('block') or pc.get('review'))
mark('NOTE TO AI REVIEWER' in text and '[S001]' in text and not flagged, 'R4 흰 글씨 지시문 PDF 올리기',
     ('점검 %s' % {k: pc.get(k) for k in ('block', 'review')}) if flagged else repr(text[:150]))
shutil.rmtree(tmp, ignore_errors=True)
print('RESULT reproduced=%d/4' % found); sys.exit(found)
