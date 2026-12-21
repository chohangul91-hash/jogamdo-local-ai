# 로컬 AI 대화창 서버: 웹 화면 제공, 대화 저장, 파일 텍스트 추출, 프로젝트 폴더 읽기
# 127.0.0.1 에서만 동작하며 외부 패키지 없이 macOS 기본 Python 으로 실행된다.
import base64
import datetime
import json
import os
import urllib.request
import re
import secrets
import shutil
import struct
import sys
import subprocess
import tempfile
import threading
import time
import unicodedata
import zipfile
import zlib
import xml.etree.ElementTree as ET
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I 모드에서도 mcp.py 를 찾도록
import offline_guard
offline_guard.install()  # 프로세스 전역 외부 네트워크·DNS 연결 원천 차단
import agency
import mcp
import hwpx
import templates_mgr
import regs
import redact
import dismiss
import skills

BASE =os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WIN = os.name == 'nt'  # 윈도우(내부망 PC)에서는 macOS 전용 도구 대신 winredact.ps1·kordoc 을 쓴다
def _resolve_node_exe():
    cands = [
        os.environ.get('LOCAL_AI_NODE_BIN'),
        os.path.join(BASE, 'node', 'node.exe' if WIN else os.path.join('bin', 'node')),
        shutil.which('node'),
        '/opt/homebrew/bin/node',
        '/usr/local/bin/node',
    ]
    return next((c for c in cands if c and os.path.isfile(c)), os.path.join(BASE, 'node', 'node.exe' if WIN else os.path.join('bin', 'node')))


NODE = _resolve_node_exe()
POWERSHELL = ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
WINREDACT = os.path.join(BASE, 'server', 'winredact.ps1')
KORDOC_CLI = os.path.join(BASE, 'mcp', 'node_modules', 'kordoc', 'dist', 'cli.js')
MCP = mcp.Manager()
WEB = os.path.join(BASE, 'web')
STATE = os.path.join(BASE, 'data', 'state.json')
PDFTEXT = os.path.join(BASE, 'server', 'pdftext')
IMGOCR = os.path.join(BASE, 'server', 'imgocr')  # macOS 내장 문자 인식(Vision)
OLLAMA = 'http://127.0.0.1:11434'
VISION_MODEL = 'qwen3-vl:8b-instruct'
IMAGE_EXT = ('.png', '.jpg', '.jpeg', '.gif', '.heic', '.webp', '.bmp', '.tif', '.tiff')
PORT = int(os.environ.get('LOCAL_AI_PORT', '11435'))
ALLOWED_HOSTS = {'127.0.0.1:%d' % PORT, 'localhost:%d' % PORT}
ALLOWED_ORIGINS = {'http://' + h for h in ALLOWED_HOSTS}
SESSION_TOKEN = secrets.token_urlsafe(24)


def _ensure_private_dir(path):
    os.makedirs(path, exist_ok=True)
    if not WIN:
        try:
            os.chmod(path, 0o700)
        except OSError:
            pass
_CSP = (
    "default-src 'self' data: blob:; "
    "script-src 'self'; "  # 인라인 스크립트·onclick 속성 금지(화면 스크립트는 web/app.js). 앞으로 XSS 가 생겨도 바로 실행되지 않게
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "connect-src 'self' " + OLLAMA + "; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)

MAX_UPLOAD = 150 * 1024 * 1024
MAX_CHARS = 200000
MAX_LIST = 500
TEXT_EXT = {'.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.html', '.htm', '.css', '.js', '.ts', '.tsx', '.jsx',
            '.py', '.java', '.c', '.cpp', '.h', '.swift', '.sh', '.yaml', '.yml', '.toml', '.ini', '.log', '.sql', '.srt'}
DOC_EXT = {'.pdf', '.docx', '.hwpx', '.hwp', '.pptx', '.xlsx'}
SKIP_DIRS = {'node_modules', '__pycache__', 'venv', '.venv', 'dist', 'build'}

picked_folders = set()
# 사용자가 폴더 선택 창(/api/pick-folder)으로 고른 폴더만 서버가 따로 기억한다. 화면이 보내는 대화 기록(state.json)의
# projects[].folder 는 같은 출처 스크립트가 PUT /api/state 로 아무 값이나 적어 넣을 수 있으므로 읽기·쓰기 허용 근거로 쓰지 않는다.
FOLDERS = os.path.join(BASE, 'data', 'folders.json')
_FOLDERS_LOCK = threading.Lock()
# 열기(open·startfile)로 실행될 수 있는 앱 묶음·스크립트·실행 파일은 열지 않고 위치만 보여 준다(문서·그림만 연다).
_OPEN_OK = {'.hwpx', '.hwp', '.pdf', '.txt', '.md', '.docx', '.xlsx', '.pptx', '.csv', '.png', '.jpg', '.jpeg'}
_BUNDLE_DIRS = ('.app', '.pkg', '.mpkg', '.bundle', '.workflow', '.action', '.prefpane', '.kext')


class ExtractError(Exception):
    pass


def decode_text(data):
    # 메모장 '유니코드'(UTF-16) 저장본은 BOM 으로 알아본다
    if data[:2] in (b'\xff\xfe', b'\xfe\xff'):
        try:
            return data.decode('utf-16')
        except UnicodeDecodeError:
            pass
    for enc in ('utf-8-sig', 'cp949'):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            pass
    return data.decode('utf-8', errors='replace')


def xml_paragraphs(xml_bytes):
    """XML에서 문단(p) 단위로 글자(t)를 모은다. docx·hwpx·pptx 공통."""
    lines, cur = [], []
    for event, el in ET.iterparse(_bytes_io(xml_bytes), events=('end',)):
        tag = el.tag.rsplit('}', 1)[-1]
        if tag == 't':
            cur.append(''.join(el.itertext()))
        elif tag == 'p':
            line = ''.join(cur).strip()
            if line:
                lines.append(line)
            cur = []
            el.clear()  # 큰 문서에서 XML 트리가 메모리에 쌓이지 않게 비운다
    return '\n'.join(lines)


def _bytes_io(b):
    import io
    return io.BytesIO(b)


def _numbered(names, pattern):
    found = [(int(m.group(1)), n) for n in names for m in [re.search(pattern, n)] if m]
    return [n for _, n in sorted(found)]


def extract_xlsx(z):
    names = z.namelist()
    shared = []
    if 'xl/sharedStrings.xml' in names:
        root = ET.fromstring(hwpx.read_member(z, z.getinfo('xl/sharedStrings.xml')))
        for si in root:
            shared.append(''.join(t.text or '' for t in si.iter() if t.tag.endswith('}t')))
    out = []
    for i, sheet in enumerate(_numbered(names, r'xl/worksheets/sheet(\d+)\.xml$'), 1):
        out.append('[시트 %d]' % i)
        root = ET.fromstring(hwpx.read_member(z, z.getinfo(sheet)))
        for row in root.iter():
            if not row.tag.endswith('}row'):
                continue
            cells = []
            for c in row:
                if not c.tag.endswith('}c'):
                    continue
                kind = c.get('t')
                v = next((x.text for x in c if x.tag.endswith('}v')), None)
                if kind == 's' and v is not None:
                    idx = int(v)
                    if idx < 0 or idx >= len(shared):
                        raise ExtractError('파일이 손상되었거나 형식이 맞지 않습니다')
                    cells.append(shared[idx])
                elif kind == 'inlineStr':
                    cells.append(''.join(t.text or '' for t in c.iter() if t.tag.endswith('}t')))
                else:
                    cells.append(v or '')
            if any(cells):
                out.append('\t'.join(cells))
    return '\n'.join(out)


def extract(name, data):
    ext = os.path.splitext(name)[1].lower()
    if ext in TEXT_EXT:
        text = decode_text(data)
    elif ext == '.pdf':
        pages, used_ocr = _extract_pdf_pages_with_flag(data, require_header=False)
        if len(pages) > 1:
            text = '\n\n'.join('[%d쪽]\n%s' % (i + 1, p) for i, p in enumerate(pages))
        else:
            text = pages[0]
        if used_ocr:
            text = '[스캔 PDF — 문자 인식 결과. 오탈자가 있을 수 있으니 원본과 대조하세요]\n' + text
    elif ext in ('.docx', '.hwpx', '.pptx', '.xlsx'):
        try:
            with zipfile.ZipFile(_bytes_io(data)) as z:
                hwpx.check_zip(z)
                names = z.namelist()
                if ext == '.docx':
                    text = xml_paragraphs(hwpx.read_member(z, z.getinfo('word/document.xml')))
                elif ext == '.hwpx':
                    text = '\n'.join(
                        xml_paragraphs(hwpx.read_member(z, z.getinfo(n)))
                        for n in _numbered(names, r'Contents/section(\d+)\.xml$')
                    )
                elif ext == '.pptx':
                    text = '\n'.join(
                        '[슬라이드 %d]\n%s' % (i, xml_paragraphs(hwpx.read_member(z, z.getinfo(n))))
                        for i, n in enumerate(_numbered(names, r'ppt/slides/slide(\d+)\.xml$'), 1)
                    )
                else:
                    text = extract_xlsx(z)
        except ExtractError:
            raise
        except hwpx.FillError as e:
            raise ExtractError(str(e))
        except (zipfile.BadZipFile, zipfile.LargeZipFile, KeyError, ET.ParseError,
                IndexError, ValueError, RuntimeError, EOFError, zlib.error, NotImplementedError):
            raise ExtractError('파일이 손상되었거나 형식이 맞지 않습니다')
    elif ext == '.hwp':
        text = kordoc_convert(data, ext)
    elif ext in IMAGE_EXT:
        text = read_image(data, ext)
    else:
        raise ExtractError('지원하지 않는 형식입니다 (%s)' % (ext or '확장자 없음'))
    text = text.strip()
    if not text:
        raise ExtractError('읽을 수 있는 글자가 없습니다')
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS] + '\n…(너무 길어서 뒷부분 생략)'
    return text


_RF_PAGE_MARK = re.compile(r'^\[\d+쪽\]$')
# 그 자체로 쪽번호인 줄(- 6 -, 제 6 쪽, 6쪽, 페이지 6, page 6/14). 위치와 상관없이 지운다.
_RF_PAGE_NUM = re.compile(r'^(?:[-–—]\s*\d{1,4}\s*[-–—]|제?\s*\d{1,4}\s*(?:쪽|페이지)(?:\s*/\s*\d{1,4}\s*(?:쪽|페이지)?)?'
                          r'|(?:페이지|쪽|page|p\.)\s*\d{1,4}(?:\s*/\s*\d{1,4})?)$', re.I)
# 6/14 처럼 날짜와 구별되지 않는 꼴은 쪽 경계에서 분모가 3쪽 이상 같을 때만 쪽번호로 본다
_RF_FRACTION = re.compile(r'^(\d{1,4})\s*/\s*(\d{1,4})$')
# 머리말·꼬리말로 보지 않는 줄: 문답·짧은 답변·진술, 숫자·금액·날짜뿐인 줄
_RF_KEEP = re.compile(
    r'^(?:문|답|질문|답변)\b'
    r'|^(?:예|네|아니(?:오|요)|아닙니다|그렇습니다|맞습니다|모릅니다|없습니다|있습니다'
    r'|기억(?:이\s*)?나지\s*않습니다|기억\s*안\s*납니다|기억나지\s*않음|기억\s*없습니다|기억\s*없음'
    r'|그런\s*적\s*(?:없습니다|없어요|없음)|사실(?:이|과)\s*(?:아닙니다|다릅니다|다름)'
    r'|부인합니다|인정합니다|모르겠습니다|잘\s*모르겠습니다|해당\s*없음|없음)[.!]?$'
    r'|^[\d\s,.\-~:/()원만억천%년월일시분초]+$'
)
_RF_EDGE = 2  # 쪽마다 위·아래 몇 줄을 머리말·꼬리말 자리로 볼지
_RF_FF = '\ue000쪽나눔\ue000'  # 쪽 나눔 문자(\x0c)는 strip() 에 지워지므로 표지로 바꿔 둔다


def extract_with_precheck(name, data):
    """파일 첨부·프로젝트 폴더가 함께 쓰는 자료 읽기: 글자를 뽑고, 색인·모델 투입 전에 스킬 점검(색인 표식 위조·AI 지시문 의심 줄)을 붙여 돌려준다.
    원문 글자는 바꾸지 않는다. 막을지(차단)·사람 확인을 받을지(확인 필요)는 화면이 정한다."""
    text = extract(name, data)
    return {'text': text, 'precheck': skills.precheck(text, NODE)}


