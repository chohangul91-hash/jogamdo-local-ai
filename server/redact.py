# 사건기록 PDF 개인정보 가리기: 쪽 이미지·문자 인식(pdfredact scan) → 개인정보 후보 찾기(규칙 + 로컬 AI) →
# 조사관이 목록 확인 → 검은 상자를 그린 새 PDF(pdfredact apply). 원본·중간 파일은 모두 SSD 안에만 둔다.
import datetime
import json
import os
import re
import shutil
import subprocess
import threading
import time
import unicodedata
import urllib.request
import uuid

from regs import _replace_retry

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WIN = os.name == 'nt'
TOOL = os.path.join(BASE, 'server', 'pdfredact')  # macOS
WINTOOL = ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
           os.path.join(BASE, 'server', 'winredact.ps1')]  # 윈도우
JOBS = os.path.join(BASE, 'data', 'redact')
OLLAMA = 'http://127.0.0.1:11434/api/chat'
PREFERRED = ['gemma4:26b-a4b-it-qat', 'gemma4:12b-it-qat', 'qwen3.5:9b', 'qwen3:14b', 'qwen3:8b']  # 설치된 것 중 앞쪽을 쓴다
_model = None


def model():
    global _model
    if not _model:
        try:
            with urllib.request.urlopen(OLLAMA.replace('/api/chat', '/api/tags'), timeout=5) as r:
                have = [m['name'] for m in json.load(r).get('models', [])]
            _model = next((m for m in PREFERRED if m in have), None) or next((m for m in have if '-vl' not in m), PREFERRED[0])
        except Exception:
            return PREFERRED[0]
    return _model
DPI = 200
KEEP_HOURS = 24  # 작업 폴더(쪽 이미지·인식 글자)는 하루 지나면 지운다

jobs = {}  # id → {status, step, done, total, error, name, items}

# ---------- 규칙으로 찾는 개인정보 ----------
APT = (r'(?:아파트|빌라|맨션|오피스텔|하이츠|캐슬|자이|래미안|힐스테이트|푸르지오|아이파크|더샵|e편한세상|센트레빌|주공|'
       r'타워|팰리스|레지던스|빌리지|하우스|파크|스위첸|리슈빌|휴먼시아|데시앙|베르디움|꿈에그린|해모로|어울림|코아루|더플래티넘)')
ADDR_TAIL = (r'(?:\s*,?\s*(?:[\d-]+(?:번지)?|[가-힣A-Za-z0-9]*' + APT + r'[가-힣A-Za-z0-9]*|[가-힣A-Za-z0-9]+(?:동|호|층|단지|번지|마을)'
             r'|\d+\s*(?:동|호|층)|\([^)]{1,30}\)))*')
_BANK = (r'(?:[가-힣A-Za-z]{1,12}(?:은행|뱅크|저축은행|증권|캐피탈)'
         r'|(?:NH|KB|IBK|SC|MG|SH|BNK|DGB|JB|KDB)?\s*(?:농협|수협|신협|새마을금고|우체국|산림조합))')