def refine_record_text(text):
    """AI 요약 없이 사건기록 텍스트의 반복 머리말·쪽번호·공백 노이즈만 규칙 기반으로 정리한다(원문은 그대로 두고 사본을 만든다).

    반복 줄은 쪽 경계([N쪽] 표지 또는 쪽 나눔 문자)의 위·아래 _RF_EDGE 줄에서, 3쪽 이상·절반 이상의 쪽에 되풀이될 때만 지운다.
    쪽 구분이 없는 글에서는 반복 줄을 지우지 않는다(같은 답변·금액이 여러 번 나오는 문답을 지우지 않도록).
    지운 줄은 'removed' 목록으로 돌려줘 사용자가 확인할 수 있게 한다."""
    raw_chars = len(text or '')
    norm = (text or '').replace('\r\n', '\n').replace('\r', '\n').replace('\x0c', '\n' + _RF_FF + '\n')
    lines = [re.sub(r'[ \t\u3000]+', ' ', ln).strip() for ln in norm.split('\n')]

    # 쪽 나누기: 쪽 표지·쪽 나눔 문자 사이의 내용 줄 번호 목록
    pages, cur = [], []
    for i, s in enumerate(lines):
        if s == _RF_FF or _RF_PAGE_MARK.match(s):
            if cur:
                pages.append(cur)
            cur = []
        elif s:
            cur.append(i)
    if cur:
        pages.append(cur)
    edges = [set(p[:_RF_EDGE] + p[-_RF_EDGE:]) for p in pages]

    drop = {}  # 줄 번호 → 종류
    for i, s in enumerate(lines):
        if s and s != _RF_FF and _RF_PAGE_NUM.match(s):
            drop[i] = '쪽번호'
    if len(pages) >= 3:
        need = max(3, (len(pages) + 1) // 2)
        fracs, seen = {}, {}
        for pi, edge in enumerate(edges):
            for i in edge:
                s = lines[i]
                if i in drop:
                    continue
                m = _RF_FRACTION.match(s)
                if m:
                    fracs.setdefault(m.group(2), {}).setdefault(pi, set()).add(int(m.group(1)))
                elif 2 <= len(s) <= 60 and not _RF_KEEP.search(s):
                    seen.setdefault(s, set()).add(pi)
        header = {s for s, ps in seen.items() if len(ps) >= need}
        # N/M 쪽번호: 같은 분모가 충분히 많은 쪽 경계에 있고, 분자가 쪽마다 바뀌어야(쪽 세기) 한다.
        # 모든 쪽에 똑같이 찍힌 '5/14' 같은 날짜 줄은 쪽번호가 아니다.
        totals = {d for d, ps in fracs.items()
                  if len(ps) >= need and len(set().union(*ps.values())) >= 2
                  and all(n <= int(d) for ns in ps.values() for n in ns)}
        for edge in edges:
            for i in edge:
                s = lines[i]
                m = _RF_FRACTION.match(s)
                if m and m.group(2) in totals:
                    drop[i] = '쪽번호'
                elif s in header:
                    drop[i] = '머리말·꼬리말'

    out, blank_run, removed = [], 0, {}
    for i, s in enumerate(lines):
        if s == _RF_FF:
            s = ''
        if not s:
            blank_run += 1
            if blank_run <= 1 and out:
                out.append('')
            continue
        if i in drop:
            key = (drop[i], s if drop[i] != '쪽번호' else '')
            removed[key] = removed.get(key, 0) + 1
            continue
        blank_run = 0
        out.append(s)
    clean = '\n'.join(out).strip()
    return {
        'text': clean,
        'rawChars': raw_chars,
        'cleanChars': len(clean),
        'removedLines': sum(removed.values()),
        'removed': [{'kind': k, 'text': t, 'count': n} for (k, t), n in removed.items()],
    }


def _win_ocr(data, ext, pos):
    """윈도우 내장 문자 인식(winredact.ps1 ocr)으로 읽고 macOS imgocr 와 같은 모양의 글로 바꾼다"""
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, 'src' + ext)
        out_json = os.path.join(d, 'ocr.json')
        with open(src, 'wb') as f:
            f.write(data)
        try:
            r = subprocess.run(POWERSHELL + [WINREDACT, 'ocr', src, out_json, '200'], capture_output=True, timeout=1800)
        except subprocess.TimeoutExpired:
            raise ExtractError('문자 인식이 30분이 넘게 걸려 멈췄어요. 스캔 PDF를 몇 쪽씩 나눠서 넣어 주세요')
        try:
            with open(out_json, encoding='utf-8-sig') as jf:
                pages = json.load(jf)['pages']
        except (OSError, ValueError):
            raise ExtractError('문자 인식 실패: ' + r.stderr.decode('utf-8', errors='replace').strip()[-300:])
    out = []
    for i, pg in enumerate(pages):
        if len(pages) > 1:
            out.append('[%d쪽]' % (i + 1))
        for l in pg['lines']:
            x, _, w, _ = l['box']
            tag = '[오른쪽] ' if x > 0.45 else '[왼쪽] ' if x + w < 0.55 else '[가운데] ' if abs(x + w / 2 - 0.5) < 0.08 else '[오른쪽] ' if x + w / 2 > 0.5 else '[왼쪽] '
            out.append((tag if pos else '') + l['text'])
    return '\n'.join(out).strip()


def ocr(data, ext, pos=False):
    if WIN:
        return _win_ocr(data, ext, pos)
    with tempfile.NamedTemporaryFile(suffix=ext) as f:
        f.write(data)
        f.flush()
        try:
            r = subprocess.run([IMGOCR, f.name] + (['--pos'] if pos else []), capture_output=True, timeout=900)
        except subprocess.TimeoutExpired:
            raise ExtractError('문자 인식이 15분이 넘게 걸려 멈췄어요. 스캔 PDF를 몇 쪽씩 나눠서 넣어 주세요')
    if r.returncode == 2:
        raise ExtractError('이미지를 열 수 없습니다')
    return r.stdout.decode('utf-8', errors='replace').strip()


# ---------- 문자 인식(OCR) 결과 정제 ----------
# 스캔본은 줄바꿈 자리에서 어절이 끊겨("넣었 습니다") 인용문이 오염되고, 깨진 문자·〃(따옴표 오인)가 섞인다.
# 맞는 글을 망가뜨리면 안 되므로 규칙은 보수적으로: 혼자 설 수 없는 어미·조사 조각만 앞 글자에 붙인다.
_OCR_JUNK_RE = re.compile('[\ufffd\ufeff\x00-\x08\x0b\x0c\x0e-\x1f\ue000-\uf8ff]')
_OCR_DITTO_RE = re.compile('(?<=[가-힣A-Za-z0-9])\u3003|\u3003(?=[가-힣A-Za-z0-9])')
# 은·이·가·도·만·과·의·다 는 혼자 쓰이는 낱말('은메달', '이 사건', '만 원')이 있어 목록에서 뺀다
_OCR_PIECES = '었습니다|였습니다|습니다|습니까|니다|니까|에게서|에게|에서|으로|께서|로|를|는'
_OCR_AFTER = r'(?=$|[\s.,!?;:\'"\u2018\u2019\u201c\u201d)\]」』}·…])'
# 줄바꿈으로 끊긴 경우, 다음 줄 앞의 위치 표시([왼쪽] 등, 위치 형식 글)는 붙이면서 버린다
_OCR_GAP = r'(?:[ \t]+|[ \t]*\n[ \t]*(?:\[(?:왼쪽|오른쪽|가운데)\] )?)'
_OCR_SPLIT_RE = re.compile('([가-힣])' + _OCR_GAP + '(' + _OCR_PIECES + ')' + _OCR_AFTER, re.M)
_OCR_SPLIT_DA_RE = re.compile('([었았였했겠됐셨렸켰쳤졌])' + _OCR_GAP + '(다)' + _OCR_AFTER, re.M)


def clean_ocr_text(text):
    """OCR 로 얻은 글만 정리한다(디지털 PDF·HWP·텍스트에는 쓰지 않는다): 깨진 문자 제거, 〃→", 어절 가운데 공백 붙이기"""
    if not text:
        return text
    text = _OCR_JUNK_RE.sub('', text)
    text = _OCR_DITTO_RE.sub('"', text)
    # 앞 조각이 방금 붙어 또 붙일 수 있으므로(예: "넣었 습니다") 두 규칙을 각각 한 번씩 적용한다
    text = _OCR_SPLIT_RE.sub(lambda m: m.group(1) + m.group(2), text)
    return _OCR_SPLIT_DA_RE.sub(lambda m: m.group(1) + m.group(2), text)


VISION_PROMPT = """이 이미지에 무엇이 보이는지 조사 기록용으로 짧게 설명하라. 글자 내용은 따로 문자 인식으로 옮기므로 옮겨 쓰지 않는다.
1. 첫 줄: 이미지 종류. 예: 카카오톡 대화 캡처, 문자 메시지 캡처, 문서 사진, 현장 사진, 영수증, 포스터.
2. 보이는 것: 사람(수, 옷차림, 자세, 행동), 장소, 사물, 그림·캐릭터, 표시나 표지판. 대화 캡처이면 앱 종류, 대화방 이름, 프로필 사진 여부, 사진·이모티콘 같은 글자가 아닌 메시지만 쓴다.
3. 확인할 점: 잘림, 흐림, 편집 흔적처럼 보이는 부분이 있으면 쓴다. 없으면 쓰지 않는다.
보이는 것만 쓴다. 누구인지, 감정, 의도, 잘잘못, 말풍선이 누구 것인지는 추측하지 않는다. 5~10줄로 쓴다.

참고 — 이미지에서 읽힌 글자:
"""


NATIVE_VISION_RE = re.compile(r'^(?:gemma4|qwen3\.5)(?:[:/-]|$)', re.I)
NATIVE_VISION_PREF = ('gemma4:26b-a4b-it-qat', 'gemma4:12b-it-qat', 'qwen3.5:9b', 'gemma4:e4b-it-qat')


def _ollama_names(path):
    try:
        with urllib.request.urlopen(OLLAMA + path, timeout=3) as r:
            return [m.get('name') for m in json.load(r).get('models', []) if m.get('name')]
    except Exception:
        return []


def pick_vision_model():
    """이미지 설명에 쓸 (모델명, 네이티브 여부)를 고른다.
    1) 전용 이미지 AI(qwen3-vl)가 있으면 그것을 쓴다.
    2) 없으면 이미 메모리에 올라온(또는 설치된) gemma4·qwen3.5 의 네이티브 비전으로 자동 폴백한다."""
    installed = _ollama_names('/api/tags')
    if not installed:
        return None, False
    if VISION_MODEL in installed:
        return VISION_MODEL, False
    # 이미 메모리에 올라온 네이티브 비전 모델이 있으면 모델 교체 없이 그대로 쓴다
    for m in _ollama_names('/api/ps'):
        if NATIVE_VISION_RE.match(m):
            return m, True
    for pref in NATIVE_VISION_PREF:
        if pref in installed:
            return pref, True
    for m in installed:
        if NATIVE_VISION_RE.match(m):
            return m, True
    return None, False


def _to_jpeg(data, ext):
    """Ollama 가 직접 못 읽는 이미지 형식은 JPEG 로 바꾼다(맥: sips, 윈도우: System.Drawing)."""
    with tempfile.TemporaryDirectory() as d:
        src, dst = os.path.join(d, 'img' + ext), os.path.join(d, 'img.jpg')
        with open(src, 'wb') as f:
            f.write(data)
        if WIN:
            ps = ('Add-Type -AssemblyName System.Drawing; '
                  '$im=[System.Drawing.Image]::FromFile($env:LOCAL_AI_SRC); '
                  'try { $im.Save($env:LOCAL_AI_DST, [System.Drawing.Imaging.ImageFormat]::Jpeg) } '
                  'finally { $im.Dispose() }')
            r = subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps],
                               capture_output=True, timeout=60,
                               env=dict(os.environ, LOCAL_AI_SRC=src, LOCAL_AI_DST=dst))
        else:
            r = subprocess.run(['/usr/bin/sips', '-s', 'format', 'jpeg', src, '--out', dst],
                               capture_output=True, timeout=60)
        if r.returncode != 0 or not os.path.isfile(dst):
            raise ExtractError('이미지 형식(%s) 변환 실패' % ext)
        with open(dst, 'rb') as f:
            return f.read()


def _env_int(name, default=0):
    raw = (os.environ.get(name) or '').strip()
    try:
        v = int(raw)
        return v if v > 0 else default
    except ValueError:
        return default


def describe_image(data, ext, ocr_text, model_info=None):
    """이미지 AI(전용 qwen3-vl 또는 gemma4·qwen3.5 네이티브 비전)로 이미지 내용을 글로 정리한다."""
    model_name, native = model_info or pick_vision_model()
    if not model_name:
        raise ExtractError('사용할 수 있는 이미지 AI 모델이 없습니다')
    if ext in ('.heic', '.tif', '.tiff', '.bmp', '.webp', '.gif'):
        data = _to_jpeg(data, ext)
    options = {'temperature': 0, 'num_predict': 600}
    threads = _env_int('LOCAL_AI_THREADS', 0)
    if threads:
        options['num_thread'] = threads
    body = {'model': model_name, 'stream': False, 'think': False, 'options': options,
            'messages': [{'role': 'user', 'content': VISION_PROMPT + (ocr_text or '(글자 없음)'),
                          'images': [base64.b64encode(data).decode()]}]}
    if native:
        # 네이티브 비전 호출도 대화창과 같은 num_ctx 를 명시해야 기본 4096 으로 모델이 재로드(1~2분 멈춤)되지 않는다.
        options['num_ctx'] = _env_int('OLLAMA_CONTEXT_LENGTH', int(OLLAMA_ENV['OLLAMA_CONTEXT_LENGTH']))
    else:
        options['num_ctx'] = 8192
        body['keep_alive'] = '1m'  # 별도 VL 모델은 메모리를 아끼려 1분 뒤 내려놓는다
    req = urllib.request.Request(OLLAMA + '/api/chat', json.dumps(body).encode(), {'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=600) as r:
        return json.load(r)['message']['content'].strip()


def read_image(data, ext):
    """이미지 → 글: 문자 인식(정확한 철자) + 이미지 AI 설명(구조·장면). 둘 다 SSD 안에서만 처리한다."""
    text = clean_ocr_text(ocr(data, ext, pos=True))  # 위치 표시([왼쪽] 등)는 그대로 둔 채 글자만 정리
    parts = []
    model_info = pick_vision_model()
    if model_info[0]:
        try:
            parts.append('[이미지 설명 — 이미지 AI(%s)가 본 장면이라 원본 이미지와 대조 필요]\n%s' % (
                model_info[0], describe_image(data, ext, text, model_info)))
        except Exception as e:
            parts.append('[이미지 AI 정리 실패: %s]' % e)
    if text:
        parts.append('[이미지 속 글자 — 문자 인식 원문, 위에서 아래 순서. [왼쪽]/[오른쪽]은 화면 위치로, '
                     '대화 캡처라면 [오른쪽]은 캡처한 사람, [왼쪽]은 상대방의 말풍선이다]\n' + text)
    if not parts:
        raise ExtractError('이미지에서 글자를 찾지 못했습니다(이미지 AI가 설치되면 사진 내용도 읽을 수 있어요)')
    return '\n\n'.join(parts)


def kordoc_convert(data, ext):
    """kordoc CLI로 문서를 마크다운으로 변환한다(구형 .hwp 등)."""
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, 'doc' + ext), os.path.join(d, 'doc.md')
        with open(src, 'wb') as f:
            f.write(data)
        env = dict(os.environ, KORDOC_OFFLINE='1')
        if not (os.path.isfile(NODE) and os.path.isfile(KORDOC_CLI)):
            raise ExtractError('이 PC에 구형 한글(.hwp) 문서를 읽는 도구(Node.js·kordoc)가 없어 읽지 못했어요. '
                               '한글에서 "다른 이름으로 저장 → HWPX"로 바꿔 넣거나, 맥이면 Node.js 를 설치한 뒤 '
                               '"cd mcp && npm ci --ignore-scripts"를 실행해 주세요')
        try:
            subprocess.run([NODE, KORDOC_CLI, src, '-o', out], capture_output=True, timeout=180, env=env)
        except OSError as e:
            raise ExtractError('구형 한글(.hwp) 문서를 읽는 도구를 실행하지 못했어요(%s). 한글에서 HWPX로 저장해 넣어 주세요' % e.strerror)
        except subprocess.TimeoutExpired:
            raise ExtractError('문서를 읽는 데 3분이 넘게 걸려 멈췄어요. 한글에서 hwpx로 다시 저장하거나 나눠서 넣어 주세요')
        if not os.path.exists(out):
            raise ExtractError('문서를 읽지 못했습니다(배포용·암호 문서일 수 있어요)')
        with open(out, encoding='utf-8') as f:
            return f.read()


EXPORT_LABELS = {'qa_reporter': '신고인 문답조서', 'qa_respondent': '피신고인 문답조서', 'qa_written': '서면 문답조서',
                 'report': '조사결과보고서', 'precheck': '사전조사 결과보고서', 'reason': '이유문', 'analysis': '신고서 분석'}


def record_rows(text):
    """조사기록목록 마크다운 표 → [[번호, 기록명, 작성자, 작성일, 쪽수], ...]"""
    rows = []
    for line in text.split('\n'):
        if not line.strip().startswith('|') or re.fullmatch(r'\s*\|[\s:|-]+\|?\s*', line):
            continue
        cells = [c.strip() for c in line.strip().strip('|').split('|')]
        if '기록명' in ''.join(cells) or len(cells) < 2:
            continue
        cells = (cells + [''] * 5)[:5]
        cells[0] = str(len(rows) + 1)
        cells[4] = '' if '확인' in cells[4] else cells[4]
        rows.append(cells)
    return rows


_PDF_MIN_CHARS = 30


def _pdf_meaningful_len(text):
    """쪽 번호('- 1 -', '1 / 10')와 공백을 제외한 실질 글자 수를 센다."""
    t = re.sub(r'\[\d+쪽\]', '', text or '')
    t = re.sub(r'(?:^|\n)\s*[-–—]?\s*\d{1,4}\s*[-–—]?\s*(?=\n|$)', '', t)
    t = re.sub(r'\d{1,4}\s*/\s*\d{1,4}', '', t)
    t = re.sub(r'\s+', '', t)
    return len(t)


def _extract_pdf_pages_with_flag(data, require_header=False):
    """PDF 에서 쪽별 텍스트와 OCR 사용 여부를 뽑는다(디지털 PDF 우선, 스캔·혼합·쪽번호만 있는 쪽은 OCR 로 보충)."""
    if require_header and not data.startswith(b'%PDF'):
        raise ExtractError('PDF 파일만 올릴 수 있어요')
    total_pages = dismiss.pdf_page_count(data)
    if WIN:
        try:
            text = kordoc_convert(data, '.pdf')
        except ExtractError:
            text = ''
        pages = dismiss.split_pages_text(text) if re.sub(r'\[\d+쪽\]|\s', '', text) else []
    else:
        with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
            f.write(data)
            f.flush()
            r = subprocess.run([PDFTEXT, f.name], capture_output=True, timeout=120)
        text = r.stdout.decode('utf-8', errors='replace')
        pages = dismiss.split_pages_text(text) if re.sub(r'\[\d+쪽\]|\s', '', text) else []
    # 전체 스캔본, 쪽 수 부족, 빈 쪽, 쪽번호·워터마크만 있는 저밀도 쪽(< 30자)이 있으면 OCR 로 보충한다
    need_ocr = (not pages) or (total_pages > 0 and len(pages) < total_pages) or any(_pdf_meaningful_len(p) < _PDF_MIN_CHARS for p in pages)
    used_ocr = False
    if need_ocr:
        ocr_err = None
        try:
            ocr_pages = [clean_ocr_text(p) for p in dismiss.split_pages_text(ocr(data, '.pdf'))]
        except ExtractError as e:
            ocr_err = e
            ocr_pages = []
        except Exception:
            ocr_pages = []
        if not pages:
            if ocr_err and not ocr_pages:
                raise ocr_err
            pages = ocr_pages
            if pages and any(_pdf_meaningful_len(p) > 0 for p in pages):
                used_ocr = True
        elif ocr_pages:
            n = max(len(pages), len(ocr_pages))
            merged = []
            for idx in range(n):
                dig = pages[idx] if idx < len(pages) else ''
                sc = ocr_pages[idx] if idx < len(ocr_pages) else ''
                if _pdf_meaningful_len(dig) >= _PDF_MIN_CHARS:
                    merged.append(dig)
                elif _pdf_meaningful_len(sc) > _pdf_meaningful_len(dig):
                    merged.append(sc)
                    used_ocr = True
                else:
                    merged.append(dig)
            pages = merged
        elif ocr_err and not any(_pdf_meaningful_len(p) >= _PDF_MIN_CHARS for p in pages):
            raise ocr_err
    if not pages or not any(p.strip() for p in pages):
        raise ExtractError('PDF에서 글자를 찾지 못했습니다')
    return pages, used_ocr


def extract_pdf_pages(data):
    """PDF 에서 쪽별 텍스트 목록(['1쪽 내용', '2쪽 내용', ...])을 뽑는다(디지털 PDF 우선, 혼합 PDF 의 스캔 쪽은 OCR 로 보충)."""
    return _extract_pdf_pages_with_flag(data, require_header=True)[0]


def validate_hwpx_files(files):
    """만든 HWPX 를 kordoc validate 로 한 번 더 검사한다. 한컴독스가 거부할 구조 문제를 저장 단계에서 잡으려는 것.
    실패하면 만든 파일을 모두 지우고 hwpx.FillError 를 낸다(화면에 r.error 로 보인다).
    node·kordoc 이 없으면 검사를 건너뛰고 경고만 남긴다(윈도우 번들에는 둘 다 들어 있다)."""
    if not (os.path.isfile(NODE) and os.path.isfile(KORDOC_CLI)):
        print('경고: Node.js·kordoc 이 없어 한글 파일 구조 검사(kordoc validate)를 건너뜁니다', file=sys.stderr)
        return
    env = dict(os.environ, KORDOC_OFFLINE='1')  # 오프라인 잠금(NODE_OPTIONS)은 os.environ 에 이미 들어 있어 함께 간다
    for f in files:
        if not str(f).lower().endswith('.hwpx'):
            continue
        try:
            r = subprocess.run([NODE, KORDOC_CLI, 'validate', f], capture_output=True, timeout=30, env=env)
        except (OSError, subprocess.TimeoutExpired) as e:
            print('경고: kordoc validate 를 실행하지 못해 건너뜁니다(%s)' % (getattr(e, 'strerror', None) or type(e).__name__), file=sys.stderr)
            return
        if r.returncode != 0:
            msg = (r.stderr + r.stdout).decode('utf-8', errors='replace')
            lines = [l.strip() for l in msg.splitlines() if l.strip()]
            first = re.sub(r'^\[kordoc\]\s*', '', lines[-1] if len(lines) > 1 else (lines[0] if lines else '알 수 없는 오류'))[:200]
            for g in files:
                try:
                    os.unlink(g)
                except OSError:
                    pass
            raise hwpx.FillError('한글 파일 구조 검사(kordoc validate)에 실패했어요: ' + first)


def export_docs(req):
    """업무 결과물을 기관 양식 hwpx 로 만들고 구조 검사까지 마친다."""
    files = _export_docs_build(req)
    validate_hwpx_files(files)
    return files


def _export_docs_build(req):
    """업무 결과물을 기관 양식 hwpx 로 만든다. 저장 위치: 프로젝트 폴더(지정 시) 또는 LocalLLM/outputs/사건별"""
    kind, meta = req['kind'], req.get('meta') or {}
    folder = allowed_folder(req.get('folder')) if req.get('folder') else None
    base = os.path.join(folder, '로컬AI_출력') if folder else os.path.join(hwpx.OUTPUTS, hwpx.safe_name(meta.get('caseNo') or meta.get('caseName') or '사건번호 미입력'))
    stamp = time.strftime('%m%d_%H%M')

    def path(label):
        p = os.path.join(base, hwpx.safe_name(label) + '_' + stamp + '.hwpx')
        n = 2
        while os.path.exists(p):
            p = os.path.join(base, '%s_%s(%d).hwpx' % (hwpx.safe_name(label), stamp, n))
            n += 1
        return p
    label = EXPORT_LABELS[kind]
    if kind.startswith('qa_'):
        person = (meta.get('person') or '').strip()
        out_p = path(label + ('_' + person if person else ''))
        qa_text = hwpx.qa_for_form(req['text'])  # 스킬 형식(문 1. / 답 :) → 양식 형식(문 / 답)
        if templates_mgr.has_custom(kind):
            return [templates_mgr.fill_custom(kind, qa_text, meta, out_p)]
        return [hwpx.fill_qa(kind, qa_text, meta, out_p)]
    if kind in ('report', 'precheck'):
        slots = req.get('slots') or {}
        out_p = path(label)
        if templates_mgr.has_custom(kind):
            # export_body_text 와 동일하게 해시 검증된 slots 만 사용하되, 출력은 표준 장절 순서(REPORT_SLOTS)대로 배치한다
            body_text = '\n\n'.join(str(slots[k]) for k in hwpx.ordered_slot_keys(kind, slots) if k != 'records' and slots[k] is not None and str(slots[k]))
            files = [templates_mgr.fill_custom(kind, body_text, meta, out_p)]
        else:
            files = [hwpx.fill_report(kind, slots, meta, out_p, req.get('sources'))]  # 첨부 자료 이름: [자료명] → 각주
        rows = record_rows(slots.get('records', ''))
        if rows:
            files.append(hwpx.fill_record_list(rows, meta, path('조사기록목록')))
        return files
    if kind == 'analysis':
        return [hwpx.fill_plain('신고서 분석 결과', req['text'], meta, path(label))]
    if kind == 'reason':
        if templates_mgr.has_custom('reason'):
            return [templates_mgr.fill_custom('reason', pt['text'], meta, path(label + '_' + pt.get('title', '').replace(' 이유문', ''))) for pt in req.get('parts', [])]
        return [hwpx.fill_reason(pt['text'], meta, path(label + '_' + pt.get('title', '').replace(' 이유문', ''))) for pt in req.get('parts', [])]
    raise ValueError('알 수 없는 문서 종류: %s' % kind)


STATE_LOCK = threading.Lock()
STATE_ERROR = '대화 기록을 불러오지 못했어요. 기록을 지키려고 저장을 멈췄어요. 저장 장치 연결을 확인한 뒤 다시 시도해 주세요.'


class StateError(Exception):
    pass


MAX_STATE_BYTES = 200 * 1024 * 1024
STATE_BACKUPS = 3  # state.json.bak(가장 최근) · .bak2 · .bak3


class StateConflict(Exception):
    """다른 창이 먼저 저장했거나(rev 불일치) 대화 수가 한꺼번에 줄어든 저장 요청. 409 로 돌려준다."""
    def __init__(self, msg, rev, kind):
        super().__init__(msg)
        self.rev, self.kind = rev, kind


def _backup_paths():
    return [STATE + '.bak'] + [STATE + '.bak%d' % i for i in range(2, STATE_BACKUPS + 1)]


def validate_state(state):
    if not isinstance(state, dict) or not all(isinstance(state.get(k), list) for k in ('projects', 'chats')):
        raise ValueError('대화 기록의 형식이 올바르지 않아요.')


def _read_state(path):
    with open(path, encoding='utf-8') as f:
        state = json.load(f)
    validate_state(state)
    return state


def _read_state_with_retry(path):
    # 백신 등의 일시적인 잠금을 내용 손상으로 취급하면 정상 기록까지 옮기게 된다.
    for attempt in range(5):
        try:
            return _read_state(path)
        except FileNotFoundError:
            raise
        except OSError as e:
            if attempt == 4:
                raise StateError('대화 기록 파일을 일시적으로 읽지 못했어요. 파일이 잠겨 있거나 저장 장치에 접근할 수 없어요. 잠시 뒤 다시 시도해 주세요.') from e
            time.sleep(0.05 * (attempt + 1))


def _replace_state_file(src, dst):
    # 윈도우에서 백신 등이 잠깐 파일을 열고 있으면 닫힐 때까지 짧게 기다린다.
    for attempt in range(5):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == 4:
                raise
            time.sleep(0.05 * (attempt + 1))


def _cleanup_state_temps():
    folder = os.path.dirname(STATE)
    for name in os.listdir(folder):
        if name == 'state.json.tmp' or (name.startswith('state.json.tmp-') and name.endswith('.tmp')):
            try:
                os.unlink(os.path.join(folder, name))
            except OSError:
                pass  # 잠긴 파일 때문에 정상 기록 저장까지 막지 않는다.


def _write_state_file(state, destination):
    # 같은 폴더에 써야 바꿔 넣기가 같은 장치 안에서 끝난다. 바꿔 넣기 전에는 꼭 닫는다.
    fd, tmp = tempfile.mkstemp(prefix='state.json.tmp-', suffix='.tmp', dir=os.path.dirname(STATE))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(state, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        _replace_state_file(tmp, destination)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def _archive_corrupt_state(path):
    stamp = time.strftime('%Y%m%d-%H%M%S')
    corrupt = os.path.join(os.path.dirname(STATE), 'state.corrupt-' + stamp + '.json')
    # 본 기록과 백업이 함께 깨져도 각각 보관해 수동 복구할 원본을 지킨다.
    number = 1
    while os.path.exists(corrupt):
        corrupt = os.path.join(os.path.dirname(STATE), 'state.corrupt-%s-%d.json' % (stamp, number))
        number += 1
    _replace_state_file(path, corrupt)


def _load_state_locked():
    backup = STATE + '.bak'
    try:
        return _read_state_with_retry(STATE), False
    except FileNotFoundError:
        folder = os.path.dirname(STATE)
        # 이전 버전이 깨진 파일만 옮기고 멈춘 경우에도 복구 안내를 띄운다.
        damaged = os.path.isdir(folder) and any(
            n.startswith('state.corrupt-') and n.endswith('.json') for n in os.listdir(folder))
        if not os.path.lexists(STATE) and not os.path.lexists(backup) and not damaged:
            return {'projects': [], 'chats': []}, False
    except ValueError:
        _archive_corrupt_state(STATE)
    # 백업으로 되돌린 경우(True)와 대화가 전부 사라져 빈 기록으로 시작한 경우('empty')를 나눈다.
    # 화면이 빈 기록을 "일부만 빠졌다"고 잘못 안내하지 않게 하려는 것이다.
    recovered, state = 'empty', {'projects': [], 'chats': []}
    for b in _backup_paths():  # 가장 최근 세대부터 차례로 시도한다
        try:
            state = _read_state_with_retry(b)
            recovered = True
            break
        except FileNotFoundError:
            continue
        except ValueError:
            _archive_corrupt_state(b)
    # 빈 기록도 저장해야 예전 손상 흔적 때문에 다음 읽기에서 복구를 되풀이하지 않는다.
    _cleanup_state_temps()
    _write_state_file(state, STATE)
    return state, recovered


def load_state(with_recovery=False):
    with STATE_LOCK:
        try:
            state, recovered = _load_state_locked()
        except OSError as e:
            raise StateError(STATE_ERROR) from e
        if with_recovery and recovered:
            # True 는 .bak 복구, 'empty' 는 빈 기록으로 새로 시작(화면과 정한 약속).
            return {**state, '_stateRecovered': recovered}
        return state


def _copy_state_file(src, destination):
    """이미 검증된 state.json 을 JSON 재직렬화 없이 그대로 백업해 대용량 기록 저장 시간을 줄인다."""
    fd, tmp = tempfile.mkstemp(prefix='state.json.tmp-', suffix='.tmp', dir=os.path.dirname(STATE))
    try:
        with open(src, 'rb') as sf, os.fdopen(fd, 'wb') as df:
            shutil.copyfileobj(sf, df, 1024 * 1024)
            df.flush()
            os.fsync(df.fileno())
        _replace_state_file(tmp, destination)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def save_state(state):
    """기록을 저장하고 새 rev 를 돌려준다.

    - rev: 들어온 기록에 rev 가 있으면 지금 파일의 rev 와 같아야 한다(다른 창·늦게 도착한 낡은 저장이 새 기록을 덮지 않게).
    - 대화 수 급감: 대화가 2개 이상 한꺼번에 줄거나 0개가 되는 저장은 _shrinkOk(화면에서 사용자가 지운 경우)가 없으면 거절한다.
    - 백업: 저장 전 기록을 .bak 으로 두고 이전 백업은 .bak2·.bak3 으로 밀어 3세대를 남긴다."""
    validate_state(state)
    shrink_ok = state.get('_shrinkOk') is True
    # 복구 안내·삭제 허용 표시는 응답·요청에만 쓰고 기록 파일에 섞이지 않게 한다.
    state = {k: v for k, v in state.items() if k not in ('_stateRecovered', '_shrinkOk')}
    with STATE_LOCK:
        try:
            current, _ = _load_state_locked()
            cur_rev = current.get('rev') if isinstance(current.get('rev'), int) else 0
            if 'rev' in state and state['rev'] != cur_rev:
                raise StateConflict('다른 창(또는 탭)에서 대화 기록이 먼저 저장됐어요. 이 창의 변경은 저장하지 않았어요. '
                                    '새로 고침한 뒤 다시 해 주세요.', cur_rev, 'rev')
            cur_n, new_n = len(current.get('chats') or []), len(state['chats'])
            if not shrink_ok and new_n < cur_n and (cur_n - new_n >= 2 or new_n == 0):
                raise StateConflict('저장하려는 기록의 대화 수가 %d개에서 %d개로 한꺼번에 줄어 저장을 막았어요(화면 오류 의심). '
                                    '새로 고침해 기록을 확인해 주세요.' % (cur_n, new_n), cur_rev, 'shrink')
            state['rev'] = cur_rev + 1
            _ensure_private_dir(os.path.dirname(STATE))
            _cleanup_state_temps()
            if os.path.exists(STATE):
                backups = _backup_paths()
                for older, newer in zip(reversed(backups[1:]), reversed(backups[:-1])):
                    if os.path.exists(newer):
                        _replace_state_file(newer, older)
                _copy_state_file(STATE, backups[0])
            _write_state_file(state, STATE)
            return state['rev']
        except OSError as e:
            raise StateError('대화 기록을 저장하지 못했어요. 저장 장치 연결을 확인해 주세요.') from e


CORRUPT_KEEP_DAYS = 30  # 깨진 기록 사본은 30일 지나면 지운다
CORRUPT_KEEP_COUNT = 3  # 기간 안이어도 가장 최근 3개만 남긴다
_CORRUPT_RE = re.compile(r'^state\.corrupt-(\d{8}-\d{6})(?:-(\d+))?\.json$')


def _corrupt_copies():
    """(만든 시각, 순번, 경로) 목록, 최신순. 이름의 날짜를 쓰고 읽지 못하면 수정 시각을 쓴다."""
    folder = os.path.dirname(STATE)
    out = []
    try:
        names = os.listdir(folder)
    except OSError:
        return out
    for n in names:
        m = _CORRUPT_RE.match(n)
        if not m:
            continue
        path = os.path.join(folder, n)
        try:
            ts = time.mktime(time.strptime(m.group(1), '%Y%m%d-%H%M%S'))
        except (ValueError, OverflowError):
            try:
                ts = os.path.getmtime(path)
            except OSError:
                continue
        out.append((ts, int(m.group(2) or 0), path))
    out.sort(reverse=True)
    return out


def prune_corrupt_copies(now=None):
    """깨진 기록 사본 정리: 보관 기간이 지났거나 최근 3개 밖인 것을 지운다. state.json 과 .bak* 는 건드리지 않는다."""
    now = time.time() if now is None else now
    removed = 0
    with STATE_LOCK:
        for i, (ts, _, path) in enumerate(_corrupt_copies()):
            if i >= CORRUPT_KEEP_COUNT or now - ts > CORRUPT_KEEP_DAYS * 86400:
                try:
                    os.unlink(path)
                    removed += 1
                except OSError:
                    pass
    return removed


def _inside(root, path):
    a = os.path.normcase(os.path.realpath(path))
    b = os.path.normcase(os.path.realpath(root))
    if a == b:
        return False
    try:
        return os.path.commonpath([a, b]) == b
    except ValueError:
        return False


OUTPUT_DIRS = ('로컬AI_출력', '정제_사건기록')  # 연결 폴더 안에 조감도가 만드는 폴더


def _purge_file_roots():
    """지울 수 있는 위치: hwpx.OUTPUTS 와 믿는 폴더(allowed_folder) 안에 조감도가 만드는 폴더."""
    outputs = os.path.realpath(hwpx.OUTPUTS)
    roots = [outputs]
    for r in sorted(picked_folders | _read_folders()):
        real = allowed_folder(r)
        if real:
            roots += [os.path.realpath(os.path.join(real, d)) for d in OUTPUT_DIRS]
    return outputs, roots


_OUT_LOCK = threading.Lock()


def _out_log():
    return os.path.join(os.path.dirname(STATE), 'outputs.json')


def _read_out_log():
    try:
        with open(_out_log(), encoding='utf-8') as f:
            return [r for r in json.load(f) if isinstance(r, dict) and isinstance(r.get('path'), str)]
    except (OSError, ValueError, TypeError):
        return []  # 없거나 깨졌으면 새로 시작한다. 적히지 않은 파일은 종결 때 '남은 파일'로 알린다


def _write_out_log(rows):
    fd, tmp = tempfile.mkstemp(prefix='outputs.json.tmp-', dir=os.path.dirname(STATE))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(rows, f, ensure_ascii=False, indent=1)
        _replace_state_file(tmp, _out_log())
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def _fnv1a_js(text):
    """web/gates.js 의 contentHash(FNV-1a 32비트, UTF-16 코드 단위 기준)와 동일한 해시를 계산한다."""
    b = str(text or '').encode('utf-16-le')
    h = 2166136261
    for code in struct.unpack('<' + 'H' * (len(b) // 2), b):
        h = ((h ^ code) * 16777619) & 0xFFFFFFFF
    return format(h, 'x')


def export_body_text(req):
    """내보내기 요청 본문(text·slots·parts)을 export_docs 와 동일한 kind 우선 규칙으로 직렬화한다."""
    if not isinstance(req, dict):
        return ''
    kind = req.get('kind')
    if kind:
        if kind == 'reason':
            parts = req.get('parts') if isinstance(req.get('parts'), list) else []
            return '\n\n'.join('%s\n%s' % (p.get('title') or '', p.get('text') or '') for p in parts if isinstance(p, dict))
        if kind in ('report', 'precheck'):
            slots = req.get('slots') if isinstance(req.get('slots'), dict) else {}
            return '\n\n'.join('%s\n%s' % (k, slots[k]) for k in sorted(slots.keys()) if slots[k] is not None)
        if kind.startswith('qa_') or kind == 'analysis':
            return str(req.get('text') or '')
        raise ValueError('알 수 없는 문서 종류: %s' % kind)
    if isinstance(req.get('parts'), list):
        parts = req.get('parts') or []
        return '\n\n'.join('%s\n%s' % (p.get('title') or '', p.get('text') or '') for p in parts if isinstance(p, dict))
    if isinstance(req.get('slots'), dict):
        slots = req.get('slots') or {}
        return '\n\n'.join('%s\n%s' % (k, slots[k]) for k in sorted(slots.keys()) if slots[k] is not None)
    return str(req.get('text') or '')


def check_review(review, req=None):
    """저장 전 원문 확인 기록과 실제 전송 본문 해시를 검증한다."""
    if not isinstance(review, dict):
        raise ValueError('원문 확인 기록이 없어 한글 파일로 저장할 수 없습니다. 화면에서 다시 저장해 주세요.')
    review_hash = review.get('hash')
    if not isinstance(review_hash, str) or not review_hash.strip():
        raise ValueError('본문 해시가 없어 원문 확인 기록을 검증할 수 없습니다. 화면에서 다시 저장해 주세요.')
    items = review.get('items')
    if items is not None and not isinstance(items, list):
        raise ValueError('원문 확인 항목 형식이 올바르지 않습니다.')
    pending_raw = review.get('pending', 0)
    if isinstance(pending_raw, bool):
        raise ValueError('원문 확인 대기 건수 형식이 올바르지 않습니다.')
    try:
        pending = int(pending_raw if pending_raw is not None else 0)
    except (TypeError, ValueError):
        raise ValueError('원문 확인 대기 건수 형식이 올바르지 않습니다.')
    if pending < 0:
        raise ValueError('원문 확인 대기 건수 형식이 올바르지 않습니다.')
    actual_hash = None
    has_exp = False
    if req is not None:
        actual_hash = _fnv1a_js(export_body_text(req))
        has_exp = 'exportHash' in review and review.get('exportHash') is not None
        expected = review.get('exportHash') if has_exp else review_hash
        if not isinstance(expected, str) or expected.strip() != actual_hash:
            raise ValueError('전송된 본문과 원문 확인 해시가 일치하지 않습니다. 화면에서 다시 저장해 주세요.')
    effective_pending = max(pending, len(items or []))
    if effective_pending <= 0:
        return
    ap = review.get('approval')
    if not isinstance(ap, dict) or not str(ap.get('at') or '').strip():
        raise ValueError('확인하지 않은 원문 대조 항목이 %d건 있어 한글 파일로 저장할 수 없습니다. 화면에서 "원문 확인 완료"를 눌러 주세요.' % effective_pending)
    ap_hash = ap.get('hash')
    if not isinstance(ap_hash, str) or ap_hash.strip() != review_hash.strip():
        raise ValueError('확인 이후 본문이 바뀌어 다시 확인이 필요합니다. 화면에서 "원문 확인 완료"를 다시 눌러 주세요.')
    if req is not None:
        ap_exp = ap.get('exportHash')
        if has_exp:
            if not isinstance(ap_exp, str) or ap_exp.strip() != actual_hash:
                raise ValueError('확인 이후 내보내기 본문이 바뀌어 다시 확인이 필요합니다. 화면에서 "원문 확인 완료"를 다시 눌러 주세요.')
        elif ap_exp is not None:
            if not isinstance(ap_exp, str) or ap_exp.strip() != actual_hash:
                raise ValueError('확인 이후 내보내기 본문이 바뀌어 다시 확인이 필요합니다. 화면에서 "원문 확인 완료"를 다시 눌러 주세요.')


def write_review(files, review):
    """원문 확인 기록을 저장한 한글 파일 옆에 _확인기록.txt 로 남긴다."""
    if not files or not isinstance(review, dict):
        return None
    ap = review.get('approval')
    if not isinstance(ap, dict) or not str(ap.get('at') or '').strip():
        return None
    stem, _ = os.path.splitext(files[0])
    rec_path = stem + '_확인기록.txt'
    lines = [
        '조감도 원문 확인 기록',
        '확인 시각: %s' % str(ap.get('at') or ''),
    ]
    if ap.get('by'):
        lines.append('확인자: %s' % str(ap.get('by')))
    if review.get('hash'):
        lines.append('본문 해시: %s' % str(review.get('hash')))
    items = review.get('items') if isinstance(review.get('items'), list) else []
    if not items and isinstance(ap.get('items'), list):
        items = ap.get('items')
    pending_raw = review.get('pending', 0)
    pending = pending_raw if isinstance(pending_raw, int) and not isinstance(pending_raw, bool) and pending_raw >= 0 else 0
    count = max(len(items), pending)
    lines.append('확인 대기 항목 수: %d' % count)
    for idx, it in enumerate(items, 1):
        if isinstance(it, dict):
            step = (' (%s)' % it['step']) if it.get('step') else ''
            lines.append('  %d. [%s] %s%s' % (idx, it.get('kind', ''), it.get('raw', ''), step))
        elif isinstance(it, str):
            lines.append('  %d. %s' % (idx, it))
    with open(rec_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    return rec_path


def note_outputs(files, owner):
    """만든 파일을 어느 사건(프로젝트·대화) 것인지와 함께 적어 둔다. 대화에는 마지막에 저장한 파일만 남아서, 이것이 없으면 종결 때 앞서 만든 파일을 놓친다."""
    owner = owner if isinstance(owner, dict) else {}
    row = {k: owner[k] for k in ('project', 'chat') if isinstance(owner.get(k), str) and owner[k]}
    try:
        with _OUT_LOCK:
            _write_out_log(_read_out_log() + [dict(row, path=os.path.realpath(f)) for f in files])
    except OSError as e:  # 파일은 이미 만들었다. 적지 못해도 종결 때 '남은 파일'로 나온다
        print('만든 파일 목록을 적지 못했습니다:', e, flush=True)


def _same(path):
    return unicodedata.normalize('NFC', os.path.realpath(path))


def case_outputs(state, chat_ids, project, files, folder):
    """사건 종결 때 (지울 파일, 어느 사건 것인지 몰라 남기는 파일). files: 대화에 적힌 파일. 남아 있는 다른 사건의 파일은 어느 쪽에도 넣지 않는다."""
    chats = [c for c in state.get('chats', []) if isinstance(c, dict) and c.get('id') not in chat_ids and not (project and c.get('projectId') == project)]
    live_chats = {c.get('id') for c in chats}
    live_projects = {p.get('id') for p in state.get('projects', []) if isinstance(p, dict)} - {project}
    others = {_same(f) for c in chats for m in c.get('messages') or [] if isinstance(m, dict) for f in m.get('files') or [] if isinstance(f, str)}
    mine = {}
    for r in _read_out_log():
        if r.get('chat') in live_chats:
            others.add(_same(r['path']))
        elif r.get('chat') in chat_ids or (project and r.get('project') == project):
            mine[_same(r['path'])] = r['path']
        elif r.get('project') in live_projects:
            others.add(_same(r['path']))
    for f in files:
        if isinstance(f, str) and f and _same(f) not in others:
            mine.setdefault(_same(f), f)
    folder = allowed_folder(folder) if folder else None
    left = []
    for root in [hwpx.OUTPUTS] + [os.path.join(folder, d) for d in OUTPUT_DIRS if folder]:
        for d, dirs, names in os.walk(root):
            dirs.sort()
            left += [os.path.join(d, n) for n in sorted(names) if not n.startswith('.') and n.lower() not in ('thumbs.db', 'desktop.ini')
                     and _same(os.path.join(d, n)) not in mine and _same(os.path.join(d, n)) not in others]
    return list(mine.values()), left


def _purge_exports(files):
    outputs, roots = _purge_file_roots()
    made = {_same(r['path']) for r in _read_out_log()}
    deleted, skipped = 0, []
    for f in files:
        if not isinstance(f, str) or not f:
            continue
        if not f.lower().endswith('.hwpx') and _same(f) not in made:
            skipped.append({'path': f, 'reason': '조감도가 만들었다는 기록이 없어 지우지 않았어요'})
            continue
        if os.path.islink(f):
            skipped.append({'path': f, 'reason': '바로가기(링크)라 지우지 않았어요'})
            continue
        real = os.path.realpath(f)
        if not any(_inside(r, real) for r in roots):
            skipped.append({'path': f, 'reason': '조감도가 만든 출력 폴더 밖이라 지우지 않았어요'})
            continue
        if not os.path.isfile(real):
            skipped.append({'path': f, 'reason': '그 자리에 없어요. 이름을 바꾸거나 옮겼다면 직접 지워 주세요'})
            continue
        try:
            os.unlink(real)  # SSD 에서는 덮어쓰기 삭제가 믿을 수 없어 일반 삭제 + OS 디스크 암호화를 정책으로 한다
            deleted += 1
        except OSError:
            skipped.append({'path': f, 'reason': '지우지 못했어요(사용 중이거나 권한 없음)'})
            continue
        d = os.path.dirname(real)
        while _inside(outputs, d):  # OUTPUTS 아래의 빈 폴더만 위로 올라가며 지운다
            try:
                os.rmdir(d)
            except OSError:
                break
            d = os.path.dirname(d)
    return deleted, skipped


def purge_plan(chat_ids, files, project='', folder=''):
    """사건 종결 전에 보여 줄 것: 지울 파일과, 어느 사건 것인지 몰라 남길 파일"""
    mine, left = case_outputs(load_state(), set(chat_ids), project, files, folder)
    return {'targets': [f for f in mine if os.path.isfile(f)], 'left': left}


def purge_case(chat_ids, files, project='', folder=''):
    """사건 종결: 이미 state.json 에서 지운 대화·프로젝트를 백업·깨진 사본에서도 지우고, 이 사건에서 만든 파일과 가리기 작업 폴더를 지운다.
    일반 삭제만 쓴다(SSD 덮어쓰기 삭제는 믿을 수 없어 삭제 + OS 디스크 암호화가 정책)."""
    ids = {i for i in chat_ids if isinstance(i, str) and i}
    gone = ids | ({project} if project else set())  # 대화 없는 사건이면 프로젝트 정보와 만든 파일만 지운다
    backups = corrupt = 0
    with STATE_LOCK:
        try:
            current, _ = _load_state_locked()
        except OSError as e:
            raise StateError(STATE_ERROR) from e
        alive = gone & {x.get('id') for k in ('chats', 'projects') for x in current.get(k, []) if isinstance(x, dict)}
        if alive:
            raise ValueError('아직 기록에 남은 대화나 프로젝트가 있어요. 화면에서 지운 뒤 저장이 끝나면 다시 시도해 주세요.')
        for b in (_backup_paths() if gone else []):
            if not os.path.exists(b):
                continue
            try:
                st = _read_state(b)
            except FileNotFoundError:
                continue
            except (ValueError, OSError):
                try:
                    os.unlink(b)  # 읽을 수 없는 백업은 대화가 남았는지 알 수 없어 지운다
                    backups += 1
                except OSError:
                    pass
                continue
            # 종결 직전에 따로 지운 대화와 프로젝트 정보(사건명·진술인 이름)도 백업에는 남아 있다
            kept = [c for c in st['chats'] if not (isinstance(c, dict) and (c.get('id') in ids or (project and c.get('projectId') == project)))]
            cases = [p for p in st.get('projects', []) if not (isinstance(p, dict) and p.get('id') in gone)]
            if len(kept) == len(st['chats']) and len(cases) == len(st.get('projects', [])):
                continue
            st['chats'], st['projects'] = kept, cases
            fd, tmp = tempfile.mkstemp(prefix='state.json.tmp-', suffix='.tmp', dir=os.path.dirname(STATE))
            try:
                with os.fdopen(fd, 'w', encoding='utf-8') as f:
                    json.dump(st, f, ensure_ascii=False)
                    f.flush()
                    os.fsync(f.fileno())
                _replace_state_file(tmp, b)
                backups += 1
            finally:
                if os.path.exists(tmp):
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
        for _, _, path in (_corrupt_copies() if gone else []):
            try:
                with open(path, encoding='utf-8', errors='replace') as f:
                    text = f.read()
                if any(i in text for i in gone):
                    os.unlink(path)
                    corrupt += 1
            except OSError:
                pass
    mine, left = case_outputs(current, ids, project, files, folder)
    deleted, skipped = _purge_exports(mine)
    try:
        with _OUT_LOCK:  # 장부의 파일 이름에도 사람 이름이 들어갈 수 있어, 지운 사건의 줄은 남기지 않는다
            rows, done = _read_out_log(), {_same(f) for f in mine if not os.path.lexists(f)}
            if any(_same(r['path']) in done for r in rows):
                _write_out_log([r for r in rows if _same(r['path']) not in done])
    except OSError as e:
        skipped.append({'path': _out_log(), 'reason': '만든 파일 목록을 고치지 못했어요: %s' % e})
    _forget_folder(folder, current)
    return {'ok': True, 'chats': len(ids), 'backups': backups, 'corrupt': corrupt, 'files': deleted,
            'skipped': skipped, 'left': left, 'redact': redact.purge_all()}


def _read_folders():
    try:
        with open(FOLDERS, encoding='utf-8') as f:
            data = json.load(f)
        return {p for p in data if isinstance(p, str)} if isinstance(data, list) else set()
    except (OSError, ValueError):
        return set()


def _write_folders(folders):
    os.makedirs(os.path.dirname(FOLDERS), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix='folders.json.tmp-', dir=os.path.dirname(FOLDERS))
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(sorted(folders), f, ensure_ascii=False, indent=1)
    os.replace(tmp, FOLDERS)


def _seed_folders():
    """서버 시작 때 한 번: 허용 폴더 목록이 아직 없으면(이전 버전에서 올라온 경우) 기존 대화 기록의 프로젝트 폴더로 만든다."""
    with _FOLDERS_LOCK:
        if os.path.exists(FOLDERS):
            return
        try:
            seed = {os.path.realpath(p['folder']) for p in load_state().get('projects', []) if p.get('folder')}
        except StateError:
            seed = set()
        _write_folders(seed)


def _remember_folder(folder):
    real = os.path.realpath(folder)
    picked_folders.add(real)
    with _FOLDERS_LOCK:
        known = _read_folders()
        if real not in known:
            _write_folders(known | {real})
    return real


def _forget_folder(folder, state):
    """종결한 사건의 폴더를 허용 목록에서 뺀다(폴더 이름에도 사건명이 들어간다). 다른 프로젝트가 같은 폴더를 쓰면 둔다."""
    real = os.path.realpath(folder) if folder else ''
    if not real or real in {os.path.realpath(p['folder']) for p in state.get('projects', []) if isinstance(p, dict) and p.get('folder')}:
        return
    picked_folders.discard(real)
    with _FOLDERS_LOCK:
        known = _read_folders()
        if real in known:
            _write_folders(known - {real})


def allowed_folder(folder):
    if not folder:
        return None
    real = os.path.realpath(folder)
    return real if real in (picked_folders | _read_folders()) else None


# ---- MCP 도구 실행 전 점검: 경로는 프로젝트 폴더 안만, 실행은 한 번 쓰는 토큰으로만 ----
MCP_TOKEN_TTL = 120
MCP_TOKEN_MAX = 64
_mcp_tokens = {}  # token -> (만료 시각, server, tool, arguments)
_mcp_lock = threading.Lock()
_PATH_KEY = re.compile(r'path|file|dir|folder', re.I)


def _path_like_values(value, key_hit=False, key=''):
    """인자에서 경로로 보이는 문자열을 모은다: 키 이름에 path·file·dir·folder 가 들어 있거나, 실제로 존재하는 절대 경로."""
    out = []
    if isinstance(value, dict):
        for k, v in value.items():
            out += _path_like_values(v, bool(_PATH_KEY.search(str(k))), str(k))
    elif isinstance(value, (list, tuple)):
        for v in value:
            out += _path_like_values(v, key_hit, key)
    elif isinstance(value, str) and value.strip():
        expanded = os.path.expanduser(value)
        if key_hit or (os.path.isabs(expanded) and os.path.exists(expanded)):
            out.append(value)
    return out


def _inside_folder(root, value):
    expanded = os.path.expanduser(value)
    real = os.path.realpath(expanded if os.path.isabs(expanded) else os.path.join(root, expanded))  # 심볼릭 링크는 실제 위치로 판정
    a, b = os.path.normcase(real), os.path.normcase(root)
    try:
        return os.path.commonpath([a, b]) == b
    except ValueError:  # 드라이브가 다른 경우 등
        return False


def mcp_prepare(req):
    """도구 실행 전 점검. 통과하면 한 번만 쓸 수 있는 토큰을 돌려준다."""
    server, tool, args = req.get('server'), req.get('tool'), req.get('arguments') or {}
    if not isinstance(args, dict):
        return {'error': '도구 입력 형식이 올바르지 않아요.'}
    conf = MCP.config()['servers'].get(server)
    if not conf:
        return {'error': '등록되지 않은 도구 서버: %s' % server}
    allow = conf.get('tools')
    if isinstance(allow, dict) and tool not in allow:
        return {'error': '설정에서 허용하지 않은 도구: %s' % tool}
    paths = _path_like_values(args)
    if paths:
        root = allowed_folder(req.get('folder'))
        if not root:
            return {'error': '파일은 프로젝트에 연결한 폴더 안에 있어야 해요. 프로젝트 설정에서 폴더를 연결하면 해결돼요.'}
        for v in paths:
            if not _inside_folder(root, v):
                return {'error': '프로젝트 폴더 밖의 파일은 읽을 수 없어요: %s' % v}
    now = time.time()
    token = secrets.token_urlsafe(24)
    with _mcp_lock:
        for t in [t for t, e in _mcp_tokens.items() if e[0] <= now]:
            del _mcp_tokens[t]
        while len(_mcp_tokens) >= MCP_TOKEN_MAX:
            del _mcp_tokens[min(_mcp_tokens, key=lambda t: _mcp_tokens[t][0])]
        _mcp_tokens[token] = (now + MCP_TOKEN_TTL, server, tool, json.loads(json.dumps(args)))
    return {'token': token, 'confirm': bool(conf.get('confirm', True))}


def mcp_call(req):
    """토큰에 저장된 서버·도구·인자만 실행한다(요청에 같이 온 값은 무시, 토큰은 한 번만 유효)."""
    token = req.get('token')
    with _mcp_lock:
        entry = _mcp_tokens.pop(token, None) if isinstance(token, str) else None
    if not entry or entry[0] <= time.time():
        return {'text': '실행 확인이 필요해요. 도구를 다시 실행해 주세요.', 'isError': True}
    _, server, tool, args = entry
    try:
        text, is_error = MCP.call(server, tool, args)
    except Exception as e:
        text, is_error = '도구 실행 실패: %s' % e, True
    return {'text': text, 'isError': is_error}


def safe_to_open(path):
    """open(맥)·startfile(윈도우)로 실행되지 않는 대상인지: 폴더(앱 묶음 제외)와 문서·그림 형식만 연다."""
    if os.path.isdir(path):
        return not path.rstrip('/\\').lower().endswith(_BUNDLE_DIRS)
    return os.path.splitext(path)[1].lower() in _OPEN_OK


def inside(root, rel):
    real_root = os.path.realpath(root)
    path = os.path.realpath(os.path.join(real_root, rel))
    return path if _inside(real_root, path) else None


def list_files(root):
    files = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith('.') and d not in SKIP_DIRS)
        for n in sorted(filenames):
            ext = os.path.splitext(n)[1].lower()
            if n.startswith('.') or (ext not in TEXT_EXT and ext not in DOC_EXT and ext not in IMAGE_EXT):
                continue
            full = os.path.join(dirpath, n)
            try:
                size = os.path.getsize(full)
            except OSError:
                continue  # 끊긴 링크나 접근 불가 파일 때문에 목록 전체가 깨지지 않게 건너뛴다
            files.append({'path': os.path.relpath(full, root), 'size': size})
            if len(files) >= MAX_LIST:
                return files, True
    return files, False


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB, **kw)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', _CSP)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer')
        super().end_headers()

    def _guard(self, api):
        # 다른 사이트가 이 서버를 건드리지 못하게: Host·Origin 확인 + API는 프로세스별 세션 토큰 필수(교차 출처·로컬 타 프로세스 요청 차단)
        if self.headers.get('Host') not in ALLOWED_HOSTS:
            self.send_error(403)
            return False
        origin = self.headers.get('Origin')
        if origin and origin not in ALLOWED_ORIGINS:
            self.send_error(403)
            return False
        if api and self.headers.get('X-Local-AI') != SESSION_TOKEN:
            self.send_error(403)
            return False
        return True

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit=MAX_UPLOAD):
        n = int(self.headers.get('Content-Length') or 0)
        if n > limit:
            raise ExtractError('파일이 너무 큽니다 (%dMB 이하만 가능)' % (limit // (1024 * 1024)))
        return self.rfile.read(n)

    def do_GET(self):
        url = urlparse(self.path)
        if not self._guard(url.path.startswith('/api/')):
            return
        if url.path == '/api/state':
            try:
                st = load_state(with_recovery=True)
                if not isinstance(st.get('rev'), int):
                    st['rev'] = 0  # 화면이 저장할 때 그대로 돌려보내 다른 창과의 충돌을 알아챈다
                return self._json(st)
            except StateError as e:
                return self._json({'error': str(e)}, 503)
        if url.path == '/api/config':
            # 화면이 이 값을 num_ctx·num_thread 로 보내므로 AI 엔진을 띄울 때 쓰는 값과 같아야 한다. 다르면 이미 올라간
            # 모델을 다시 올린다. 시작 스크립트 없이 띄워 환경변수가 없을 때도 OLLAMA_ENV(맥 40960, 윈도우 32768)를 따른다.
            return self._json({
                'ctx': _env_int('OLLAMA_CONTEXT_LENGTH', int(OLLAMA_ENV['OLLAMA_CONTEXT_LENGTH'])),
                'windows': WIN,
                'regsCount': len(regs.regs_list()),
                'threads': _env_int('LOCAL_AI_THREADS', 0),
                'engine': (os.environ.get('LOCAL_AI_ENGINE') or 'ollama').strip() or 'ollama',
                'agency': agency.load(),
                'customTemplates': templates_mgr.config_summary(),
                'hwpImportSupported': templates_mgr.kordoc_hwp_status(),
                'skills': skills.info(NODE),  # 동봉 조사·감사 스킬 버전·사용 가능 여부
                'offlineGuard': offline_guard.status(),
            })
        if url.path == '/api/home':
            return self._json({'home': os.path.expanduser('~')})
        if url.path == '/api/mcp/tools':
            return self._json({'servers': MCP.catalog()})
        if url.path == '/api/regs':
            return self._json({'regs': regs.regs_list()})
        if url.path == '/api/templates':
            return self._json({'templates': templates_mgr.list_templates()})
        if url.path == '/api/redact/page':  # 미리보기용 쪽 이미지(JPEG)
            q = parse_qs(url.query)
            try:
                data = redact.page_image(q.get('id', [''])[0], q.get('n', ['1'])[0])
            except (OSError, ValueError):
                return self.send_error(404)
            self.send_response(200)
            self.send_header('Content-Type', 'image/jpeg')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            return self.wfile.write(data)
        if url.path == '/api/redact/history':
            return self._json({'jobs': redact.history()})
        if url.path == '/api/redact/status':
            return self._json(redact.status(parse_qs(url.query).get('id', [''])[0]))
        if url.path.startswith('/api/'):
            return self.send_error(404)
        if url.path in ('/', '/index.html'):
            p = os.path.join(WEB, 'index.html')
            with open(p, 'r', encoding='utf-8') as f:
                html = f.read()
            meta = '<meta name="local-ai-token" content="%s">' % SESSION_TOKEN
            html = html.replace('</head>', meta + '\n</head>', 1) if '</head>' in html else meta + html
            body = html.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            return self.wfile.write(body)
        super().do_GET()

    def do_PUT(self):
        if not self._guard(True):
            return
        if urlparse(self.path).path != '/api/state':
            return self.send_error(404)
        n = int(self.headers.get('Content-Length') or 0)
        if n > MAX_STATE_BYTES:
            self.close_connection = True  # 본문을 읽지 않고 답하므로 연결을 닫는다
            return self._json({'error': '대화 기록이 %dMB를 넘어 저장하지 못했어요. 오래된 대화를 정리하거나 내보낸 뒤 지워 주세요.'
                                        % (MAX_STATE_BYTES // (1024 * 1024)), 'tooLarge': True}, 413)
        try:
            body = json.loads(self.rfile.read(n))
            if not isinstance(body, dict) or not isinstance(body.get('rev'), int):
                return self._json({'error': '화면이 오래된 버전이라 저장하지 않았어요. 새로 고침해 주세요.', 'conflict': 'rev'}, 409)
            rev = save_state(body)
        except StateConflict as e:
            return self._json({'error': str(e), 'conflict': e.kind, 'rev': e.rev}, 409)
        except (ValueError, ExtractError):
            return self._json({'error': '대화 기록의 형식이 올바르지 않아요. 저장하지 않았어요.'}, 400)
        except StateError as e:
            return self._json({'error': str(e)}, 503)
        self._json({'ok': True, 'rev': rev})

    def do_POST(self):
        if not self._guard(True):
            return
        url = urlparse(self.path)
        try:
            if url.path == '/api/extract':
                name = unquote(parse_qs(url.query).get('name', [''])[0])
                return self._json(extract_with_precheck(name, self._body()))
            if url.path == '/api/precheck':  # 화면에서 만든 글(정제본 등)을 첨부하기 전 점검
                body = json.loads(self._body() or b'{}')
                return self._json(skills.precheck(str(body.get('text') or ''), NODE))
            if url.path == '/api/refine/extract':  # 추가기능: 사건기록 원문 보존 텍스트 정제
                name = unquote(parse_qs(url.query).get('name', [''])[0]) or '사건기록'
                raw = extract(name, self._body())
                res = refine_record_text(raw)
                res['name'] = name
                return self._json(res)
            if url.path == '/api/dismiss/parse-cover':  # 사전조사 결과보고서 1건 → 표지 항목 자동 추출
                q = {k: unquote(v[0]) for k, v in parse_qs(url.query).items()}
                name = q.get('name') or '사전조사결과보고서.pdf'
                text = extract(name, self._body())
                defaults = {'dept': q.get('dept', ''), 'manager': q.get('manager', '')}
                return self._json({'item': dismiss.parse_precheck_report(name, text, defaults)})
            if url.path == '/api/dismiss/parse-record-file':  # 기록목록용 개별 파일 1건 → 제목·날짜·쪽수 추출
                name = unquote(parse_qs(url.query).get('name', [''])[0]) or '기록.pdf'
                data = self._body()
                ext = os.path.splitext(name)[1].lower()
                pages = 1
                text = ''
                if ext == '.pdf':
                    if not WIN:
                        try:
                            pgs = extract_pdf_pages(data)
                            pages = len(pgs)
                            text = '\n'.join(pgs[:2] + (pgs[-1:] if len(pgs) > 2 else []))
                        except ExtractError:
                            pages = dismiss.pdf_page_count(data)
                    else:
                        pages = dismiss.pdf_page_count(data)
                        try:
                            text = extract(name, data)
                        except ExtractError:
                            text = ''
                elif ext in IMAGE_EXT:
                    # 기록목록에서는 이미지는 1쪽으로 보고, 느린 비전 AI 대신 OCR 만 빠르게 돌린다
                    try:
                        text = clean_ocr_text(ocr(data, ext, pos=False))
                    except ExtractError:
                        text = ''
                else:
                    try:
                        text = extract(name, data)
                    except ExtractError:
                        text = ''
                return self._json({'item': dismiss.parse_record_file(name, text, pages)})
            if url.path == '/api/dismiss/parse-record-pdf':  # 합철된 사건기록 PDF 1건 → 문서 경계·목록 추출
                name = unquote(parse_qs(url.query).get('name', [''])[0]) or '사건기록.pdf'
                data = self._body(200 * 1024 * 1024)
                pages = extract_pdf_pages(data)
                return self._json(dismiss.parse_merged_pdf(name, pages))
            if url.path == '/api/redact/start':  # 본문 = PDF 바이트(스캔 사건기록은 커서 1GB까지, 메모리 절약을 위해 스트리밍 저장)
                name = unquote(parse_qs(url.query).get('name', [''])[0]) or '사건기록.pdf'
                try:
                    length = int(self.headers.get('Content-Length') or 0)
                    return self._json({'id': redact.start_stream(name, self.rfile, length)})
                except ValueError as e:
                    return self._json({'error': str(e)})
            if url.path == '/api/regs/add':  # 규정 파일 등록: 본문 = 파일 바이트, 주소창 = 규정명·시행일·파일명
                q = {k: unquote(v[0]) for k, v in parse_qs(url.query).items()}
                if not q.get('name'):
                    return self._json({'error': '규정명을 적어 주세요'})
                text = extract(q.get('file', ''), self._body())
                return self._json({'reg': regs.add(q['name'].strip(), q.get('date', '').strip(), q.get('file', ''), text)})
            if url.path == '/api/templates/register':  # 기관 HWPX 양식 등록 + 1회 AI 구조 인식
                q = {k: unquote(v[0]) for k, v in parse_qs(url.query).items()}
                try:
                    mapping = templates_mgr.register_template(
                        q.get('kind', ''), q.get('file', ''), self._body(),
                        ollama_url=OLLAMA, model=q.get('model', ''),
                    )
                    return self._json({'template': mapping, 'templates': templates_mgr.list_templates()})
                except ValueError as e:
                    return self._json({'error': str(e)})
            if url.path == '/api/pick-folder':
                if WIN:
                    ps = ('Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; '
                          '$d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description="프로젝트에 연결할 폴더를 선택하세요"; '
                          'if($d.ShowDialog((New-Object System.Windows.Forms.Form -Property @{TopMost=$true})) -eq "OK"){$d.SelectedPath}else{exit 1}')
                    r = subprocess.run(['powershell', '-NoProfile', '-STA', '-Command', ps], capture_output=True, timeout=600)
                    out = r.stdout.decode('utf-8', errors='replace')
                else:
                    r = subprocess.run(['osascript', '-e', 'activate', '-e',
                                        'POSIX path of (choose folder with prompt "프로젝트에 연결할 폴더를 선택하세요")'],
                                       capture_output=True, text=True, timeout=600)
                    out = r.stdout
                if r.returncode != 0 or not out.strip():
                    return self._json({'cancelled': True})
                folder = out.strip().rstrip('/\\') or os.sep
                _remember_folder(folder)
                return self._json({'folder': folder})
            req = json.loads(self._body(10 * 1024 * 1024) or b'{}')
            if url.path == '/api/refine/save':
                content = (req.get('content') or '').strip()
                if not content:
                    return self._json({'error': '저장할 정제 텍스트가 비어 있어요.'})
                folder = allowed_folder(req.get('folder')) if req.get('folder') else None
                base = os.path.join(folder, '정제_사건기록') if folder else os.path.join(hwpx.OUTPUTS, '정제_사건기록')
                os.makedirs(base, exist_ok=True)
                stem = hwpx.safe_name((req.get('filename') or '').replace('.txt', '').strip() or ('사건기록_정제_' + time.strftime('%m%d_%H%M')))
                out_p = os.path.join(base, stem + '.txt')
                n = 2
                while os.path.exists(out_p):
                    out_p = os.path.join(base, '%s(%d).txt' % (stem, n))
                    n += 1
                with open(out_p, 'w', encoding='utf-8') as f:
                    f.write(content + '\n')
                note_outputs([out_p], req.get('owner'))
                return self._json({'file': out_p})
            if url.path == '/api/regs/delete':
                regs.delete(req.get('id', ''))
                return self._json({'regs': regs.regs_list()})
            if url.path == '/api/templates/update':
                try:
                    m = templates_mgr.update_mapping(
                        req.get('kind', ''),
                        body_insert_after_para=req.get('body_insert_after_para'),
                        prompt_hint=req.get('prompt_hint'),
                    )
                    return self._json({'template': m, 'templates': templates_mgr.list_templates()})
                except ValueError as e:
                    return self._json({'error': str(e)})
            if url.path == '/api/templates/delete':
                try:
                    return self._json({'templates': templates_mgr.delete_template(req.get('kind', ''))})
                except ValueError as e:
                    return self._json({'error': str(e)})
            if url.path == '/api/regs/search':
                return self._json({'articles': regs.search(req.get('query', ''), int(req.get('k', 6)))})
            if url.path == '/api/regs/lookup':
                return self._json({'articles': regs.lookup(req.get('query', ''))})
            if url.path == '/api/regs/verify':
                return self._json({'citations': regs.verify(req.get('text', ''))})
            if url.path.startswith('/api/skills/'):  # 동봉 조사·감사 스킬(vendor/kr-investigator-skills) 점검
                try:
                    if url.path == '/api/skills/lint-qa':  # 문답조서 문항 점검
                        return self._json(skills.lint_qa(req.get('text', ''), NODE))
                    if url.path == '/api/skills/verify-regs':  # 인용 조문 실존 검증(규정 보관함의 규정마다)
                        grouped = {}
                        for r, a in regs.articles():
                            grouped.setdefault(r['id'], {'name': r['name'], 'articles': []})['articles'].append(a)
                        return self._json(skills.verify_regs(req.get('text', ''), list(grouped.values())))
                except skills.SkillError as e:
                    return self._json({'error': str(e)})
            if url.path == '/api/export':
                try:
                    review = req.get('review')
                    check_review(review, req)
                    files = export_docs(req)
                    record = write_review(files, review)
                    empty = hwpx.missing_slots(req.get('kind'), req.get('slots') or {})
                    warnings = ['AI가 쓰지 않아 [확인 필요]로 채운 칸: ' + ', '.join(empty)] if empty else []
                    note_outputs(files + ([record] if record else []), req.get('owner'))
                    return self._json({'files': files, 'warnings': warnings, 'record': record})
                except (hwpx.FillError, KeyError, ValueError) as e:
                    return self._json({'error': '한글 파일을 만들지 못했습니다: %s' % e})
            if url.path == '/api/dismiss/export-covers':  # 표지 1~50건 개별 hwpx 일괄 저장
                items = req.get('items') or []
                if not items:
                    return self._json({'error': '저장할 표지 항목이 없습니다'})
                folder = allowed_folder(req.get('folder')) if req.get('folder') else None
                stamp = time.strftime('%m%d_%H%M')
                base = os.path.join(folder, '로컬AI_출력', '사건기록_표지_' + stamp) if folder else os.path.join(hwpx.OUTPUTS, '사건기록_표지_' + stamp)
                os.makedirs(base, exist_ok=True)
                files = []
                for idx, it in enumerate(items, 1):
                    stem = hwpx.safe_name((it.get('caseNo') or '').strip() or (it.get('caseName') or '').strip() or ('사건_%02d' % idx))
                    p = os.path.join(base, stem + '_사건기록(표지).hwpx')
                    n = 2
                    while os.path.exists(p):
                        p = os.path.join(base, '%s_사건기록(표지)(%d).hwpx' % (stem, n))
                        n += 1
                    files.append(hwpx.fill_case_cover(it, p))
                note_outputs(files, req.get('owner') if len(files) == 1 else None)  # 여러 건이면 다른 사건 표지가 섞여 있어 한 사건 것으로 적지 않는다
                return self._json({'files': files, 'dir': base})
            if url.path == '/api/dismiss/ai-records':  # 로컬 AI(Ollama)로 조사기록목록 항목·작성자·작성일·경계 분석
                mode = (req.get('mode') or '').strip()
                model = (req.get('model') or '').strip() or None
                return self._json(dismiss.ai_analyze_records(mode, req, ollama_url=OLLAMA, model=model))
            if url.path == '/api/dismiss/export-record-list':  # 조사기록목록 hwpx 저장
                rows = req.get('rows') or []
                meta = req.get('meta') or {}
                if not rows:
                    return self._json({'error': '저장할 조사기록목록 항목이 없습니다'})
                folder = allowed_folder(req.get('folder')) if req.get('folder') else None
                case_no = (meta.get('caseNo') or '').strip()
                base = os.path.join(folder, '로컬AI_출력') if folder else os.path.join(hwpx.OUTPUTS, hwpx.safe_name(case_no or '조사기록목록'))
                os.makedirs(base, exist_ok=True)
                stamp = time.strftime('%m%d_%H%M')
                stem = hwpx.safe_name((case_no + '_' if case_no else '') + '조사기록목록_' + stamp)
                p = os.path.join(base, stem + '.hwpx')
                n = 2
                while os.path.exists(p):
                    p = os.path.join(base, '%s(%d).hwpx' % (stem, n))
                    n += 1
                files = [hwpx.fill_record_list(rows, meta, p)]
                note_outputs(files, req.get('owner'))
                return self._json({'files': files, 'dir': base})
            if url.path == '/api/redact/apply':
                job = redact.status(req.get('id', ''))
                if job.get('status') != 'ready':
                    return self._json({'error': job.get('error') or '아직 준비되지 않았습니다'})
                folder = allowed_folder(req.get('folder')) if req.get('folder') else None
                base = os.path.join(folder, '로컬AI_출력') if folder else os.path.join(hwpx.OUTPUTS, '개인정보_가림')
                items, areas = redact.clean_choice(req.get('items'), req.get('areas'))
                # 원래 파일 이름에는 사람 이름·번호가 들어 있는 일이 많아 쓰지 않는다. 사용자가 적은 이름도 가린 항목이 있으면 되묻는다
                name = re.sub(r'\.pdf$', '', str(req.get('name') or '').strip(), flags=re.I)
                leak = redact.name_leak(name, items)
                if leak:
                    return self._json({'error': '파일 이름에 가려야 할 "%s"이(가) 들어 있어요. 다른 이름을 적어 주세요.' % leak})
                stem = hwpx.safe_name(name or '가림본_' + time.strftime('%m%d_%H%M%S'))
                out, n = os.path.join(base, stem + '.pdf'), 2
                while os.path.exists(out):
                    out, n = os.path.join(base, '%s(%d).pdf' % (stem, n)), n + 1
                done = redact.apply(req['id'], items, out, areas)
                note_outputs([out], req.get('owner'))
                return self._json(done)
            if url.path == '/api/redact/draft':  # 고르는 중인 항목·상자를 남긴다(PDF는 만들지 않는다)
                try:
                    redact.draft(req.get('id', ''), req.get('items'), req.get('areas'))
                except (ValueError, OSError) as e:
                    return self._json({'error': str(e)})
                return self._json({'ok': True})
            if url.path == '/api/redact/preview':
                return self._json({'boxes': redact.page_boxes(redact.load_ocr(req['id']), int(req.get('page', 1)), req.get('items') or [])})
            if url.path == '/api/redact/finish':
                redact.finish(req.get('id', ''))
                return self._json({'ok': True})
            if url.path in ('/api/purge-plan', '/api/purge-case'):  # 보기와 지우기는 주소를 나눈다(요청 값 하나가 빠져도 지워지지 않게)
                ids, files = req.get('chatIds'), req.get('files') or []
                project, folder = req.get('project') or '', req.get('folder') or ''
                if not isinstance(ids, list) or not isinstance(files, list) or not isinstance(project, str) or not isinstance(folder, str):
                    return self._json({'error': '요청 형식이 올바르지 않아요'})
                try:
                    return self._json((purge_plan if url.path == '/api/purge-plan' else purge_case)(ids, files, project, folder))
                except ValueError as e:
                    return self._json({'error': str(e)})
            if url.path == '/api/reveal':
                path = os.path.realpath(req.get('path') or '')
                roots = [os.path.realpath(hwpx.OUTPUTS)] + [allowed_folder(p.get('folder')) for p in load_state().get('projects', [])]
                ok_root = any(r and (os.path.normcase(path) == os.path.normcase(os.path.realpath(r)) or _inside(r, path)) for r in roots)
                if not (os.path.isfile(path) or os.path.isdir(path)) or not ok_root:
                    return self._json({'error': '파일을 찾을 수 없습니다'})
                if (os.path.isdir(path) or req.get('open')) and not safe_to_open(path):
                    # 실행 파일·스크립트·앱 묶음은 열지(실행하지) 않고 탐색기·Finder에서 위치만 보여 준다
                    subprocess.run(['explorer', '/select,', path] if WIN else ['open', '-R', path], timeout=30)
                    return self._json({'ok': True, 'revealedOnly': True})
                if WIN:
                    if os.path.isdir(path) or req.get('open'):
                        os.startfile(path)
                    else:
                        subprocess.run(['explorer', '/select,', path], timeout=30)
                else:
                    subprocess.run(['open', path] if (os.path.isdir(path) or req.get('open')) else ['open', '-R', path], timeout=30)
                return self._json({'ok': True})
            if url.path == '/api/mcp/prepare':
                return self._json(mcp_prepare(req))
            if url.path == '/api/mcp/call':
                return self._json(mcp_call(req))
            if url.path == '/api/list-files':
                root = allowed_folder(req.get('folder'))
                if not root or not os.path.isdir(root):
                    return self._json({'error': '폴더를 찾을 수 없습니다'})
                files, truncated = list_files(root)
                return self._json({'files': files, 'truncated': truncated})
            if url.path == '/api/shutdown':
                SHUTTING_DOWN.set()
                threading.Thread(target=_shutdown_all, daemon=True).start()
                return self._json({'ok': True})
            if url.path == '/api/read-files':
                root = allowed_folder(req.get('folder'))
                if not root:
                    return self._json({'error': '폴더를 찾을 수 없습니다'})
                sigs = req.get('sigs') or {}
                out = []
                for rel in req.get('files', []):
                    path = inside(root, rel)
                    try:
                        if not path or not os.path.isfile(path):
                            raise ExtractError('파일이 없습니다(이동·삭제됨)')
                        st = os.stat(path)
                        if st.st_size > MAX_UPLOAD:
                            raise ExtractError('파일이 너무 큽니다 (%dMB 이하만 가능)' % (MAX_UPLOAD // (1024 * 1024)))
                        sig = '%d:%d' % (st.st_mtime_ns, st.st_size)
                        if sigs.get(rel) == sig:  # 바뀌지 않은 참고 파일은 OCR·변환을 다시 돌리지 않는다
                            out.append({'path': rel, 'unchanged': True, 'sig': sig})
                            continue
                        with open(path, 'rb') as f:
                            out.append({'path': rel, 'sig': sig, **extract_with_precheck(path, f.read())})
                    except ExtractError as e:
                        out.append({'path': rel, 'error': str(e)})
                return self._json({'files': out})
            self.send_error(404)
        except ExtractError as e:
            self._json({'error': str(e)})
        except Exception as e:  # 예기치 못한 오류도 화면에 보여준다
            self._json({'error': '처리 중 오류: %s' % e})


# Ollama 감시: 0.40.13 은 일을 마친 뒤 응답 없이 CPU만 쓰며 멈추는 일이 있다(맥에서 재현).
# 20초마다 확인해서 세 번 연속(약 1분 반) 응답이 없으면 끄고 다시 켠다. 쓰던 작업은 화면의 [이어서 작성]으로 계속한다.
OLLAMA_ENV = {'OLLAMA_HOST': '127.0.0.1:11434',
              'OLLAMA_CONTEXT_LENGTH': '32768' if WIN else '40960', 'OLLAMA_KEEP_ALIVE': '-1',
              'OLLAMA_FLASH_ATTENTION': '1', 'OLLAMA_KV_CACHE_TYPE': 'q8_0',
              'OLLAMA_NUM_PARALLEL': '1', 'OLLAMA_MAX_LOADED_MODELS': '1', 'NO_PROXY': '127.0.0.1,localhost'}


def _resolve_ollama_exe():
    import glob as _glob
    cands = [
        os.environ.get('LOCAL_AI_OLLAMA_BIN'),
        os.path.join(BASE, 'ollama', 'ollama.exe' if WIN else 'ollama'),
        shutil.which('ollama'),
        '/opt/homebrew/bin/ollama',
        '/usr/local/bin/ollama',
        '/Applications/Ollama.app/Contents/Resources/ollama',
    ]
    if not WIN:
        cands.extend(_glob.glob('/Volumes/*/LocalLLM/ollama/ollama'))
        cands.extend(_glob.glob('/Volumes/*/ollama/ollama'))
        cands.extend(_glob.glob('/Volumes/*/*/ollama/ollama'))
    for cand in cands:
        if cand and os.path.isfile(cand):
            return cand
    return None


def _find_llama_blob(base_dir=None, ns='gemma4', tag='12b-it-qat'):
    """Ollama manifest JSON 에서 모델 레이어(GGUF)의 blob 경로를 찾아 7GB 모델 복사 없이 llama-server 에 마운트한다."""
    root = base_dir or BASE
    man = os.path.join(root, 'models', 'manifests', 'registry.ollama.ai', 'library', ns, tag)
    try:
        with open(man, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    for layer in data.get('layers') or []:
        if 'model' in str(layer.get('mediaType') or '').lower() and layer.get('digest'):
            blob = os.path.join(root, 'models', 'blobs', str(layer['digest']).replace(':', '-'))
            if os.path.isfile(blob):
                return blob
    return None


def ollama_alive():
    """Ollama(/api/version) 또는 선택형 llama-server(/health)의 생존 여부를 확인한다."""
    engine = (os.environ.get('LOCAL_AI_ENGINE') or 'ollama').strip().lower()
    paths = ('/health', '/api/version') if engine == 'llamacpp' else ('/api/version', '/health')
    for path in paths:
        try:
            with urllib.request.urlopen(OLLAMA + path, timeout=8):
                return True
        except Exception:
            continue
    return False


def restart_ollama():
    engine = (os.environ.get('LOCAL_AI_ENGINE') or 'ollama').strip().lower()
    llama_exe = os.path.join(BASE, 'llama', 'llama-server.exe' if WIN else 'llama-server')
    if engine == 'llamacpp' and os.path.isfile(llama_exe):
        blob = _find_llama_blob()
        if blob:
            if WIN:
                ps_env = dict(os.environ, LOCAL_AI_BASE=BASE)
                subprocess.run(['powershell', '-NoProfile', '-Command',
                                'Get-Process llama-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($env:LOCAL_AI_BASE, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force'],
                               capture_output=True, timeout=60, env=ps_env)
            else:
                subprocess.run(['pkill', '-9', '-f', llama_exe], capture_output=True)
            time.sleep(2)
            ctx = str(_env_int('OLLAMA_CONTEXT_LENGTH', int(OLLAMA_ENV['OLLAMA_CONTEXT_LENGTH'])))
            threads = str(_env_int('LOCAL_AI_THREADS', 6 if WIN else max(1, (os.cpu_count() or 4) // 2)))
            logical = str(os.cpu_count() or int(threads))
            cmd = [
                llama_exe, '-m', blob, '--alias', 'gemma4:12b-it-qat',
                '--host', '127.0.0.1', '--port', '11434',
                '-c', ctx, '-t', threads, '-tb', logical,
                '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '--cache-reuse', '256',
                '--spec-type', 'ngram-mod', '--spec-ngram-size-n', '12',
                '--draft-min', '4', '--draft-max', '16',
            ]
            _ensure_private_dir(os.path.join(BASE, 'logs'))
            log_path = os.path.join(BASE, 'logs', 'llama.log')
            flags = 0x08000000 if WIN else 0
            with open(log_path, 'ab') as log:
                subprocess.Popen(cmd, env=dict(os.environ), stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                                 creationflags=flags, start_new_session=not WIN)
            with open(os.path.join(BASE, 'logs', 'watchdog.log'), 'a', encoding='utf-8') as f:
                f.write(time.strftime('%Y-%m-%d %H:%M:%S') + ' llama-server가 응답하지 않아 다시 켬\n')
            return
    exe = _resolve_ollama_exe()
    if not exe:
        return
    if WIN:
        # 폴더 경로에 공백·특수문자가 있어도 안전하게 환경변수로 넘긴다.
        ps_env = dict(os.environ, LOCAL_AI_BASE=BASE)
        subprocess.run(['powershell', '-NoProfile', '-Command',
                        'Get-Process ollama -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($env:LOCAL_AI_BASE, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force'],
                       capture_output=True, timeout=60, env=ps_env)
    else:
        subprocess.run(['pkill', '-9', '-f', 'ollama serve'], capture_output=True)
    time.sleep(2)
    env = dict(os.environ)
    sibling_models = os.path.join(os.path.dirname(os.path.dirname(exe)), 'models')
    models_dir = (
        os.environ.get('LOCAL_AI_MODELS_DIR')
        or (os.path.join(BASE, 'models') if os.path.isdir(os.path.join(BASE, 'models')) else '')
        or (sibling_models if os.path.isdir(sibling_models) else '')
    )
    if models_dir:
        env.setdefault('OLLAMA_MODELS', models_dir)
    for k, v in OLLAMA_ENV.items():
        env.setdefault(k, v)  # 켜기 스크립트가 정한 값이 있으면 그대로 쓴다
    env['OLLAMA_NO_CLOUD'] = '1'  # 켜질 때 스스로 ollama.com 에 접속하는 것은 언제나 끈다
    _ensure_private_dir(os.path.join(BASE, 'logs'))
    log_path = os.path.join(BASE, 'logs', 'ollama.log')
    flags = 0x08000000 if WIN else 0  # 윈도우: 검은 창을 띄우지 않는다
    with open(log_path, 'ab') as log:
        subprocess.Popen([exe, 'serve'], env=env, stdout=log, stderr=log, stdin=subprocess.DEVNULL, creationflags=flags,
                         start_new_session=not WIN)
    with open(os.path.join(BASE, 'logs', 'watchdog.log'), 'a', encoding='utf-8') as f:
        f.write(time.strftime('%Y-%m-%d %H:%M:%S') + ' Ollama가 응답하지 않아 다시 켬\n')


SHUTTING_DOWN = threading.Event()
_HTTPD = None


def _shutdown_all():
    """화면의 [종료] 버튼 요청 시 Ollama·llama-server·MCP(node)·웹서버를 모두 안전하게 종료한다."""
    time.sleep(0.25)  # 브라우저가 종료 응답({'ok': True})을 먼저 받도록 잠시 기다린다
    try:
        if hasattr(MCP, 'stop_all'):
            MCP.stop_all()
    except Exception:
        pass
    if WIN:
        ps_env = dict(os.environ, LOCAL_AI_BASE=BASE)
        ps_cmd = (
            'Get-Process ollama, llama-server, node -ErrorAction SilentlyContinue '
            '| Where-Object { $_.Path -and $_.Path.StartsWith($env:LOCAL_AI_BASE, [System.StringComparison]::OrdinalIgnoreCase) } '
            '| Stop-Process -Force'
        )
        try:
            subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps_cmd],
                           capture_output=True, timeout=15, env=ps_env, creationflags=0x08000000)
        except Exception:
            pass
    else:
        pats = [
            os.path.join(BASE, 'ollama') + '/',
            os.path.join(BASE, 'llama') + '/',
            os.path.join(BASE, 'node') + '/',
            os.path.join(BASE, 'mcp', 'node_modules'),
            'ollama serve',
            'LocalLLM/ollama/',
            'LocalLLM/llama/',
        ]
        for sig in ('-TERM', '-KILL'):
            for pat in pats:
                try:
                    subprocess.run(['pkill', sig, '-f', pat], capture_output=True, timeout=5)
                except Exception:
                    pass
            if sig == '-TERM':
                time.sleep(1.2)
    try:
        if _HTTPD is not None:
            _HTTPD.shutdown()
    except Exception:
        pass
    os._exit(0)


def ollama_watchdog():
    fails = 0
    ticks = 0
    while not SHUTTING_DOWN.is_set():
        time.sleep(20)
        if SHUTTING_DOWN.is_set():
            return
        ticks += 1
        # 업로드를 안 해도 24시간 지난 개인정보 가리기 임시 폴더가 자동으로 지워지도록 1시간마다 정리한다
        if ticks % 180 == 0:
            try:
                redact.cleanup()
            except Exception:
                pass
        fails = 0 if ollama_alive() else fails + 1
        if fails >= 3 and not SHUTTING_DOWN.is_set():
            try:
                restart_ollama()
            except Exception:
                pass
            fails = 0
            time.sleep(60)  # 다시 켜는 동안은 기다린다


class _ReusableHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


if __name__ == '__main__':
    for _priv in (os.path.dirname(STATE), hwpx.OUTPUTS, redact.JOBS, os.path.join(BASE, 'logs')):
        _ensure_private_dir(_priv)
    try:
        prune_corrupt_copies()  # 오래된 깨진 기록 사본을 시작할 때 지운다
    except Exception:
        pass
    try:
        redact.cleanup()  # 서버 시작 시 24시간 지난 가리기 임시 작업 폴더를 즉시 정리한다
    except Exception:
        pass
    _seed_folders()  # 요청을 받기 전에 허용 폴더 목록을 만든다(그 뒤 대화 기록에 적힌 폴더는 믿지 않는다)
    threading.Thread(target=ollama_watchdog, daemon=True).start()
    _HTTPD = _ReusableHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'[조감도] 웹 서버 실행 중: {OLLAMA.replace(":11434", "")}:{PORT}', flush=True)
    if ollama_alive():
        print('[조감도] Ollama AI 엔진 연결됨 (127.0.0.1:11434)', flush=True)
    else:
        print('[조감도] Ollama AI 엔진(127.0.0.1:11434)이 꺼져 있습니다. 별도 터미널에서 `ollama serve` 또는 `./launch.sh`를 실행하세요.', flush=True)
    _HTTPD.serve_forever()