_DASH = r'[-\u2010-\u2015\u2212]'
_RRN_DASH = r'[-\u2010-\u2015\u2212~～.]'
_PHONE_SEP = r'[-\u2010-\u2015\u2212.\s]'
_PHONE_SEP_OPEN = r'[-\u2010-\u2015\u2212.)\s]'
_CARD_SEP = r'[-\u2010-\u2015\u2212\s]'
_BANK_PREFIX = _BANK + r'(?:\s*\([^)\n]{1,15}\))?(?:\s+[가-힣A-Za-z0-9]{1,12}(?:지점|출장소|센터|영업부))?'
_ACCT_NUM = r'(\d{10,16}|(?:\d{2,6}[\s./]+){1,3}\d{2,10})'
RULES = [
    ('주민등록번호', r'(?<!\d)\d{6}\s*' + _RRN_DASH + r'\s*[1-8][\d*●○xX]{6}(?!\d)'),
    ('전화번호', r'(?<!\d)01[016789]' + _PHONE_SEP + r'?\d{3,4}' + _PHONE_SEP + r'?\d{4}(?!\d)'),
    ('전화번호', r'(?<!\d)\(01[016789]\)\s*\d{3,4}' + _PHONE_SEP + r'?\d{4}(?!\d)'),
    ('전화번호', r'(?<!\d)0[2-6]\d?' + _PHONE_SEP_OPEN + r'\d{3,4}' + _PHONE_SEP + r'?\d{4}(?!\d)'),
    ('전화번호', r'(?<!\d)\(0[2-6]\d?\)\s*\d{3,4}' + _PHONE_SEP + r'?\d{4}(?!\d)'),
    ('전화번호', r'(?<!\d)(?:\+82[-\u2010-\u2015\u2212.\s]*|82[-\u2010-\u2015\u2212.\s]+)(?:\(0\)|0)?1[016789]' + _PHONE_SEP + r'?\d{3,4}' + _PHONE_SEP + r'?\d{4}(?!\d)'),
    ('전화번호', r'(?<!\d)(?:\+82[-\u2010-\u2015\u2212.\s]*|82[-\u2010-\u2015\u2212.\s]+)(?:\(0\)|0)?[2-6]\d?' + _PHONE_SEP_OPEN + r'\d{3,4}' + _PHONE_SEP + r'?\d{4}(?!\d)'),
    ('이메일', r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+'),
    ('카드번호', r'(?:신용|체크|법인|결제|개인)?카드(?:번호)?\s*[:：]?\s*(\d{4}(?:' + _CARD_SEP + r'?\d{4}){3})(?!\d)'),
    ('계좌번호', r'(?<![\d\-\u2010-\u2015\u2212])\d{2,6}' + _DASH + r'\d{2,6}' + _DASH + r'\d{2,8}(?:' + _DASH + r'\d{1,4})?(?![\d\-\u2010-\u2015\u2212])'),
    ('계좌번호', r'계좌번호\s*[:：]?\s*(?:' + _BANK_PREFIX + r'\s*)?' + _ACCT_NUM + r'(?!\d)'),
    ('계좌번호', r'계좌\s*[:：]\s*(?:' + _BANK_PREFIX + r'\s*)?' + _ACCT_NUM + r'(?!\d)'),
    ('계좌번호', _BANK_PREFIX + r'[\s_]*(?:계좌(?:번호)?[\s_]*)?[:：]?[\s_]*' + _ACCT_NUM + r'(?!\d)'),
    ('생년월일', r'(?:19|20)?\d{2}\s*[.년/-]\s*\d{1,2}\s*[.월/-]\s*\d{1,2}\s*[.일]?\s*생'),
    ('생년월일', r'(?<=생년월일)\s*[:：]?\s*(?:19|20)?\d{2}\s*[.년/-]\s*\d{1,2}\s*[.월/-]\s*\d{1,2}\s*[.일]?'),
    # 도로명·지번 주소: (시·도) 구·군·시 + 동·로·길 + 번지, 뒤따르는 아파트명·동·호수까지
    ('주소', r'(?:[가-힣]+(?:특별시|광역시|특별자치시|특별자치도|도)\s*)?[가-힣]+(?:시|군|구)\s+[가-힣0-9]+(?:동|읍|면|리|로|길)'
           r'(?:\s*[가-힣0-9]+(?:로|길|동|리))*\s*\d+(?:-\d+)?(?:번지)?' + ADDR_TAIL),
    # 주소 앞부분 없이 나오는 아파트·빌라 이름과 동·호수
    ('주소', r'[가-힣A-Za-z0-9]*' + APT + r'[가-힣A-Za-z0-9]*(?:\s*\d+\s*동)?(?:\s*\d+\s*호)?'),
    ('주소', r'(?<!\d)\d{1,4}\s*동\s*\d{1,4}\s*호'),
]
_RRN_PLAIN = re.compile(r'(?<!\d)(\d{2})(\d{2})(\d{2})[ \t]{0,3}([1-8][\d*●○xX]{6})(?!\d)')
_CARD_PLAIN = re.compile(r'(?<!\d)([34569]\d{3}(?:' + _CARD_SEP + r'?\d{4}){3})(?!\d)')


def _valid_account(val):
    """한국 계좌번호는 총 숫자 10~16자리이므로 날짜(2026-03-05, 8자리)나 짧은 번호쌍을 제외한다."""
    return 10 <= len(re.sub(r'\D', '', val or '')) <= 16


def _valid_luhn(val):
    """문맥 키워드 없는 단독 16자리 숫자에 대해 Luhn 체크섬을 검증한다."""
    digits = re.sub(r'\D', '', val or '')
    if len(digits) != 16:
        return False
    total = 0
    for i, ch in enumerate(reversed(digits)):
        n = int(ch)
        if i % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def _valid_rrn_match(val):
    """물결표(~·～)·마침표(.) 구분 주민번호는 앞 6자리가 유효한 생년월일일 때만 인정한다."""
    if '~' not in val and '～' not in val and '.' not in val:
        return True
    d = re.sub(r'\D', '', val)
    return len(d) >= 6 and _valid_yymmdd(d[0:2], d[2:4], d[4:6])


def _is_biz_reg(line, m, val, prev_line=''):
    """'사업자등록번호 123-45-67890'(줄바꿈 포함)처럼 문맥상 사업자번호인 3-2-5 형식은 계좌번호 오탐에서 제외한다."""
    if m.lastindex:
        return False
    if not re.fullmatch(r'\d{3}' + _DASH + r'\d{2}' + _DASH + r'\d{5}', val):
        return False
    if re.search(r'사업자\s*(?:등록)?\s*번호', line[max(0, m.start() - 25):m.start()]):
        return True
    return m.start() <= 6 and bool(re.search(r'사업자\s*(?:등록)?\s*번호\s*[:：]?\s*$', prev_line or ''))


def _valid_yymmdd(yy, mm, dd):
    m, d = int(mm), int(dd)
    if not (1 <= m <= 12 and 1 <= d <= 31):
        return False
    y = int(yy)
    for century in (1900, 2000):
        try:
            datetime.date(century + y, m, d)
            return True
        except ValueError:
            continue
    return False


# 표의 칸 제목(띄어쓰기 무시) → 오른쪽 칸 값의 종류
LABELS = {'성명': '이름', '이름': '이름', '생년월일': '생년월일', '주소': '주소', '거주지': '주소', '주거지': '주소', '현주소': '주소',
          '연락처': '전화번호', '전화번호': '전화번호', '휴대전화': '전화번호', '휴대폰': '전화번호', '주민등록번호': '주민등록번호',
          '이메일': '이메일', '전자우편': '이메일', '계좌번호': '계좌번호'}
JOSA = '에게서|에게|께서|께|으로|은|는|이가|이|가|의|을|를|와|과|님|씨|도|만'
_ROLE_TAIL_JOSA = JOSA + '|한테서|한테|으로부터|로부터|로|에서|라고|이라고'
TITLE = r'(?:부?회장|이사장?|전무|상무|사무국장|국장|본부장|부장|차장|팀장|과장|계장|실장|원장|소장|관장|대리|주임|사원|직원|주무관|조사관|감사관|위원장|위원|간사|코치|감독|선수|심판|교사|교장|강사|교수|트레이너|학부모|선생님|선생|변호사|의사|학생)'
ROLE_AFTER = r'(?:' + TITLE[3:-1] + r'|씨|님)'
ROLE_BEFORE = r'(?:신고인|피신고인|피해자|참고인|관계인|진술인|보호자|성명|이름)'
SURNAMES = set('김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉경봉사부가복태목형계피두감음빈동온호범좌팽승간상갈단견당화창')
SURNAMES2 = {'남궁', '황보', '제갈', '선우', '독고', '사공', '서문', '동방', '어금', '망절'}
# 성씨 글자로 시작하지만 이름이 아닌 흔한 낱말(이름 후보에서 뺀다)
NOT_NAME = set("""신고인 피신고인 피해자 참고인 관계인 진술인 보호자 조사관 센터 사건 본인 당사자 해당 선수 코치 감독 이사 회장 어머니 아버지 부모
동료 대리인 변호인 확인 없음 미상 정보 신분 과의 이후 이전 이상 이하 이번 이유 이름 이미 이제 이용 이야기 정도 정상 정말 정리 정확 진술 진술서 진술조서
조사 조치 조서 신고 신고서 신청 신분증 성명 성별 연락 연락처 주소 주민 직업 소속 학교 학생 학부모 부모님 문제 문자 문서 사실 사람 상황 상담 시간 시합 장소
전화 전부 전체 고소 고발 공문 공지 기록 기억 기간 내용 당시 당일 대회 대한 대해 동안 마지막 방법 방식 병원 보고 부분 서명 서류 선생님 손해 시작 안내 여부 연습
오전 오후 우리 유무 의견 이후 인정 일정 자료 장면 저희 제가 제출 주장 증거 지도 지시 차례 처음 최근 최초 최종 피해 한번 현재 현장 확인서 회의 훈련 강요 강제
경기 경위 경찰 계속 관계 관련 교육 구두 국가 금지 김치 나이 도움 동의 명단 목격 반성 방문 배정 변경 부상 사과 사유 상대 설명 성적 소리 수영 시설 신체 심판 안전
직위 직급 부서 비고 구분 일시 날짜 가해자 목격자 상급자 하급자 담당자 책임자 관리자 대표자 대표이사 학생들 CCTV PDF HWP SNS USB
양측 연맹 협회 운동 위원 위원회 유도 육상 이동 인권 임원 장애 재심 전달 정신 정확히 조사관님 주의 중학교 지난 진단 진행 차별 체육 체육회 축구 출전 치료 코치님
탁구 태권도 통보 퇴출 특정 폭력 폭언 폭행 표현 학년 합의 해명 행위 허락 홍보 화가 회원 효력 훈련장""".split())

PROMPT = """아래 사건기록 조각에서 개인정보를 문서에 적힌 글자 그대로 빠짐없이 뽑아 JSON으로만 답하라.
{"people": [사람 이름], "addresses": [주소], "birthdates": [생년월일], "others": [그 밖의 개인정보]}
- people: 실제 사람의 이름만(예: 홍길동). 직함·호칭(팀장, 님)과 조사(은, 는, 의)는 뺀다. 일부를 ○·*로 가린 이름도 넣는다.
  "신분", "정보", "피해자", "진술조서"처럼 이름이 아닌 낱말, 단체·기관 이름은 넣지 않는다.
- addresses: 주소 전체 또는 일부. 아파트·빌라 이름, 동·호수, 번지까지 포함해 적힌 그대로.
- birthdates: 생년월일(예: 1987. 11. 23., 2012년 4월 5일생).
- others: 주민등록번호, 전화번호, 계좌번호, 차량번호, 이메일 등.
없으면 빈 배열로 둔다.

사건기록 조각:
"""


def _llm(text):
    # num_ctx 를 따로 낮춰 보내면 Ollama 가 모델을 내렸다 다시 올리며 1~2분 지연·멈춤이 생길 수 있어 서버 기본값을 쓴다.
    body = {'model': model(), 'stream': False, 'think': False, 'format': 'json',
            'options': {'temperature': 0},
            'messages': [{'role': 'user', 'content': PROMPT + text}]}
    req = urllib.request.Request(OLLAMA, json.dumps(body).encode(), {'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            d = json.loads(json.load(r)['message']['content'])
        return {k: [str(x).strip() for x in d.get(k, []) if isinstance(x, str) and str(x).strip()]
                for k in ('people', 'addresses', 'birthdates', 'others')}
    except Exception:
        return None  # AI가 꺼졌거나 답이 깨짐: 이 묶음은 규칙으로만 찾은 것이라 화면에 알려야 한다


ORG_TAIL = r'(?:팀|센터|협회|연맹|위원회|학교|기관|단체|법원|경찰서|검찰청|병원|은행|재단|공단|주식회사)'
NAME_UNSURE = '확인 필요'  # AI가 사람 이름이라고 했으나 이름 꼴이 아닌 것. 버리면 안 가려진 채 나가므로 목록에 올려 사람이 정한다


def _squash(s):
    """공백을 뺀 글자열과, 그 글자마다의 원래 위치"""
    keep = [i for i, ch in enumerate(s) if not ch.isspace()]
    return ''.join(s[i] for i in keep), keep


def _squash_nfc(s):
    """공백을 뺀 NFC 정규화 글자열과, 각 글자의 원래 위치 구간(starts, ends)."""
    out, starts, ends = [], [], []
    i, n = 0, len(s)
    while i < n:
        ch = s[i]
        if ch.isspace():
            i += 1
            continue
        j = i + 1
        if '\u1100' <= ch <= '\u1112' and j < n and '\u1161' <= s[j] <= '\u1175':
            j += 1
            if j < n and '\u11a8' <= s[j] <= '\u11c2':
                j += 1
        while j < n and unicodedata.combining(s[j]) != 0:
            j += 1
        for c in unicodedata.normalize('NFC', s[i:j]):
            out.append(c)
            starts.append(i)
            ends.append(j)
        i = j
    return ''.join(out), starts, ends


_LOWER = str.maketrans('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')  # 글자 수가 바뀌지 않게 영문만


def _key(s):
    """같은 글자열인지 볼 때 쓰는 꼴(띄어쓰기·영문 대소문자·유니코드 NFC/NFD 차이 무시)"""
    return re.sub(r'\s+', '', unicodedata.normalize('NFC', str(s or ''))).translate(_LOWER)


def word_stems(doc):
    """문서의 낱말마다 {앞부분: 뒤에 붙은 조사·직함들}. 어떤 글자열이 조사를 뗀 채 따로 쓰였는지 볼 때 쓴다."""
    tail, stems = re.compile('(?:%s|%s(?:님)?(?:%s)?)?' % (JOSA, TITLE, JOSA)), {}
    for w in set(re.findall('[가-힣]{2,}', doc)):
        for k in range(2, min(5, len(w)) + 1):
            if tail.fullmatch(w[k:]):
                stems.setdefault(w[:k], set()).add(w[k:])
    return stems


def _trim_josa(n, stems):
    """끝 글자가 조사인지 이름의 일부(김정은·왕리메이)인지는 글자만 봐서는 모른다. 조사를 뗀 꼴이 문서의 다른 곳에
    따로 쓰였을 때만 뗀다. 떼지 않으면 조사까지 가려질 뿐이지만, 잘못 떼면 이름 끝 글자가 그대로 남는다."""
    m = re.search('(?:%s)$' % JOSA, n) if len(n) >= 3 else None
    if not m or m.start() < 2:
        return n
    short = n[:m.start()]
    return short if any(not r.startswith(m.group(0)) for r in stems.get(short, ())) else n


def _name_shape(n, strong):
    """흔한 한국 이름 꼴인지. strong=True 는 성명 칸·AI·직함 옆처럼 이름이 확실한 자리."""
    if not re.fullmatch(r'[가-힣○●*Oㅇ]{2,5}', n) or n in NOT_NAME:
        return False
    if n[:2] in SURNAMES2 and len(n) > 2:
        return True
    if n[0] not in SURNAMES or len(n) == 5:
        return False
    if len(n) == 4:
        return bool(re.search(r'[○●*Oㅇ]', n))  # 네 글자는 복성(남궁○○ 등)이거나 가린 이름일 때만
    return len(n) == 3 or strong or bool(re.search(r'[○●*]', n))  # 두 글자 이름(김솔 등)은 확실한 자리에서만


def valid_name(n, strong=False, stems={}):
    """규칙으로 찾은 낱말이 이름 꼴이면 다듬은 이름, 아니면 None."""
    n = re.sub(r'\s+', '', n)
    for c in (_trim_josa(n, stems), re.sub('(?:%s)$' % JOSA, '', n) if len(n) >= 3 else n):
        if _name_shape(c, strong):
            return c
    return None


def name_candidate(v, stems):
    """AI가 사람 이름이라고 했거나 성명 칸에 적힌 글자열 → (가릴 글자열, 종류, 흔한 낱말인지). 한 글자뿐이면 None.
    한국 이름 꼴이 아니라고 버리지 않는다(외국인 이름, 네 글자 이름, 성 없이 쓴 이름)."""
    v = re.sub(r'(?<=[가-힣\s])[(\[]?\d.*$', '', v.strip(' ,.:：')).strip()  # "박나명(1987. 3. 4.)" → 이름만. 숫자는 따로 찾는다
    v = re.sub(r'\s*\((?:서명|인|날인|남|여)?\)?$', '', v).strip()
    v = re.sub('^' + ROLE_BEFORE + r'\s+(?=\S)', '', v)  # "피신고인 박나명"
    m = re.fullmatch(r'(.+?)(\s*)(?:%s(?:님)?|씨|님|군|양)' % TITLE, v)  # "박나명 팀장". 붙여 쓴 것은 남는 쪽이 이름 꼴일 때만 뗀다
    if m and (m.group(2) or _name_shape(m.group(1), True)):
        v = m.group(1)
    if re.fullmatch(r"[A-Za-z.,'’\-\s]+", v):
        if len(re.sub(r'[^A-Za-z]', '', v)) < 2:
            return None
        return v, '이름' if len(v.split()) > 1 else NAME_UNSURE, v in NOT_NAME
    n = re.sub(r'\s+', '', v)
    if len(n) < 2 or re.fullmatch(r'(?:[A-Za-z]|[○●*Oㅇ]+)(?:씨|님|군|양)?', n):  # "A씨", "○○○"는 이미 가린 이름이다
        return None
    if n in NOT_NAME or re.sub('(?:%s)$' % JOSA, '', n) in NOT_NAME or re.fullmatch('(?:.*%s|%s님?)' % (ORG_TAIL, TITLE), n):
        return v, NAME_UNSURE, True
    n = _trim_josa(n, stems)
    if _name_shape(n, True):
        return n, '이름', False
    return (v if len(n) == len(re.sub(r'\s+', '', v)) else n), NAME_UNSURE, False


def _chunks(lines, size=3500):
    cur, out = '', []
    for l in lines:
        if len(cur) + len(l) > size and cur:
            out.append(cur)
            cur = ''
        cur += l + '\n'
    return out + ([cur] if cur.strip() else [])


def _field_values(page):
    """표에서 칸 제목(성명·주소 등) 오른쪽 칸의 값 줄들: [(종류, 글자열)]. 위치로 짝지어 줄 순서가 뒤바뀌어도 찾는다."""
    out, lines = [], page['lines']
    keys = [(LABELS.get(re.sub(r'[\s:：]', '', l['text'])), l) for l in lines]
    labels = [l for k, l in keys if k]
    for kind, lab in keys:
        if not kind:
            continue
        x, y, w, h = lab['box']
        mid = y + h / 2
        top, bottom = mid + h * 1.3, mid - h * 1.3  # 같은 행(두 줄짜리 칸까지)만
        cand = [l for l in lines if l is not lab and l not in labels and l['box'][0] > x + w * 0.5
                and bottom < l['box'][1] + l['box'][3] / 2 < top]
        if not cand:
            continue
        near = min(c['box'][0] for c in cand)
        nxt = min([l['box'][0] for l in labels if l['box'][0] > x + w and abs(l['box'][1] - y) < h] + [2])
        for c in cand:
            if c['box'][0] < near + 0.08 and c['box'][0] < nxt:
                if kind in ('생년월일', '전화번호', '주민등록번호', '계좌번호') and not re.search(r'\d{2}', c['text']):
                    continue  # 숫자가 없으면 이 칸의 값이 아니다
                out.append((kind, c['text']))
    return out


# "(서명)", "(인)", "서명:", "서명란" 처럼 서명 자리임이 분명한 표시만(제목의 띄어 쓴 "인" 같은 낱글자는 제외)
SIGN = re.compile(r'^\((?:서명|인|날인|서명또는인|서명또는날인|싸인|사인|印)\)$|^(?:서명|날인|싸인|사인)[:：]$|^(?:서명|날인)란$')


def visual_areas(ocr):
    """글자가 아닌 개인정보 영역: 사진 속 얼굴, 빨간 도장, 서명 자리("(서명)", "(인)" 주변)"""
    areas = []
    for pi, pg in enumerate(ocr['pages']):
        for b in pg.get('faces', []):
            areas.append({'page': pi + 1, 'box': b, 'kind': '얼굴'})
        for b in pg.get('stamps', []):
            areas.append({'page': pi + 1, 'box': b, 'kind': '도장'})
        for b in pg.get('ink', []):
            areas.append({'page': pi + 1, 'box': b, 'kind': '서명'})
        for l in pg['lines']:
            for w in l['words']:
                if SIGN.match(l['text'][w['s']:w['e']].replace(' ', '')):
                    x, y, ww, h = w['box']  # 서명은 보통 "(서명)" 글자 위·옆에 걸쳐 쓴다
                    left = max(0, x - 0.06)  # 표시 왼쪽(이름)부터 오른쪽으로 넉넉히(서명이 표시 오른쪽으로 길게 나가는 경우가 많다)
                    bx = [left, max(0, y - h * 1.4), min(1, x + ww + 0.2) - left, h * 3.8]
                    areas.append({'page': pi + 1, 'box': bx, 'kind': '서명'})
    for k, a in enumerate(areas):
        a.update(id='a%d' % k, on=True)
    return areas


def page_boxes(ocr, page, items):
    """미리보기용: 한 쪽에서 items 글자열이 가려질 상자들"""
    pages = ocr.get('pages') or []
    if page < 1 or page > len(pages):
        return []
    return [b for it in items for h in page_hits(pages[page - 1], it) for b in h]


LOST = '자동으로 가릴 자리를 찾지 못했어요. 원본에 있으면 쪽에서 상자로 가려 주세요'


def detect(ocr, progress=lambda done, total: None, missed=None, notes=None):
    """문자 인식 결과에서 개인정보 후보 {글자열: 종류}. missed 목록을 주면 AI가 답하지 않은 묶음 번호를 담는다.
    notes 를 주면 가릴지 사람이 정해야 해서 체크를 빼 둘 것과 그 까닭을 담는다."""
    lines = [l['text'] for pg in ocr['pages'] for l in pg['lines']]
    stems, flat = word_stems('\n'.join(lines)), _key(''.join(lines))
    found, keys, lost = {}, set(), []
    notes = {} if notes is None else notes

    def add(text, kind):
        text = text.strip(' ,.:：')
        if text.count('(') != text.count(')'):
            text = text.strip('()')
        if len(_key(text)) < 2 or _key(text) in keys:
            return None
        keys.add(_key(text))
        found[text] = kind
        return text

    def add_name(v, sure=False):
        """sure: 칸 위치로 짐작한 값이라 흔한 낱말은 이름으로 보지 않는다"""
        text, kind, common = name_candidate(v, stems) or ('', '', True)
        if not text or (sure and common):
            return
        m = re.search('(?:%s)$' % JOSA, text) if kind == NAME_UNSURE and not common and len(_key(text)) > 3 else None
        if m and re.search('%s(?!%s)' % (re.escape(_key(text[:m.start()])), m.group(0)), flat):
            text = text[:m.start()]  # 띄어 쓴 이름("응우옌 티 란이")은 낱말로 못 보므로, 끝 글자 없이 나온 곳이 있으면 뗀다
        text = add(text, kind)
        if text and common:
            notes[text] = '흔한 낱말·기관 이름으로 보여 체크를 빼 두었어요'
    for pg in ocr['pages']:
        prev_line = ''
        for item in pg['lines']:
            l = item['text']
            for kind, pat in RULES:
                for m in re.finditer(pat, l):
                    val = m.group(1) if m.lastindex else m.group(0)
                    if kind == '주민등록번호' and not _valid_rrn_match(val):
                        continue
                    if kind == '계좌번호' and (not _valid_account(val) or _is_biz_reg(l, m, val, prev_line)):
                        continue
                    add(val, kind)
            for m in _RRN_PLAIN.finditer(l):
                if _valid_yymmdd(m.group(1), m.group(2), m.group(3)):
                    add(m.group(0), '주민등록번호')
            for m in _CARD_PLAIN.finditer(l):
                if _valid_luhn(m.group(1)):
                    add(m.group(1), '카드번호')
            prev_line = l
    for pg in ocr['pages']:
        for kind, val in _field_values(pg):
            if kind == '이름':
                add_name(val, sure=True)
            else:
                add(val, kind)
    for l in lines:
        for m in re.finditer(r'(?:성\s?명|이\s?름)\s*[:：]\s*([^\d:：()/,\n]{2,30}?)(?=\s{2,}|\s*[(/,\d]|\s+\S+\s*[:：]|\s*$)', l):
            add_name(m.group(1), sure=True)
        for m in re.finditer(r'(?<![가-힣])([가-힣○●*]{2,4})\s?' + ROLE_AFTER + r'(?:님)?(?:' + _ROLE_TAIL_JOSA + r')?(?![가-힣])', l):
            n = valid_name(m.group(1), strong=True, stems=stems)
            if n:
                add(n, '이름')
        for m in re.finditer(ROLE_BEFORE + r'\s*[:：(]?\s*([가-힣○●*]{2,4})(?=[은는이가의(),\s]|$)', l):
            n = valid_name(m.group(1), stems=stems)
            if n:
                add(n, '이름')
    parts = _chunks(lines)
    for k, c in enumerate(parts):
        progress(k, len(parts))
        got = _llm(c)
        if got is None:
            got = {}
            if missed is not None:
                missed.append(k)
        sq = _key(c)
        for key, kind in (('people', '이름'), ('addresses', '주소'), ('birthdates', '생년월일'), ('others', '기타')):
            for v in got.get(key, []):
                if _key(v) not in sq:  # AI가 지어낸 글자열은 버린다
                    if kind == '이름':
                        lost.append(v)
                    continue
                if kind == '이름':
                    add_name(v)
                elif len(re.sub(r'\s', '', v)) >= 4:
                    add(v, kind)
    progress(len(parts), len(parts))
    for v in lost:  # 문자 인식이 틀린 이름을 AI가 고쳐 읽은 것일 수 있다. 그러면 원본에는 안 가려진 이름이 있으므로 알린다
        text = None if _key(v) in flat else add(v, NAME_UNSURE)
        if text:
            notes[text] = LOST
    # 더 긴 후보에 완전히 들어가는 짧은 주소·생년월일 후보는 합친다(같은 곳을 두 번 보여 주지 않게)
    for t in list(found):
        if found[t] in ('주소', '생년월일', '기타') and any(t != o and t in o for o in found):
            del found[t]
    return found


# ---------- 글자열 → 낱말 상자 ----------
def _width(ch):
    """글자 너비 비율(한글·한자는 넓고 숫자·기호는 좁다) — 낱말 상자 안에서 글자 위치를 나눌 때 쓴다"""
    return 1.0 if '\u1100' <= ch <= '\u11ff' or '\u3130' <= ch <= '\ud7a3' or '\u4e00' <= ch <= '\u9fff' else 0.55


def _sub_box(text, word, s, e, chars=None):
    """낱말 상자에서 [s, e) 글자 부분만 잘라낸 상자. 글자별 위치(chars)가 있으면 그것을 쓰고,
    양옆으로 글자 반 칸씩 더 덮는다(가장자리 글자가 조금이라도 보이지 않게)."""
    ws, we = word['s'], word['e']
    s, e = max(s, ws), min(e, we)
    x, y, w, h = word['box']
    xs = [(cx, cw) for (ci, cx, cw) in (chars or []) if s <= ci < e]
    if xs:
        left, right = min(cx for cx, _ in xs), max(cx + cw for cx, cw in xs)
        unit = (right - left) / max(1, len(xs))
    else:
        widths = [_width(c) for c in text[ws:we]] or [1]
        total = sum(widths)
        left = x + w * sum(widths[:s - ws]) / total
        right = x + w * sum(widths[:e - ws]) / total
        unit = (right - left) / max(1, e - s)
    pad = unit * 0.5
    left = max(x, left - pad) if s > ws else left - pad   # 낱말 안쪽으로는 이웃 글자를 침범하지 않을 만큼만
    right = min(x + w, right + pad) if e < we else right + pad
    return [left, y, right - left, h]


def _span_boxes(line, s, e):
    """한 줄의 [s, e) 글자를 덮는 상자들"""
    boxes = [_sub_box(line['text'], w, s, e, line.get('chars')) for w in line['words'] if w['s'] < e and w['e'] > s]
    # 낱말 위치가 없으면 줄 상자를 글자 비율로 나눈다
    return boxes or [_sub_box(line['text'], {'s': 0, 'e': len(line['text']), 'box': line['box']}, s, e)]


def _line_key(line):
    """줄의 (찾을 때 쓰는 글자열, 원래 시작·끝 위치). 항목마다 다시 만들지 않게 줄에 달아 둔다(수백 쪽 × 백여 개 항목)."""
    if '_key' not in line:
        sq, starts, ends = _squash_nfc(line['text'])
        line['_key'] = sq.translate(_LOWER), starts, ends
    return line['_key']


def find_boxes(line, item):
    """한 줄 안에서 item 이 나오는 곳마다 덮을 상자 목록(나온 곳 하나에 상자 여러 개일 수 있음).
    공백이 섞여 인식된 경우(홍 길 동)도 찾고, 조사가 붙은 낱말(홍길동은)은 이름 부분만 덮는다. 영문은 대소문자를 가리지 않는다."""
    (sq, starts, ends), needle = _line_key(line), _key(item)
    if not needle:
        return []
    hits, start = [], 0
    while True:
        k = sq.find(needle, start)
        if k < 0:
            break
        hits.append(_span_boxes(line, starts[k], ends[k + len(needle) - 1]))
        start = k + len(needle)
    return hits


def page_hits(pg, item):
    """한 쪽에서 item 이 나오는 곳마다 덮을 상자 목록. 줄 끝에서 잘려 아랫줄로 이어진 것("…박나" / "명이…")도 두 줄을 나눠 덮는다."""
    hits = [h for l in pg['lines'] for h in find_boxes(l, item)]
    needle = _key(item)
    if len(needle) < 2:
        return hits
    for up in pg['lines']:
        sq, starts, ends = _line_key(up)
        tail = sq[1 - len(needle):]
        for k in (i for i in range(1, len(tail) + 1) if tail.endswith(needle[:i])) if needle[0] in tail else ():
            x, y, w, h = up['box']
            for lo in pg['lines']:
                lx, ly, lw, lh = lo['box']
                if not (0 < y - ly < 3 * max(h, lh) and lx < x + w and x < lx + lw):
                    continue  # 바로 아래에서 같은 단(칸)으로 이어지는 줄만
                sq2, starts2, ends2 = _line_key(lo)
                if sq2.startswith(needle[k:]):
                    hits.append(_span_boxes(up, starts[len(sq) - k], ends[-1]) + _span_boxes(lo, starts2[0], ends2[len(needle) - k - 1]))
    return hits


# ---------- 작업 ----------
_OCR_LOCK = threading.Lock()
_OCR_CACHE = {}  # jid → (mtime, ocr dict), 최근 2건만 유지해 미리보기마다 ocr.json 전체를 다시 읽지 않게 한다
_JID_RE = re.compile(r'^[0-9a-f]{32}$')


def _job_dir(jid):
    if not isinstance(jid, str) or not _JID_RE.match(jid):
        raise ValueError('잘못된 작업 번호입니다')
    return os.path.join(JOBS, jid)


def _drop_ocr_cache(jid):
    with _OCR_LOCK:
        _OCR_CACHE.pop(jid, None)


def cleanup():
    if not os.path.isdir(JOBS):
        return
    for d in os.listdir(JOBS):
        p = os.path.join(JOBS, d)
        if os.path.isdir(p) and time.time() - os.path.getmtime(p) > KEEP_HOURS * 3600:
            shutil.rmtree(p, ignore_errors=True)
            _drop_ocr_cache(d)


def purge_all():
    """사건 종결: 나이와 관계없이 작업 폴더를 모두 지운다(JOBS 안의 폴더만). 지운 개수를 돌려준다."""
    if not os.path.isdir(JOBS):
        return 0
    root = os.path.realpath(JOBS)
    n = 0
    for d in os.listdir(JOBS):
        p = os.path.join(JOBS, d)
        if os.path.islink(p) or not os.path.isdir(p) or not os.path.realpath(p).startswith(root + os.sep):
            continue
        shutil.rmtree(p, ignore_errors=True)
        _drop_ocr_cache(d)
        jobs.pop(d, None)
        n += 1
    return n


def start_stream(name, stream, length, limit=1024 * 1024 * 1024):
    """대용량 PDF 를 통째로 메모리에 올리지 않고 1MB 씩 source.pdf 로 받아 작업을 시작한다."""
    if length <= 0:
        raise ValueError('PDF 파일만 올릴 수 있어요')
    if length > limit:
        raise ValueError('파일이 너무 큽니다 (1GB 이하만 가능)')
    cleanup()
    jid = uuid.uuid4().hex
    d = _job_dir(jid)
    os.makedirs(d)
    src = os.path.join(d, 'source.pdf')
    rem = length
    first = True
    try:
        with open(src, 'wb') as f:
            while rem > 0:
                chunk = stream.read(min(1024 * 1024, rem))
                if not chunk:
                    raise ValueError('파일을 끝까지 받지 못했습니다')
                if first:
                    if not chunk.startswith(b'%PDF'):
                        raise ValueError('PDF 파일만 올릴 수 있어요')
                    first = False
                f.write(chunk)
                rem -= len(chunk)
    except Exception:
        shutil.rmtree(d, ignore_errors=True)
        raise
    jobs[jid] = {'status': 'running', 'step': '쪽 읽는 중', 'done': 0, 'total': 0, 'name': name}
    threading.Thread(target=_scan, args=(jid,), daemon=True).start()
    return jid


def start(name, data):
    if not data.startswith(b'%PDF'):
        raise ValueError('PDF 파일만 올릴 수 있어요')
    cleanup()
    jid = uuid.uuid4().hex
    d = _job_dir(jid)
    os.makedirs(d)
    with open(os.path.join(d, 'source.pdf'), 'wb') as f:
        f.write(data)
    jobs[jid] = {'status': 'running', 'step': '쪽 읽는 중', 'done': 0, 'total': 0, 'name': name}
    threading.Thread(target=_scan, args=(jid,), daemon=True).start()
    return jid


def _scan(jid):
    j, d = jobs[jid], _job_dir(jid)
    try:
        cmd = WINTOOL if WIN else [TOOL]
        p = subprocess.Popen(cmd + ['scan', os.path.join(d, 'source.pdf'), d, str(DPI)], stderr=subprocess.PIPE,
                             text=True, encoding='utf-8', errors='replace')
        err = []
        for line in p.stderr:
            m = re.match(r'PAGE (\d+) (\d+)', line)
            if m:
                j['done'], j['total'] = int(m.group(1)), int(m.group(2))
            else:
                err.append(line.strip())
        code = p.wait()
        if code != 0:
            raise RuntimeError(' '.join(err) or 'PDF를 읽지 못했습니다(종료 코드 %X)' % (code & 0xFFFFFFFF))
        ocr = load_ocr(jid)
        if not ''.join(l['text'] for pg in ocr['pages'] for l in pg['lines']).strip():
            raise RuntimeError('PDF에서 글자를 찾지 못했습니다')
        j['step'] = '개인정보 찾는 중'

        def progress(done, total):
            j['done'], j['total'] = done, total
        missed, notes = [], {}
        found = detect(ocr, progress, missed, notes)
        # 몇 곳·몇 쪽인지 함께. 자리를 못 찾아 자동으로 가릴 수 없는 것은 빼지 않고 알린다
        items = []
        for text, kind in found.items():
            per = [len(page_hits(pg, text)) for pg in ocr['pages']]
            if not sum(per):
                kind, notes[text] = NAME_UNSURE, LOST
            items.append({'text': text, 'kind': kind, 'count': sum(per), 'pages': [i + 1 for i, n in enumerate(per) if n],
                          'on': text not in notes, 'note': notes.get(text, '')})
        order = [NAME_UNSURE, '이름', '주민등록번호', '생년월일', '전화번호', '이메일', '주소', '계좌번호', '기타']
        items.sort(key=lambda x: (order.index(x['kind']) if x['kind'] in order else 99, x['text']))
        j.update(status='ready', items=items, pages=len(ocr['pages']), areas=visual_areas(ocr),
                 ai={'missed': len(missed), 'total': j['total']})
        _save_meta(jid)
    except Exception as e:
        j.update(status='error', error=str(e))


_META_LOCK = threading.Lock()


def _save_meta(jid):
    j = jobs[jid]
    keep = {k: j.get(k) for k in ('status', 'name', 'items', 'pages', 'checked', 'files', 'areas', 'draft', 'ai')}
    path = os.path.join(_job_dir(jid), 'meta.json')
    with _META_LOCK:  # 고를 때마다 저장하므로, 쓰다 꺼져도 목록이 깨지지 않게 임시 파일에 쓴 뒤 바꿔 넣는다
        with open(path + '.tmp', 'w', encoding='utf-8') as f:
            json.dump(keep, f, ensure_ascii=False)
        _replace_retry(path + '.tmp', path)


def _read_meta(jid):
    with _META_LOCK:  # 윈도우는 바꿔 넣는 순간에 열면 거절하므로 저장과 겹치지 않게 읽는다
        with open(os.path.join(_job_dir(jid), 'meta.json'), encoding='utf-8-sig') as f:
            return json.load(f)


def clean_choice(items, areas):
    """화면이 보낸 고른 항목·상자에서 모양이 맞는 것만 남긴다."""
    return ([t for t in (items or []) if isinstance(t, str) and t.strip()],
            [a for a in (areas or []) if isinstance(a, dict) and isinstance(a.get('box'), list) and len(a['box']) == 4])


def draft(jid, items, areas):
    """아직 PDF로 저장하지 않은 선택(체크한 항목·상자)을 작업 폴더에 남긴다. 창을 닫아도 '최근 작업'에서 그대로 이어진다."""
    if not isinstance(items, list) or not isinstance(areas, list):
        raise ValueError('고른 항목·상자 목록이 없습니다')
    j = status(jid)
    if j.get('status') != 'ready':
        raise ValueError(j.get('error') or '아직 준비되지 않았습니다')
    j['checked'], j['areas'] = clean_choice(items, areas)
    j['draft'] = True
    _save_meta(jid)


def status(jid):
    j = jobs.get(jid)
    if not j:  # 서버가 다시 켜졌으면 작업 폴더에서 불러온다
        try:
            j = jobs[jid] = _read_meta(jid)
        except (OSError, ValueError):
            return {'status': 'error', 'error': '작업 자료가 없습니다(24시간이 지나 지워졌을 수 있어요). PDF를 다시 올려 주세요.'}
    return j


def history():
    """최근 작업(24시간 안): 이름, 저장한 파일, 목록 다시 열기 가능 여부"""
    out = []
    if os.path.isdir(JOBS):
        for d in os.listdir(JOBS):
            if not _JID_RE.match(d):
                continue
            try:
                m = _read_meta(d)
            except (OSError, ValueError):
                continue
            out.append({'id': d, 'name': m.get('name'), 'draft': bool(m.get('draft')), 'files': [f for f in m.get('files') or [] if os.path.isfile(f)],
                        'time': os.path.getmtime(os.path.join(JOBS, d))})
    return sorted(out, key=lambda x: -x['time'])


def load_ocr(jid):
    path = os.path.join(_job_dir(jid), 'ocr.json')
    mtime = os.path.getmtime(path)
    with _OCR_LOCK:
        hit = _OCR_CACHE.get(jid)
        if hit and hit[0] == mtime:
            return hit[1]
    with open(path, encoding='utf-8-sig') as f:
        data = json.load(f)
    with _OCR_LOCK:
        if len(_OCR_CACHE) >= 2 and jid not in _OCR_CACHE:
            _OCR_CACHE.pop(next(iter(_OCR_CACHE)))
        _OCR_CACHE[jid] = (mtime, data)
    return data


def page_image(jid, n):
    num = int(n)
    if num < 1:
        raise ValueError('잘못된 쪽 번호입니다')
    path = os.path.join(_job_dir(jid), 'pages', 'p%04d.jpg' % num)
    with open(path, 'rb') as f:
        return f.read()


def name_leak(stem, items):
    """파일 이름에 그대로 남은, 가린 항목이나 번호. 없으면 빈 글자열(파일 이름은 본문과 따로 새어 나간다)."""
    stem = unicodedata.normalize('NFC', str(stem or ''))
    stem_key = _key(stem)
    hit = next((it for it in items if _key(it) and _key(it) in stem_key), '')
    if hit:
        return hit
    cands = list(dict.fromkeys([stem, re.sub(r'_+', ' ', stem), re.sub(r'[_\-()（）]+', ' ', stem)]))
    for cand in cands:
        for k, pat in RULES:
            if k not in ('주민등록번호', '전화번호', '이메일', '계좌번호', '카드번호'):
                continue
            for m in re.finditer(pat, cand):
                val = m.group(1) if m.lastindex else m.group(0)
                if k == '주민등록번호' and not _valid_rrn_match(val):
                    continue
                if k == '계좌번호' and (not _valid_account(val) or _is_biz_reg(cand, m, val)):
                    continue
                return val
        for m in _RRN_PLAIN.finditer(cand):
            if _valid_yymmdd(m.group(1), m.group(2), m.group(3)):
                return m.group(0)
        for m in _CARD_PLAIN.finditer(cand):
            if _valid_luhn(m.group(1)):
                return m.group(1)
    return ''


def apply(jid, items, out_path, areas=None):
    """items 의 글자열을 모든 쪽에서 찾아 검게 가린 PDF를 out_path 에 만든다."""
    d = _job_dir(jid)
    ocr = load_ocr(jid)
    pages, total, per_item = [], 0, {}
    for pg in ocr['pages']:
        boxes = []
        for it in items:
            hits = page_hits(pg, it)
            for h in hits:
                boxes += h
            if hits:
                per_item[it] = per_item.get(it, 0) + len(hits)
        total += len(boxes)
        pages.append({'img': pg['img'], 'boxes': boxes,
                      'areas': [a['box'] for a in (areas or []) if a.get('on') and a.get('page') == len(pages) + 1]})
    spec = os.path.join(d, 'apply.json')
    with open(spec, 'w', encoding='utf-8-sig') as f:
        json.dump({'dir': d, 'dpi': ocr.get('dpi', DPI), 'out': out_path, 'pages': pages}, f)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    if WIN:  # 윈도우: 쪽 이미지에 상자를 그린 JPEG 를 만들고, PDF 로 묶는 것은 파이썬이 한다
        r = subprocess.run(WINTOOL + ['burn', spec], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=3600)
        if r.returncode == 0:
            write_pdf([os.path.join(d, 'out', p['img']) for p in pages], ocr.get('dpi', DPI), out_path)
    else:
        r = subprocess.run([TOOL, 'apply', spec], capture_output=True, text=True, timeout=3600)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip().splitlines()[-1] if r.stderr.strip() else 'PDF를 만들지 못했습니다')
    os.utime(d)
    j = status(jid)
    j['checked'] = items
    if areas is not None:
        j['areas'] = areas
    j['files'] = (j.get('files') or []) + [out_path]
    j['draft'] = False
    _save_meta(jid)
    return {'file': out_path, 'boxes': sum(per_item.values()) + sum(1 for a in (areas or []) if a.get('on')), 'missing': [it for it in items if not per_item.get(it)]}


def _jpeg_info(data):
    """JPEG 의 가로·세로·색 성분 수(SOF 표지에서 읽는다)"""
    i = 2
    while i < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        m = data[i + 1]
        if m in (0xC0, 0xC1, 0xC2):
            h, w, c = int.from_bytes(data[i + 5:i + 7], 'big'), int.from_bytes(data[i + 7:i + 9], 'big'), data[i + 9]
            return w, h, c
        i += 2 + int.from_bytes(data[i + 2:i + 4], 'big')
    raise ValueError('JPEG 크기를 읽지 못했습니다')


def write_pdf(jpgs, dpi, out_path):
    """JPEG 쪽 이미지들을 그대로 담은 PDF(글자 층 없음)를 만든다 — 외부 패키지 없이.
    수백 쪽을 16GB PC에서 묶어도 메모리가 치솟지 않도록 쪽마다 바로 파일로 흘려 쓴다."""
    tmp = out_path + '.tmp'
    offsets = {}
    kids = []
    next_id = 3  # 1: 카탈로그, 2: 쪽 목록 (쪽 객체를 다 쓴 뒤 기록)
    try:
        with open(tmp, 'wb') as f:
            f.write(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')

            def write_obj(obj_id, body):
                offsets[obj_id] = f.tell()
                f.write(b'%d 0 obj\n' % obj_id)
                f.write(body)
                f.write(b'\nendobj\n')

            for path in jpgs:
                with open(path, 'rb') as jf:
                    data = jf.read()
                w, h, comp = _jpeg_info(data)
                pw, ph = w * 72 / dpi, h * 72 / dpi
                img_id, cnt_id, page_id = next_id, next_id + 1, next_id + 2
                next_id += 3
                offsets[img_id] = f.tell()
                f.write(b'%d 0 obj\n<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /%s '
                        b'/BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n' % (
                            img_id, w, h, b'DeviceGray' if comp == 1 else b'DeviceRGB', len(data)))
                f.write(data)
                f.write(b'\nendstream\nendobj\n')
                content = b'q %.2f 0 0 %.2f 0 0 cm /Im0 Do Q' % (pw, ph)
                write_obj(cnt_id, b'<< /Length %d >>\nstream\n' % len(content) + content + b'\nendstream')
                write_obj(page_id, b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.2f %.2f] '
                                   b'/Resources << /XObject << /Im0 %d 0 R >> >> /Contents %d 0 R >>' % (pw, ph, img_id, cnt_id))
                kids.append(page_id)
            write_obj(1, b'<< /Type /Catalog /Pages 2 0 R >>')
            write_obj(2, b'<< /Type /Pages /Kids [%s] /Count %d >>' % (b' '.join(b'%d 0 R' % k for k in kids), len(kids)))
            xref = f.tell()
            total = next_id - 1
            f.write(b'xref\n0 %d\n0000000000 65535 f \n' % (total + 1))
            for obj_id in range(1, total + 1):
                f.write(b'%010d 00000 n \n' % offsets[obj_id])
            f.write(b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (total + 1, xref))
        os.replace(tmp, out_path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def finish(jid):
    if not isinstance(jid, str) or not _JID_RE.match(jid):
        return
    shutil.rmtree(_job_dir(jid), ignore_errors=True)
    jobs.pop(jid, None)
    _drop_ocr_cache(jid)
