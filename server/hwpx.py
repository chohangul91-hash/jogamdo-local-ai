# HWPX 양식 채우기: templates/ 의 빈 기관 서식에 업무 결과물을 넣어 새 hwpx 파일로 저장한다.
# 서식의 문단 스타일(paraPr/charPr)을 그대로 복제해 쓰므로 글꼴·들여쓰기·쪽 설정이 유지된다.
# 줄 배치 정보(linesegarray)는 넣지 않는다 — 한글이 열 때 다시 계산한다.
import os
import re
import tempfile
import zipfile
from zlib import error as zlib_error
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as _sax_escape
import agency

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES = os.path.join(BASE, 'templates')
OUTPUTS = os.path.join(BASE, 'outputs')
TAB = '⇥'  # 문단 글자에서 <hp:tab/> 자리를 나타내는 표시


class FillError(Exception):
    pass


# ---------- XML 글자 정리 ----------
# XML 1.0 이 허용하지 않는 글자(제어문자·U+FFFE/FFFF·짝 없는 서로게이트)가 한 글자라도 들어가면
# section0.xml 이 깨져 한글이 파일을 열지 못한다 → XML 로 들어가는 모든 글자를 이 함수로 거른다.
_ILLEGAL_RE = re.compile('[\x00-\x08\x0e-\x1f\ufffe\uffff]')
_BREAK_RE = re.compile('[\x0b\x0c]')  # 세로탭·쪽 나누기: 글자가 붙지 않게 공백으로
_SURR_RE = re.compile('[\ud800-\udfff]')  # 파이썬 str 에서 서로게이트는 항상 짝 없는 것


def sanitize_text(s):
    if not s:
        return s
    s = _SURR_RE.sub('\ufffd', s)
    s = _BREAK_RE.sub(' ', s)
    return _ILLEGAL_RE.sub('', s)


def escape(s):
    """xml.sax.saxutils.escape + 불법 글자 정리(이 모듈의 모든 글자 삽입 경로가 이 함수를 지난다)"""
    return _sax_escape(sanitize_text(s))


# ---------- 압축 해제 폭탄 방어 ----------
# 실제 HWPX 양식은 해제 후에도 10MB 미만이다. 넉넉히 잡되 수백 MB 로 부풀리는 파일은 읽기 전에 거절한다.
MAX_ZIP_BYTES = 50 * 1024 * 1024        # 업로드(압축) 파일 최대 크기
MAX_TOTAL_UNCOMPRESSED = 64 * 1024 * 1024  # 모든 항목 해제 후 합계
MAX_MEMBER_UNCOMPRESSED = 32 * 1024 * 1024  # 항목 하나의 해제 후 크기
MAX_RATIO = 100                          # 압축률 상한(1MB 넘는 항목에만 적용: 작은 XML 은 원래 잘 줄어든다)
MAX_MEMBERS = 2000
_RATIO_FLOOR = 1024 * 1024


def check_zip(z):
    """항목을 하나도 읽기 전에 헤더의 크기 정보로 과도한 해제를 거절한다. ZipFile 을 받는다."""
    infos = z.infolist()
    if len(infos) > MAX_MEMBERS:
        raise FillError('HWPX 안의 파일 수가 너무 많아 열지 않았습니다(%d개).' % len(infos))
    total = 0
    for i in infos:
        total += i.file_size
        if i.file_size > MAX_MEMBER_UNCOMPRESSED:
            raise FillError('HWPX 안의 "%s" 가 해제 후 %dMB 로 너무 커서 열지 않았습니다(상한 %dMB).' % (
                i.filename, i.file_size // 1048576, MAX_MEMBER_UNCOMPRESSED // 1048576))
        if i.file_size > _RATIO_FLOOR and i.file_size > max(i.compress_size, 1) * MAX_RATIO:
            raise FillError('HWPX 안의 "%s" 압축률이 비정상적으로 높아 열지 않았습니다(압축 폭탄 의심).' % i.filename)
    if total > MAX_TOTAL_UNCOMPRESSED:
        raise FillError('HWPX 를 해제하면 %dMB 로 너무 커서 열지 않았습니다(상한 %dMB).' % (
            total // 1048576, MAX_TOTAL_UNCOMPRESSED // 1048576))
    return infos


def read_member(z, info):
    """헤더가 거짓이어도 선언 크기를 넘기면 중단하는 제한 읽기"""
    with z.open(info) as f:
        data = f.read(info.file_size + 1)
    if len(data) > info.file_size:
        raise FillError('HWPX 안의 "%s" 크기 정보가 실제와 달라 열지 않았습니다.' % info.filename)
    if info.filename.lower().endswith(_XML_EXT):
        reject_doctype(data, info.filename)
    return data


_XML_EXT = ('.xml', '.hpf', '.rdf')


def reject_doctype(data, name):
    """DOCTYPE 선언이 든 XML 은 해석하기 전에 거절한다.
    몇백 바이트가 수백 MB 로 불어나는 엔티티 폭탄을 막는다. 맥 기본 파이썬(3.9)의 expat 2.2.8 에는 자체 방어가 없다.
    한글·워드·엑셀·파워포인트가 만든 문서에는 DOCTYPE 이 없다. NUL 을 빼고도 보는 것은 UTF-16 으로 숨긴 선언을 찾기 위함이다."""
    if b'<!DOCTYPE' in data or (b'\0' in data and b'<!DOCTYPE' in data.replace(b'\0', b'')):
        raise FillError('문서 안의 "%s" 에 정상 문서에는 없는 선언(DOCTYPE)이 있어 열지 않았습니다. 보낸 사람과 파일을 확인하세요.' % name)


def check_xml_parts(files):
    """{이름: bytes} 중 XML 부분을 모두 파싱해 보고, 깨진 것이 있으면 FillError"""
    for name, data in files.items():
        if name.lower().endswith(_XML_EXT):
            reject_doctype(data, name)
            try:
                ET.fromstring(data)
            except ET.ParseError as e:
                raise FillError('HWPX 안의 "%s" 가 올바른 XML 이 아닙니다(%s).' % (name, e))


def open_package(path):
    """HWPX(zip)를 안전하게 열어 (infos, {이름: bytes}) 반환. 깨진 zip·폭탄은 FillError"""
    try:
        with zipfile.ZipFile(path) as z:
            infos = check_zip(z)
            files = {i.filename: read_member(z, i) for i in infos}
    except zipfile.BadZipFile:
        raise FillError('HWPX(zip) 형식이 아니거나 파일이 손상되었습니다.')
    except (EOFError, zlib_error, NotImplementedError, RuntimeError) as e:
        raise FillError('HWPX 압축을 풀 수 없습니다(%s).' % e)
    return infos, files


def josa(word, pair):
    """받침 여부로 조사 선택: josa('조한글', '은는') → '은'"""
    if not word:
        return pair[1]
    c = ord(word[-1])
    has = 0xAC00 <= c <= 0xD7A3 and (c - 0xAC00) % 28 != 0
    return pair[0] if has else pair[1]


_SENT_ID_TOKEN = r'\[S\d{3,5}(?:·질문)?(?:[ \t]*[,，;~\-–][ \t]*S?\d{3,5}(?:·질문)?)*(?:[ \t]*·[ \t]*근거[ \t]*확인[ \t]*필요)?\]'
_SENT_ID_HEAD_RE = re.compile(r'^([ \t]*)' + _SENT_ID_TOKEN + r'[ \t]?')
_SENT_ID_RE = re.compile(r'[ \t]*' + _SENT_ID_TOKEN)


def clean(line):
    """마크다운 흔적 및 내부 문장 색인 번호([S046], [S001-S003] 등) 제거"""
    line = re.sub(r'\*\*(.+?)\*\*', r'\1', line)
    line = re.sub(r'^#{1,6}\s*', '', line)
    line = _SENT_ID_HEAD_RE.sub(r'\1', line)
    line = _SENT_ID_RE.sub('', line)
    line = re.sub(r' +([.,。)])', r'\1', line)
    return line.replace('`', '').rstrip()


def text_lines(text):
    """결과물 텍스트를 문단 줄 목록으로(코드블록 표시·마크다운 표 구분선 제거)"""
    out = []
    for raw in sanitize_text(text).replace('\r', '').split('\n'):
        l = clean(raw)
        if l.strip().startswith('```') or re.fullmatch(r'\s*\|?[\s:|-]+\|?\s*', l or 'x'):
            continue
        if l.strip().startswith('|'):  # 표 행은 칸을 이어 한 줄로
            cells = [c.strip() for c in l.strip().strip('|').split('|')]
            l = '  '.join(c for c in cells if c)
        out.append(l)
    while out and not out[0].strip():
        out.pop(0)
    while out and not out[-1].strip():
        out.pop()
    return out


class Doc:
    def __init__(self, path):
        self.infos, self.files = open_package(path)
        if 'Contents/section0.xml' not in self.files:
            raise FillError('HWPX 안에 본문(Contents/section0.xml)이 없습니다.')
        self.x = self.files['Contents/section0.xml'].decode('utf-8')

    # ---------- 문단 찾기 ----------
    def paras(self):
        """잎 문단(안에 다른 문단이 없는 문단) 목록: (시작, 끝, 글자, paraPr, 첫 charPr, pageBreak)"""
        out, stack = [], []
        for m in re.finditer(r'<hp:p\b[^>]*>|</hp:p>', self.x):
            if m.group(0).startswith('<hp:p'):
                stack.append([m.start(), m.group(0), False])
            else:
                if not stack:
                    continue
                s, head, has_child = stack.pop()
                if stack:
                    stack[-1][2] = True
                if has_child:
                    continue
                body = self.x[s:m.end()]
                t = ''.join(re.sub(r'<hp:tab\b[^>]*/>', TAB, t) for t in re.findall(r'<hp:t>(.*?)</hp:t>', body, re.S))
                t = re.sub(r'<[^>]+>', '', t).replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&')
                m_ppr = re.search(r'paraPrIDRef="(\d+)"', head)
                ppr = m_ppr.group(1) if m_ppr else '0'
                cpr = (re.search(r'charPrIDRef="(\d+)"', body) or re.search(r'()', '')).group(1) or '0'
                out.append((s, m.end(), t, ppr, cpr, 'pageBreak="1"' in head))
        return sorted(out)

    def find(self, pred, after=0):
        for p in self.paras():
            if p[0] >= after and pred(p[2].strip()):
                return p
        return None

    # ---------- 고치기 ----------
    def sub_text(self, pattern, repl, count=0):
        """<hp:t> 글자 안에서만 바꾼다(속성·태그는 건드리지 않음)"""
        n = [0]

        def one(m):
            if count and n[0] >= count:
                return m.group(0)
            new, k = re.subn(pattern, lambda _: escape(repl), m.group(1), count=(count - n[0]) if count else 0)
            n[0] += k
            return '<hp:t>' + new + '</hp:t>'
        self.x = re.sub(r'<hp:t>(.*?)</hp:t>', one, self.x, flags=re.S)
        return n[0]

    def set_para_text(self, p, text):
        s, e, _, ppr, cpr, pb = p
        head = re.match(r'<hp:p\b[^>]*>', self.x[s:e]).group(0)
        self.x = self.x[:s] + head + f'<hp:run charPrIDRef="{cpr}"><hp:t>{escape(text)}</hp:t></hp:run></hp:p>' + self.x[e:]

    def replace_span(self, s, e, xml):
        self.x = self.x[:s] + xml + self.x[e:]

    def tab_xml(self):
        m = re.search(r'<hp:tab\b[^>]*/>', self.x)
        return m.group(0) if m else '<hp:tab width="2712" leader="0" type="1"/>'

    # ---------- 저장 ----------
    def preview_text(self, limit=1024):
        """Preview/PrvText.txt 용 본문 글자: 비어 있지 않은 문단마다 \\r\\n(한컴 파일과 같음), 탭은 \\t, 앞 limit 자"""
        lines = [p[2].replace(TAB, '\t').strip(' ') for p in self.paras()]
        return '\r\n'.join(l for l in lines if l.strip())[:limit]

    def save(self, out):
        # 양식의 줄 배치 정보는 원래 내용 기준이라, 내용이 바뀌면 빈 공간·겹침이 생긴다 → 모두 지우고 한글이 다시 계산하게 한다
        self.x = re.sub(r'<hp:linesegarray>.*?</hp:linesegarray>', '', self.x, flags=re.S)
        self.x = sanitize_text(self.x)
        self.files['Contents/section0.xml'] = self.x.encode('utf-8')
        if 'Preview/PrvText.txt' in self.files:
            # 미리보기 글자는 옛 양식 내용이라 그대로 두면 안 맞는다 → 저장할 본문으로 다시 채운다.
            # 0바이트면 탐색기·한글 미리보기 창이 빈 칸으로 보인다. 한컴 HWPX 와 kordoc 처럼 UTF-8, 앞 1,024자까지만 쓴다.
            self.files['Preview/PrvText.txt'] = self.preview_text().encode('utf-8')
        # 저장 전에 만든 XML 을 모두 파싱해 본다: 깨진 파일이 "성공"으로 저장되면 한글에서 열리지 않는다
        check_xml_parts(self.files)
        out_dir = os.path.dirname(os.path.abspath(out))
        os.makedirs(out_dir, exist_ok=True)
        if os.name != 'nt' and os.path.realpath(out_dir) == os.path.realpath(OUTPUTS):
            try:
                os.chmod(out_dir, 0o700)
            except OSError:
                pass
        # 같은 폴더의 임시 파일에 쓴 뒤 os.replace: 중간에 실패해도 반쯤 쓴 파일·기존 파일 훼손이 남지 않는다
        fd, tmp = tempfile.mkstemp(prefix='.hwpx-', suffix='.tmp', dir=out_dir)
        try:
            with os.fdopen(fd, 'wb') as fh, zipfile.ZipFile(fh, 'w') as z:
                for i in self.infos:
                    info = zipfile.ZipInfo(i.filename, date_time=i.date_time)
                    info.compress_type = zipfile.ZIP_STORED if i.filename == 'mimetype' else zipfile.ZIP_DEFLATED
                    z.writestr(info, self.files[i.filename])
            os.replace(tmp, out)
        except FillError:
            raise
        except Exception as e:
            raise FillError('HWPX 파일을 저장하지 못했습니다(%s: %s).' % (type(e).__name__, e))
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)


def P(ppr, cpr, text='', page_break=False, tab=None):
    """새 문단 XML. tab 이 있으면 '문'/'답' 뒤에 탭을 넣는다."""
    if tab and re.match(r'^(문|답)(\s|$)', text):
        inner = escape(text[0]) + tab + escape(text[1:].strip())
    else:
        inner = escape(text)
    return (f'<hp:p id="0" paraPrIDRef="{ppr}" styleIDRef="0" pageBreak="{1 if page_break else 0}" '
            f'columnBreak="0" merged="0"><hp:run charPrIDRef="{cpr}"><hp:t>{inner}</hp:t></hp:run></hp:p>')


# ================= 근거 각주 =================
# AI가 문장 끝에 붙인 [자료명](또는 예전 형식 "(근거: 자료명)")을 한글 각주로 바꾼다.
# 첨부 자료 이름과 맞는 괄호만 각주로 바꾸고, [확인 필요]·[별표 4의3] 같은 괄호는 그대로 둔다.
_EXT = r'\.(?:txt|md|hwpx?|hwx|pdf|docx?|xlsx?|jpe?g|png)$'


def _base(name):
    return re.split(r'[\\/]', name)[-1]


def _key(name):
    n = re.sub(_EXT, '', name.strip(), flags=re.I)
    n = re.sub(r'^\s*\d{1,3}\s*[._\-)\s]\s*', '', n)  # 앞 번호(1_, 3. )
    return re.sub(r'[^0-9A-Za-z가-힣]', '', n)


class Notes:
    CITE = re.compile(r'\s*((?:(?:\[[^\[\]\n]{2,160}\]|\(근거\s*[:：][^()\n]{2,200}\))\s*)+)')

    def __init__(self, d, names):
        self.d = d
        self.names = [(n, _key(_base(n))) for n in (names or []) if _key(_base(n))]
        self.n = 0
        self.style = None

    def match(self, part):
        part = re.sub(r'^\s*(?:근거|자료)\s*[:：]\s*', '', part)
        part = re.sub(r'\s*\(줄인 자료\)\s*$', '', part).strip()
        # 모델이 자료 머리말의 역할까지 옮겨 적은 '파일명.txt (신고인)'도 그 파일로 본다
        part = re.sub(r'(\.[A-Za-z0-9]{2,4})\s*\((?:신고인|피신고인|참고인|기관\s*회신|규정|기타|모름)\)$', r'\1', part)
        k = _key(_base(part))
        if len(k) < 2:
            return None
        # 앞 번호만 다른 '1_결정문·2_결정문'이 함께 있으면, 이름을 정확히 적은 자료를 먼저 고르고 그래도 여럿이면 다른 자료로 각주를 달지 않는다
        exact = lambda n: re.sub(_EXT, '', _base(n).strip(), flags=re.I)
        for hits in ([n for n, _ in self.names if exact(n) == exact(part)], [n for n, nk in self.names if k == nk]):
            if hits:
                return hits[0] if len(set(hits)) == 1 else None
        # 정확히 같은 이름이 없으면 한 자료에만 겹칠 때만 연결하고, 애매하거나 없는 이름은 각주로 만들지 않고 글자로 남긴다
        near = [name for name, nk in self.names if len(k) >= 4 and (k in nk or nk in k)]
        return near[0] if len(near) == 1 else None

    def _styles(self):
        """각주용 글자(본문 글꼴 10pt)·문단(여백 없음) 모양을 양식에 한 번만 추가한다"""
        if self.style:
            return self.style
        h = self.d.files['Contents/header.xml'].decode('utf-8')
        cnt_c = int(re.search(r'<hh:charProperties itemCnt="(\d+)"', h).group(1))
        cnt_p = int(re.search(r'<hh:paraProperties itemCnt="(\d+)"', h).group(1))
        base_c = re.search(r'<hh:charPr id="1" .*?</hh:charPr>', h, re.S).group(0)
        new_c = re.sub(r'id="1" height="\d+"', 'id="%d" height="1000"' % cnt_c, base_c, count=1)
        base_p = re.search(r'<hh:paraPr id="0" .*?</hh:paraPr>', h, re.S).group(0)
        new_p = re.sub(r'<hh:paraPr id="0"', '<hh:paraPr id="%d"' % cnt_p, base_p, count=1)
        new_p = re.sub(r'(<hc:(?:intent|left|right|prev|next) value=")-?\d+', r'\g<1>0', new_p)
        new_p = re.sub(r'(<hh:lineSpacing type="PERCENT" value=")\d+', r'\g<1>130', new_p)
        h = h.replace('</hh:charProperties>', new_c + '</hh:charProperties>', 1).replace(
            '<hh:charProperties itemCnt="%d"' % cnt_c, '<hh:charProperties itemCnt="%d"' % (cnt_c + 1), 1)
        h = h.replace('</hh:paraProperties>', new_p + '</hh:paraProperties>', 1).replace(
            '<hh:paraProperties itemCnt="%d"' % cnt_p, '<hh:paraProperties itemCnt="%d"' % (cnt_p + 1), 1)
        self.d.files['Contents/header.xml'] = h.encode('utf-8')
        self.style = (str(cnt_p), str(cnt_c))
        return self.style

    def note_xml(self, names):
        ppr, cpr = self._styles()
        self.n += 1
        text = ', '.join(re.sub(_EXT, '', _base(n), flags=re.I) for n in names)
        return ('<hp:ctrl><hp:footNote number="%d" suffixChar="41" instId="%d"><hp:subList id="" textDirection="HORIZONTAL" '
                'lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">'
                '<hp:p id="0" paraPrIDRef="%s" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="%s">'
                '<hp:ctrl><hp:autoNum num="%d" numType="FOOTNOTE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/></hp:autoNum></hp:ctrl>'
                '<hp:t> %s</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>') % (
            self.n, 1100000000 + self.n * 7919, ppr, cpr, self.n, escape(text))

    def inner(self, text):
        """문단 글자 → run 안쪽 XML(<hp:t>…</hp:t><hp:ctrl>각주</hp:ctrl>…). 각주가 없으면 None"""
        out, pos = [], 0
        for m in self.CITE.finditer(text):
            names, keep = [], []
            for b in re.findall(r'\[([^\[\]\n]+)\]|\(근거\s*[:：]([^()\n]+)\)', m.group(1)):
                raw = b[0] or b[1]
                parts = [x for x in re.split(r'\s*[,，;]\s*', raw) if x.strip()]
                hit = [self.match(x) for x in parts]
                if all(hit):
                    names += [h for h in hit if h not in names]
                else:
                    keep.append('[' + raw + ']' if b[0] else '(근거: ' + raw + ')')
            if not names:
                continue
            rest = text[m.end():]
            punct = rest[:1] if rest[:1] in '.。' else ''  # "~이다 [자료]." → "~이다.¹)"
            out.append('<hp:t>' + escape(text[pos:m.start()] + punct + (' ' + ' '.join(keep) if keep else '')) + '</hp:t>' + self.note_xml(names))
            pos = m.end() + len(punct)
        if not out:
            return None
        out.append('<hp:t>' + escape(text[pos:]) + '</hp:t>')
        return ''.join(out)


def PN(ppr, cpr, text, notes):
    """근거 각주가 들어간 문단. 각주가 없으면 P와 같다"""
    inner = notes.inner(text) if notes else None
    if inner is None:
        return P(ppr, cpr, text)
    return (f'<hp:p id="0" paraPrIDRef="{ppr}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
            f'<hp:run charPrIDRef="{cpr}">{inner}</hp:run></hp:p>')


# ================= 머리말(사건 정보) =================

# 표지 칸은 자리표시만 든 문단이다. 본문 인용 속 "○○○ 사건"(이미 가린 자료) 같은 글은 검사하지 않도록 문단 전체가 자리표시일 때만 본다.
_COVER_PLACEHOLDER = re.compile(r'0{8}|○{3,} 사건|0{8} 사건 결정 이유서')


def check_cover(d):
    """표지의 사건번호(00000000)·사건명(○○○ 사건) 자리표시가 채운 뒤에도 남았으면 저장하지 않고 FillError.
    양식 기본값이 실제 사건번호처럼 남은 채 제출되는 사고를 막는다(조사기록목록처럼 양식에 원래 없는 곳에는 부르지 않는다)."""
    if any(_COVER_PLACEHOLDER.fullmatch(p[2].strip()) for p in d.paras()):
        raise FillError('표지의 사건번호·사건명이 비어 있어요. 저장 창에서 사건번호와 사건명을 넣어 주세요.')

def fill_meta(d, meta):
    no, name = meta.get('caseNo', '').strip(), meta.get('caseName', '').strip()
    inv, part = meta.get('investigator', '').strip(), meta.get('participant', '').strip()
    if no:
        d.sub_text(r'0{8}', no)
    if name:
        d.sub_text(r'○{3,}(?= 사건)', name)
    if meta.get('datetime'):
        d.sub_text(r'202 \. 0\. 0\. 00:00경', meta['datetime'].strip() + '경')
    if meta.get('room'):
        d.sub_text(r'진술청취실○', '진술청취실' + meta['room'].strip())
    if inv:
        d.sub_text(r'조사관 ○○○은 조사관 ○○○을', f'조사관 {inv}{josa(inv, "은는")} 조사관 {part or "○○○"}{josa(part, "을를") if part else "을"}')
        d.sub_text(r'조사관 ○○○$', f'조사관 {inv}')
    if meta.get('role'):
        d.sub_text(r'신고인\(또는 참고인, 피해자\)', meta['role'].strip())
    if meta.get('person'):  # 성명은 '성  명 :' 칸 옆 칸에 넣는다(작성 예시와 같은 위치)
        _field(d, '성  명 :', meta['person'].strip())
    if inv or meta.get('team') or meta.get('phone') or meta.get('email'):
        d.sub_text(r'조사0팀 ○○○ 조사관 / 00-0000-0000 / ○○○○@example\.org',
                   f'{meta.get("team") or "조사0팀"} {inv or "○○○"} 조사관 / {meta.get("phone") or "00-0000-0000"} / {meta.get("email") or "○○○○@example.org"}')
    org_name = (agency.load().get('org_name') or '').strip()
    if org_name and org_name != '○○기관':
        d.sub_text(r'○○기관', org_name)


# ================= 문답조서 =================

_QA_HEAD = re.compile(r'^\s*#{1,6}\s*(?:\[I\d+\]\s*)?(.+?)\s*$')
_QA_Q = re.compile(r'^(\s*)문\s*\d{1,3}\s*\.\s+(.*)$')
_QA_A = re.compile(r'^(\s*)답\s*:\s*(.*)$')


def qa_for_form(text):
    """동봉 스킬 문답 형식(#### [I1] 소주제 / 문 1. … / 답 :)을 기관 양식 형식([소주제] / 문 … / 답)으로 되돌린다.
    번호는 양식에 넣지 않는다(질문 순서는 양식 문단 순서로 드러난다). 예전 형식 글은 그대로 지나간다."""
    out = []
    for line in (text or '').replace('\r\n', '\n').split('\n'):
        m = _QA_HEAD.match(line)
        if m:
            out.append('[%s]' % m.group(1).strip())
            continue
        m = _QA_Q.match(line)
        # 번호 뒤에 「숫자.」가 하나만 이어지면(문 5. 14. 회의…) 번호가 아니라 날짜(월. 일.)라 그대로 둔다(web/checks.js stripNo 와 같은 규칙)
        if m and len(re.findall(r'\d{1,4}\s*\.', (re.match(r'(?:\d{1,4}\s*\.\s*)*', m.group(2)).group(0)))) != 1:
            out.append('%s문 %s' % (m.group(1), m.group(2)))
            continue
        m = _QA_A.match(line)
        if m:
            out.append(('%s답 %s' % (m.group(1), m.group(2))).rstrip())
            continue
        out.append(line)
    return '\n'.join(out)


def fill_qa(kind, qa_text, meta, out):
    d = Doc(os.path.join(TEMPLATES, kind + '.hwpx'))
    fill_meta(d, meta)
    ps = d.paras()
    # 빈 문/답 자리(내용 없는 '문⇥', '답⇥' 문단이 이어진 구간)
    idx = [i for i, p in enumerate(ps) if p[2] in ('문' + TAB, '답' + TAB)]
    if not idx:
        raise FillError('양식에서 빈 문답 자리를 찾지 못했습니다')
    run = [idx[0]]
    for i in idx[1:]:
        if i == run[-1] + 1:
            run.append(i)
        else:
            break
    first, last = ps[run[0]], ps[run[-1]]
    ppr, cpr, pb, tab = first[3], first[4], first[5], d.tab_xml()
    xml, started = [], False
    for line in text_lines(qa_text):
        l = line.strip()
        if not l:
            continue
        if re.fullmatch(r'\[.+\]', l) and started:
            xml.append(P(ppr, cpr, ''))  # 소주제 앞 빈 문단 하나(작성 예시와 같은 배치)
        xml.append(P(ppr, cpr, l, page_break=pb and not started, tab=tab))
        started = True
    d.replace_span(first[0], last[1], ''.join(xml))
    check_cover(d)
    d.save(out)
    return out


# ================= 조사결과보고서 · 사전조사 결과보고서 =================

def _between(d, start_text, end_pred, lines, indent, heading_re=None, body_style=None, notes=None):
    """제목 문단(start_text) 다음부터 end_pred 문단 앞까지를 lines 로 바꾼다. body_style=(paraPr, charPr)로 본문 서식 지정 가능."""
    ps = d.paras()
    st = next((p for p in ps if p[2].strip() == start_text.strip()), None)
    if not st:
        raise FillError('양식에서 "%s" 항목을 찾지 못했습니다' % start_text.strip())
    en = next((p for p in ps if p[0] > st[0] and end_pred(p[2].strip())), None)
    if not en:
        raise FillError('"%s" 항목의 끝을 찾지 못했습니다' % start_text.strip())
    inside = [p for p in ps if st[1] <= p[0] < en[0]]
    # 본문 문단 서식 = 지우는 구간에서 제목과 서식이 다른 첫 문단, 소제목 서식 = 제목 문단
    body = next((p for p in inside if p[3] != st[3]), inside[0] if inside else st)
    bppr, bcpr = body_style or (body[3], (body[4] if body[4] != '16' else '1'))
    hppr, hcpr = st[3], st[4]
    xml = []
    for line in lines:
        l = line.strip()
        # "1) 피신고인은 ~라고 진술하였다."는 번호 붙은 본문이다. 소제목 서식을 입히면 굵어지고 문장 끝 [자료명]도 각주가 되지 않는다
        if heading_re and re.match(heading_re, l) and not re.search(r'다\.(?:\s*\[[^\]]*\])*$', l):
            depth = 0 if re.match(r'^[가-하]\.', l) else 1
            xml.append(P(hppr, hcpr, ' ' * (indent + 2 * depth) + l))
        else:
            deep = 2 if re.match(r'^\d+\)\s', l) else 4 if re.match(r'^[가-하]\)\s', l) else 0  # 가. 아래의 1), 1) 아래의 가)
            xml.append(PN(bppr, bcpr, (' ' * (indent + deep) + l) if l else '', notes))
    d.replace_span(st[1], en[0], ''.join(xml))


def _field(d, label, value):
    if not value:
        return
    ps = d.paras()
    for i, p in enumerate(ps):
        if p[2].strip() == label and i + 1 < len(ps):
            d.set_para_text(ps[i + 1], value)
            return


def _parse_overview(text):
    vals = {}
    for l in text_lines(text):
        m = re.match(r'^\s*[-•]?\s*(사건번호|신고일|사건명|신고인|피신고인|피해자|참고인)\s*[:：]\s*(.*)$', l)
        if m:
            vals[m.group(1)] = m.group(2).strip()
    return vals


def _bullets(text):
    out = []
    for l in text_lines(text):
        l = l.strip()
        if not l or re.match(r'^(Ⅱ|Ⅲ)\.', l):
            continue
        l = re.sub(r'^[-•*]\s*', '', l)
        out.append('• ' + l)
    return out


def _body(text, drop_heading=None):
    lines = [l for l in text_lines(text) if l.strip()]  # 문단 간격은 서식이 맡으므로 빈 줄은 넣지 않는다
    if drop_heading:
        lines = [l for l in lines if not re.match(drop_heading, l.strip())]
    return lines


REPORT_SLOTS = {
    'report': {'overview': 'Ⅰ. 사건 개요', 'progress': 'Ⅱ. 조사 주요 경과', 'purpose': 'Ⅲ. 신고취지', 'basic': 'Ⅳ-1. 기초사실',
               'statements': 'Ⅳ-2. 진술요지', 'facts': 'Ⅳ-3. 확인된 사실', 'conclusion': 'Ⅴ-1. 결론', 'measures': 'Ⅴ-2. 조치사항', 'review': 'Ⅵ. 검토 의견'},
    'precheck': {'overview': 'Ⅰ. 사건 개요', 'progress': 'Ⅱ. 조사 진행 경과', 'purpose': 'Ⅲ. 신고취지', 'result': 'Ⅳ. 조사결과',
                 'judgment': 'Ⅴ. 판단', 'review': 'Ⅵ. 검토 의견'},
}
EMPTY_REVIEW = {'report': '가. 관련 규정: [확인 필요]\n나. 인용 또는 기각 사유: [확인 필요]\n다. 결정문 작성 여부: [확인 필요]',
                'precheck': '가. 관련규정 : [확인 필요]\n나. 각하사유 : [확인 필요]'}


def ordered_slot_keys(kind, slots):
    """보고서·사전조사 슬롯을 표준 장절 순서(REPORT_SLOTS)대로 반환하고, 정의되지 않은 추가 키만 뒤에 정렬해 붙인다."""
    if not isinstance(slots, dict):
        return []
    known = list(REPORT_SLOTS.get(kind, {}).keys())
    seen = set(known)
    extra = sorted(k for k in slots.keys() if k not in seen)
    return [k for k in known if k in slots] + extra


def missing_slots(kind, slots):
    """AI가 쓰지 않아 비어 있는 보고서 칸 이름 목록"""
    return [label for key, label in REPORT_SLOTS.get(kind, {}).items() if not (slots.get(key) or '').strip()]


def fill_report(kind, slots, meta, out, sources=None):
    """kind: report(조사결과보고서) | precheck(사전조사 결과보고서). slots: {overview, progress, purpose, basic, statements, facts, conclusion, measures, review, judgment, result}
    빈 칸은 양식의 예시 문구가 실제 판단처럼 남지 않도록 [확인 필요]로 채운다."""
    slots = {k: (v if (v or '').strip() else '[확인 필요]') for k, v in slots.items()}
    for key in REPORT_SLOTS.get(kind, {}):
        slots.setdefault(key, '[확인 필요]')
    if slots['review'] == '[확인 필요]':
        slots['review'] = EMPTY_REVIEW[kind]
    d = Doc(os.path.join(TEMPLATES, kind + '.hwpx'))
    ov = _parse_overview(slots.get('overview', ''))
    meta = dict(meta)
    if not meta.get('caseNo') and re.fullmatch(r'\d{8}', ov.get('사건번호', '')):
        meta['caseNo'] = ov['사건번호']
    fill_meta(d, meta)
    for label in ('사건번호', '신고일', '사건명', '신고인', '피신고인', '피해자', '참고인'):
        # 사용자가 입력한 사건번호·사건명이 AI가 쓴 값보다 우선
        v = (meta.get('caseNo') if label == '사건번호' else '') or (meta.get('caseName') if label == '사건명' else '') or ov.get(label)
        _field(d, label + ':', v)
    roman = lambda n: (lambda t: t.startswith(n))
    nt = Notes(d, sources)  # 문장 끝 [자료명] → 한글 각주
    if kind == 'report':
        _between(d, 'Ⅱ. 조사 주요 경과', roman('Ⅲ.'), _bullets(slots.get('progress', '')), 2)
        _between(d, 'Ⅲ. 신고취지', roman('Ⅳ.'), _body(slots.get('purpose', ''), r'^Ⅲ\.'), 2, notes=nt)
        _between(d, '1. 기초사실', lambda t: t.startswith('2. 당사자'), _body(slots.get('basic', ''), r'^(Ⅳ\.|1\.\s*기초사실)'), 4, notes=nt)
        _between(d, '2. 당사자 및 관계인 진술요지', lambda t: t.startswith('3. 확인된 사실'),
                 _body(slots.get('statements', ''), r'^(Ⅳ\.|1\.\s*당사자|2\.\s*당사자)'), 6, r'^([가-하]\.|\d+\))\s', notes=nt)
        _between(d, '3. 확인된 사실', roman('Ⅴ.'), _body(slots.get('facts', ''), r'^(Ⅳ\.|2\.\s*확인된|3\.\s*확인된)'), 4, notes=nt)
        _between(d, '1. 결론', lambda t: t.startswith('2. 조치사항'), _body(slots.get('conclusion', ''), r'^(Ⅴ\.|1\.\s*결론)'), 4, notes=nt)
        _between(d, '2. 조치사항', roman('Ⅵ.'), _body(slots.get('measures', ''), r'^2\.\s*조치사항'), 4, notes=nt)
        _between(d, 'Ⅵ. 검토 의견', lambda t: t.startswith('붙임'), _body(slots.get('review', ''), r'^Ⅵ\.') + [''], 2)
    else:
        _between(d, 'Ⅱ. 조사 진행 경과', roman('Ⅲ.'), _bullets(slots.get('progress', '')), 2)
        _between(d, 'Ⅲ. 신고취지', roman('Ⅳ.'), _body(slots.get('purpose', ''), r'^Ⅲ\.'), 2)
        _between(d, 'Ⅳ. 조사결과 (조사내용에 따라 당사자 진술 및 확인된 사실 등 항목 추가)', roman('Ⅴ.'),
                 _body(slots.get('result', ''), r'^Ⅳ\.'), 2, r'^([가-하]\.|\d+\))\s')
        guide = d.find(lambda t: t.startswith('Ⅳ. 조사결과'))
        if guide:  # 양식의 작성 안내 문구(파란 글씨) 제거
            d.set_para_text(guide, 'Ⅳ. 조사결과')
        _between(d, 'Ⅴ. 판단', roman('Ⅵ.'), _body(slots.get('judgment', ''), r'^Ⅴ\.'), 2)
        review = slots.get('review', '')
        kind_txt = '신고취하에 따른 종결' if re.search(r'취하', review) and not re.search(r'각하', review) else '각하'
        head = d.find(lambda t: t.startswith('Ⅵ. 검토 의견'))
        if head:
            d.set_para_text(head, 'Ⅵ. 검토 의견 : ' + kind_txt)
        # 양식의 <각하 시> 안내 문단은 파란 글씨라, 판단(Ⅴ) 본문의 검은 글씨 서식을 빌린다
        ps = d.paras()
        h5 = next((i for i, p in enumerate(ps) if p[2].strip() == 'Ⅴ. 판단'), None)
        style = (ps[h5 + 1][3], ps[h5 + 1][4]) if h5 is not None and h5 + 1 < len(ps) else None
        _between(d, 'Ⅵ. 검토 의견 : ' + kind_txt, lambda t: t.startswith('붙임'), _body(review, r'^Ⅵ\.') + [''], 2, body_style=style)
    check_cover(d)
    d.save(out)
    return out


# ================= 조사기록목록 =================

def _build_record_list_doc(rows, meta):
    """조사기록목록 Doc 객체를 채워 반환한다(단독 저장·표지 합본 공용)."""
    d = Doc(os.path.join(TEMPLATES, 'record_list.hwpx'))
    clean_meta = dict(meta or {})
    inv = (clean_meta.get('investigator') or '').strip()
    if inv.startswith('조사관'):
        inv = inv[3:].strip()
    clean_meta['investigator'] = inv
    fill_meta(d, clean_meta)

    tbls = list(re.finditer(r'<hp:tbl\b[^>]*rowCnt="(\d+)"[^>]*>(.*?)</hp:tbl>', d.x, re.S))
    if len(tbls) < 2:
        raise FillError('양식에서 기록 목록 표를 찾지 못했습니다')

    # 첫 번째 표: 사건번호는 (2,1), 담당자는 (2,3)('조사관 ○○○' → '조사관 {담당자}')에 넣는다
    hdr = tbls[0].group(0)
    case_no = (clean_meta.get('caseNo') or '').strip()
    if case_no:
        hdr = _set_tbl_cell(hdr, 2, 1, case_no)
    if inv:
        hdr = _set_tbl_cell(hdr, 2, 3, '조사관 ' + inv)

    # 두 번째 표: 5열 목록 표 (번호 | 기 록 명 | 작성자(제출자) | 작성일(제출일) | 쪽수)
    tbl = tbls[1]
    trs = list(re.finditer(r'<hp:tr\b.*?</hp:tr>', tbl.group(2), re.S))
    header, data = trs[0], trs[1:]
    proto = data[-1].group(0)
    need = max(len(rows), len(data))
    new_rows = []
    for r in range(need):
        tr = data[r].group(0) if r < len(data) else proto
        tr = re.sub(r'rowAddr="\d+"', f'rowAddr="{r + 1}"', tr)
        vals = (list(rows[r]) + [''] * 5)[:5] if r < len(rows) else [''] * 5
        for col in range(5):
            lw = 'SQUEEZE' if col in (3, 4) else None
            tr = _set_tbl_cell(tr, r + 1, col, vals[col], line_wrap=lw)
        tr = re.sub(r'<hp:linesegarray>.*?</hp:linesegarray>', '', tr, flags=re.S)
        new_rows.append(tr)
    inner = tbl.group(2)
    body = inner[:header.end()] + ''.join(new_rows) + inner[data[-1].end():]
    head = d.x[tbl.start():tbl.start(2)]
    head = re.sub(r'rowCnt="\d+"', f'rowCnt="{need + 1}"', head)
    list_xml = head + body + '</hp:tbl>'
    # 뒤쪽 표부터 바꿔 앞쪽 인덱스가 밀리지 않게 한다
    d.x = d.x[:tbl.start()] + list_xml + d.x[tbl.end():]
    d.x = d.x[:tbls[0].start()] + hdr + d.x[tbls[0].end():]
    return d


def fill_record_list(rows, meta, out):
    """조사기록목록(번호·기록명·작성자(제출자)·작성일(제출일)·쪽수)을 채워 저장한다."""
    d = _build_record_list_doc(rows, meta)
    d.save(out)
    return out


# ================= 결정 이유서 =================

def _need_para(ps, pred, label):
    p = next((x for x in ps if pred(x[2].strip())), None)
    if p is None:
        raise FillError('양식에서 "%s" 기준 문단을 찾지 못했습니다' % label)
    return p


def fill_reason(text, meta, out):
    """결정 이유서(reason.hwpx) 기관 머리 표를 유지하고 Ⅰ~Ⅴ 본문을 채워 저장한다."""
    d = Doc(os.path.join(TEMPLATES, 'reason.hwpx'))
    fill_meta(d, meta or {})
    # 머리 표의 '00000000 사건 결정 이유서'에 사건번호 채우기(없으면 양식 기본값 유지)
    case_no = (meta or {}).get('caseNo') or ''
    case_no = case_no.strip()
    if case_no:
        d.x = d.x.replace('00000000 사건 결정 이유서', '%s 사건 결정 이유서' % escape(case_no), 1)
    ps = d.paras()
    h1 = _need_para(ps, lambda t: t.startswith('Ⅰ.'), 'Ⅰ.')
    h4 = next((x for x in ps if x[2].strip().startswith('Ⅳ.')), h1)
    sub = _need_para(ps, lambda t: t.startswith('1. 신고취지'), '1. 신고취지')
    body = _need_para(ps, lambda t: t == '신고취지 기재', '신고취지 기재')
    end = _need_para(ps, lambda t: t.startswith('Ⅴ.'), 'Ⅴ.')
    org_pat = re.escape((agency.load().get('org_name') or '○○기관').strip())
    # 모델이 머리 표에 이미 있는 서식·기관명·제목을 본문 맨 앞에 반복한 경우 중복 방지를 위해 건너뛴다
    skip_head = re.compile(r'^(?:■\s*조사\s*규정|\[별지[^\]]*\]|' + org_pat + r'$|○○기관$|제\s*목$|.*사건\s*결정\s*이유서(?:\(심의\))?$)') 
    xml = []
    for line in text_lines(text):
        l = line.strip()
        if not l or skip_head.match(l):
            continue
        if re.match(r'^(Ⅳ|Ⅴ)\.', l):
            xml.append(P(h4[3], h4[4], l))
        elif re.match(r'^(Ⅰ|Ⅱ|Ⅲ)\.', l):
            xml.append(P(h1[3], h1[4], l))
        elif re.match(r'^[1-3]\.\s*(?:신고취지|확인된\s*사실|결정\s*이유)', l) or l in ('신고취지', '확인된 사실', '결정 이유'):
            xml.append(P(sub[3], sub[4], l))
        elif re.match(r'^[가-하]\.\s', l):
            xml.append(P(sub[3], sub[4], '  ' + l))
        else:
            xml.append(P(body[3], '1', ('  ' if re.match(r'^\d+\)\s', l) else '    ') + l))
    d.replace_span(h1[0], end[1], ''.join(xml))
    # 줄 배치 정보는 지워 한글이 새 문단 길이에 맞게 자동 계산하도록 한다
    d.x = re.sub(r'<hp:linesegarray>.*?</hp:linesegarray>', '', d.x, flags=re.S)
    check_cover(d)
    d.save(out)
    return out


# ================= 일반 문서(신고서 분석 등) =================

def plain_lines(text):
    """마크다운 결과물을 (종류, 글) 줄로. 표는 행마다 '머리: 값 / 머리: 값' 한 문단으로 푼다."""
    out, header = [], None
    for raw in text.replace('\r', '').split('\n'):
        l = raw.strip()
        if not l or l.startswith('```'):
            header = None if not l else header
            continue
        if l.startswith('|'):
            cells = [c.strip() for c in l.strip('|').split('|')]
            if all(re.fullmatch(r':?-+:?', c) for c in cells if c):
                continue
            if header is None:
                header = cells
                continue
            pairs = ['%s: %s' % (h, clean(v)) for h, v in zip(header, cells) if v and h]
            out.append(('item', '• ' + ' / '.join(pairs)))
            continue
        header = None
        if re.match(r'^#{1,3}\s', l):
            out.append(('h1', clean(l)))
        elif re.match(r'^#{4,6}\s', l):
            out.append(('h2', clean(l)))
        else:
            l = clean(l)
            out.append(('item' if re.match(r'^([-*•]|\d+[.)])\s', l) else 'body', re.sub(r'^[-*]\s', '- ', l)))
    return out


def fill_plain(title, text, meta, out):
    """이유문 양식(제33호의2)의 글꼴·여백을 빌려 제목 + 본문만 있는 문서를 만든다."""
    d = Doc(os.path.join(TEMPLATES, 'reason.hwpx'))
    ps = d.paras()
    h1 = _need_para(ps, lambda t: t.startswith('Ⅰ.'), 'Ⅰ.')
    sub = _need_para(ps, lambda t: t.startswith('1. 신고취지'), '1. 신고취지')
    body = _need_para(ps, lambda t: t == '신고취지 기재', '신고취지 기재')
    end = _need_para(ps, lambda t: t.startswith('Ⅴ.'), 'Ⅴ.')
    head = ' '.join(x for x in (meta.get('caseNo'), meta.get('caseName')) if x)
    xml = [P(h1[3], h1[4], title)]
    if head:
        xml.append(P(body[3], '1', '사건: ' + head))
    for kind, l in plain_lines(text):
        if kind == 'h1':
            xml.append(P(h1[3], h1[4], l))
        elif kind == 'h2':
            xml.append(P(sub[3], sub[4], '  ' + l))
        else:
            xml.append(P(body[3], '1', ('  ' if kind == 'item' else '    ') + l))
    d.replace_span(h1[0], end[1], ''.join(xml))
    first = d.x.find('<hp:tbl')  # 위쪽 기관 머리 표 제거(fill_reason 과 같음)
    if 0 <= first < h1[0]:
        depth = 0
        for m in re.finditer(r'<hp:tbl\b|</hp:tbl>', d.x[first:]):
            depth += 1 if m.group(0).startswith('<hp:tbl') else -1
            if depth == 0:
                d.x = d.x[:first] + d.x[first + m.end():]
                break
    d.save(out)
    return out


# ================= 사건기록 표지 · 기록목록 =================

def _set_cell_xml(tc_xml, text, line_wrap=None):
    """표 셀(<hp:tc>) 안의 첫 문단 스타일(paraPr/charPr)을 유지한 채 텍스트를 채운다(줄바꿈·한 줄로 입력 지원)."""
    sub = re.search(r'(<hp:subList\b[^>]*>)(.*?)(</hp:subList>)', tc_xml, re.S)
    if not sub:
        return tc_xml
    open_tag = sub.group(1)
    if line_wrap:
        # 한글 표 셀 '한 줄로 입력' 옵션은 <hp:subList lineWrap="SQUEEZE"> 속성으로 저장된다
        if 'lineWrap=' in open_tag:
            open_tag = re.sub(r'lineWrap="[^"]*"', f'lineWrap="{line_wrap}"', open_tag)
        else:
            open_tag = open_tag[:-1] + f' lineWrap="{line_wrap}">'
    inner = sub.group(2)
    p_head = re.search(r'<hp:p\b[^>]*>', inner)
    cpr = re.search(r'charPrIDRef="(\d+)"', inner)
    head = p_head.group(0) if p_head else '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
    cid = cpr.group(1) if cpr else '0'
    lines = str(text or '').replace('\r', '').split('\n')
    ps = ''.join(f'{head}<hp:run charPrIDRef="{cid}"><hp:t>{escape(ln)}</hp:t></hp:run></hp:p>' for ln in lines)
    return tc_xml[:sub.start(1)] + open_tag + ps + tc_xml[sub.end(2):]


def _set_tbl_cell(tbl_xml, row, col, text, line_wrap=None):
    """표 XML 안에서 (rowAddr, colAddr)가 일치하는 셀의 글자를 바꾼다."""
    pat = re.compile(
        r'<hp:tc\b(?:(?!</hp:tc>).)*?<hp:cellAddr\s+colAddr="%d"\s+rowAddr="%d"\s*/>(?:(?!</hp:tc>).)*?</hp:tc>' % (col, row),
        re.S
    )
    m = pat.search(tbl_xml)
    if not m:
        return tbl_xml
    return tbl_xml[:m.start()] + _set_cell_xml(m.group(0), text, line_wrap=line_wrap) + tbl_xml[m.end():]


def _build_case_cover_doc(data):
    """사건기록(표지) Doc 객체를 채워 반환한다(단독 저장·합본 공용)."""
    d = Doc(os.path.join(TEMPLATES, 'case_cover.hwpx'))
    tbl = re.search(r'<hp:tbl\b[^>]*>.*?</hp:tbl>', d.x, re.S)
    if not tbl:
        raise FillError('표지 양식에서 표를 찾지 못했습니다')
    t = tbl.group(0)
    receipt = (data.get('receiptType') or '신고').strip()
    cats = data.get('categories') or []
    if isinstance(cats, str):
        cats = [c.strip() for c in re.split(r'[,/\s]+', cats) if c.strip()]
    manager = (data.get('manager') or '').strip()
    updates = [
        (2, 1, (data.get('caseNo') or '').strip(), None),
        (2, 9, ('■ 신고' if receipt != '직권' else '□ 신고'), None),
        (2, 11, ('■ 직권' if receipt == '직권' else '□ 직권'), None),
        (3, 9, ('■ 비리' if '비리' in cats else '□ 비리'), None),
        (3, 11, ('■ 인권' if '인권' in cats else '□ 인권'), None),
        (4, 1, (data.get('caseName') or '').strip(), None),
        (5, 1, (data.get('reporter') or '').strip(), None),
        (6, 1, (data.get('respondent') or '').strip(), None),
        (7, 1, (data.get('result') or '').strip(), None),
        # 신고일·종결일 칸은 날짜가 두 줄로 넘어가지 않도록 한글 '한 줄로 입력'(SQUEEZE)을 적용한다
        (8, 3, (data.get('reportDate') or '').strip(), 'SQUEEZE'),
        (9, 3, (data.get('closeDate') or '').strip(), 'SQUEEZE'),
        (9, 6, (data.get('closeNote') or '').strip(), None),
        # 조치요청(10,3 / 10,6)은 각하건이라 비워 둔다
        (11, 1, (data.get('note') or '').strip(), None),
        (12, 1, (data.get('dept') or '').strip(), None),
        (12, 8, manager, None),
    ]
    for r, c, val, lw in updates:
        t = _set_tbl_cell(t, r, c, val, line_wrap=lw)
    if (data.get('volume') or '').strip():
        t = _set_tbl_cell(t, 0, 10, data['volume'].strip())
    d.x = d.x[:tbl.start()] + t + d.x[tbl.end():]
    return d


def fill_case_cover(data, out):
    """사건기록(표지)에 사건 정보를 채워 저장한다(조치요청 칸은 비워 둔다)."""
    d = _build_case_cover_doc(data)
    d.save(out)
    return out


def _remap_attr(xml_str, attr, id_map):
    """XML 문자열의 attr="N" 값을 id_map 기준으로 치환한다."""
    if not id_map:
        return xml_str
    return re.sub(
        rf'({attr}=")(\d+)(")',
        lambda m: f'{m.group(1)}{id_map.get(m.group(2), m.group(2))}{m.group(3)}',
        xml_str,
    )


def _merge_header_and_section(d1, d2):
    """두 HWPX Doc(d1=표지, d2=조사기록목록)의 header.xml 정의(글꼴·테두리·탭·글자·문단·스타일)를
    ID 충돌 없이 합치고, d2 본문을 Contents/section1.xml(새 구역=새 쪽)로 이어 붙인다.
    구역을 나누면 두 서식의 여백·테두리·글꼴이 서로 깨지지 않고 한 한글 파일에 완벽히 공존한다."""
    h1 = d1.files['Contents/header.xml'].decode('utf-8')
    h2 = d2.files['Contents/header.xml'].decode('utf-8')

    # 1) fontfaces (언어별 font id 오프셋 병합)
    font_map = {}  # lang_lower -> {old_id_str: new_id_str}
    for m2 in re.finditer(r'<hh:fontface\s+lang="([^"]+)"\s+fontCnt="(\d+)">(.*?)</hh:fontface>', h2, re.S):
        lang, _, body2 = m2.group(1), int(m2.group(2)), m2.group(3)
        m1 = re.search(rf'(<hh:fontface\s+lang="{re.escape(lang)}"\s+fontCnt=")(\d+)(">)(.*?)(</hh:fontface>)', h1, re.S)
        if not m1:
            continue
        base_cnt = int(m1.group(2))
        lmap = {}
        appended = []
        for fm in re.finditer(r'<hh:font\b[^>]*\bid="(\d+)"[^>]*>.*?</hh:font>', body2, re.S):
            old_id = fm.group(1)
            new_id = str(base_cnt + len(appended))
            lmap[old_id] = new_id
            el = re.sub(r'(\bid=")\d+(")', lambda mm: mm.group(1) + new_id + mm.group(2), fm.group(0), count=1)
            appended.append(el)
        font_map[lang.lower()] = lmap
        new_cnt = base_cnt + len(appended)
        joined = ''.join(appended)
        h1 = h1[:m1.start()] + f'{m1.group(1)}{new_cnt}{m1.group(3)}{m1.group(4)}{joined}{m1.group(5)}' + h1[m1.end():]

    def _merge_collection(h_dst, h_src, parent_tag, item_tag, start_from_max=False, transform=None):
        m1 = re.search(rf'(<hh:{parent_tag}\b[^>]*\bitemCnt=")(\d+)("[^>]*>)(.*?)(</hh:{parent_tag}>)', h_dst, re.S)
        m2 = re.search(rf'<hh:{parent_tag}\b[^>]*>(.*?)</hh:{parent_tag}>', h_src, re.S)
        if not (m1 and m2):
            return h_dst, {}
        ids1 = [int(x) for x in re.findall(rf'<hh:{item_tag}\b[^>]*\bid="(\d+)"', m1.group(4))]
        offset = (max(ids1) + 1) if ids1 else (1 if start_from_max else 0)
        # borderFills 는 1부터 시작하므로 1-based 순번, 나머지는 0-based 순번으로 이어 붙인다
        id_map = {}
        appended = []
        for idx, im in enumerate(re.finditer(rf'<hh:{item_tag}\b[^>]*\bid="(\d+)"[^>]*>.*?</hh:{item_tag}>', m2.group(1), re.S)):
            old_id = im.group(1)
            new_id = str(offset + idx)
            id_map[old_id] = new_id
            el = re.sub(r'(\bid=")\d+(")', lambda mm: mm.group(1) + new_id + mm.group(2), im.group(0), count=1)
            if transform:
                el = transform(el)
            appended.append(el)
        new_cnt = int(m1.group(2)) + len(appended)
        joined = ''.join(appended)
        h_dst = h_dst[:m1.start()] + f'{m1.group(1)}{new_cnt}{m1.group(3)}{m1.group(4)}{joined}{m1.group(5)}' + h_dst[m1.end():]
        return h_dst, id_map

    # 2) borderFills (1-based) & tabProperties (0-based)
    h1, bf_map = _merge_collection(h1, h2, 'borderFills', 'borderFill', start_from_max=True)
    h1, tab_map = _merge_collection(h1, h2, 'tabProperties', 'tabPr')

    # 3) charProperties (borderFillIDRef + fontRef 7개 언어 ID 치환)
    def _xform_charpr(el):
        el = _remap_attr(el, 'borderFillIDRef', bf_map)
        def _fix_fontref(m):
            tag = m.group(0)
            for lang_l, lmap in font_map.items():
                tag = _remap_attr(tag, lang_l, lmap)
            return tag
        return re.sub(r'<hh:fontRef\b[^>]*/?>', _fix_fontref, el)

    h1, cp_map = _merge_collection(h1, h2, 'charProperties', 'charPr', transform=_xform_charpr)

    # 4) paraProperties (tabPrIDRef + borderFillIDRef 치환)
    def _xform_parapr(el):
        el = _remap_attr(el, 'tabPrIDRef', tab_map)
        el = _remap_attr(el, 'borderFillIDRef', bf_map)
        return el

    h1, pp_map = _merge_collection(h1, h2, 'paraProperties', 'paraPr', transform=_xform_parapr)

    # 5) styles (nextStyleIDRef + paraPrIDRef + charPrIDRef 치환)
    st_ids1 = [int(x) for x in re.findall(r'<hh:style\b[^>]*\bid="(\d+)"', h1)]
    st_offset = (max(st_ids1) + 1) if st_ids1 else 0
    m_st2 = re.search(r'<hh:styles\b[^>]*>(.*?)</hh:styles>', h2, re.S)
    st_pre_map = {}
    if m_st2:
        for idx, sm in enumerate(re.finditer(r'<hh:style\b[^>]*\bid="(\d+)"', m_st2.group(1))):
            st_pre_map[sm.group(1)] = str(st_offset + idx)

    def _xform_style(el):
        el = _remap_attr(el, 'nextStyleIDRef', st_pre_map)
        el = _remap_attr(el, 'paraPrIDRef', pp_map)
        el = _remap_attr(el, 'charPrIDRef', cp_map)
        return el

    h1, st_map = _merge_collection(h1, h2, 'styles', 'style', transform=_xform_style)

    # 6) secCnt 증가 (1 → 2)
    h1 = re.sub(r'(<hh:head\b[^>]*\bsecCnt=")(\d+)(")', lambda m: f'{m.group(1)}{int(m.group(2)) + 1}{m.group(3)}', h1, count=1)
    d1.files['Contents/header.xml'] = h1.encode('utf-8')

    # 7) d2 본문(section0.xml) 의 모든 IDRef 치환 후 Contents/section1.xml 로 추가
    sec1 = d2.x
    sec1 = _remap_attr(sec1, 'borderFillIDRef', bf_map)
    sec1 = _remap_attr(sec1, 'charPrIDRef', cp_map)
    sec1 = _remap_attr(sec1, 'paraPrIDRef', pp_map)
    sec1 = _remap_attr(sec1, 'styleIDRef', st_map)
    sec1 = re.sub(r'<hp:linesegarray>.*?</hp:linesegarray>', '', sec1, flags=re.S)
    d1.files['Contents/section1.xml'] = sec1.encode('utf-8')

    sec0_info = next((i for i in d1.infos if i.filename == 'Contents/section0.xml'), d1.infos[0])
    sec1_info = zipfile.ZipInfo('Contents/section1.xml', date_time=sec0_info.date_time)
    sec0_pos = d1.infos.index(sec0_info)
    d1.infos.insert(sec0_pos + 1, sec1_info)

    # 8) content.hpf 매니페스트·스파인에 section1 등록
    hpf = d1.files['Contents/content.hpf'].decode('utf-8')
    if 'Contents/section1.xml' not in hpf:
        hpf = hpf.replace(
            '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>',
            '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
            '<opf:item id="section1" href="Contents/section1.xml" media-type="application/xml"/>',
            1,
        )
        hpf = hpf.replace(
            '<opf:itemref idref="section0" linear="yes"/>',
            '<opf:itemref idref="section0" linear="yes"/><opf:itemref idref="section1" linear="yes"/>',
            1,
        )
        d1.files['Contents/content.hpf'] = hpf.encode('utf-8')
    return d1


def fill_case_cover_and_record_list(data, rows, meta, out):
    """표지(1쪽) + 조사기록목록(2쪽~)을 한 한글(.hwpx) 파일에 이어서 저장한다."""
    d1 = _build_case_cover_doc(data)
    d2 = _build_record_list_doc(rows, meta)
    merged = _merge_header_and_section(d1, d2)
    merged.save(out)
    return out


def fill_record_list_35(rows, meta, out):
    """기록목록(번호·기록명·작성일·쪽수)에 항목을 채워 저장한다."""
    d = Doc(os.path.join(TEMPLATES, 'record_list_35.hwpx'))
    tbls = list(re.finditer(r'<hp:tbl\b[^>]*rowCnt="(\d+)"[^>]*>(.*?)</hp:tbl>', d.x, re.S))
    if len(tbls) < 2:
        raise FillError('기록목록(4열) 양식에서 표를 찾지 못했습니다')
    # 첫 번째 표: 사건번호·담당자 머리 표
    hdr = tbls[0].group(0)
    case_no = (meta.get('caseNo') or '').strip()
    inv = (meta.get('investigator') or '').strip()
    if case_no:
        hdr = _set_tbl_cell(hdr, 2, 1, case_no)
    if inv:
        hdr = _set_tbl_cell(hdr, 2, 3, inv if inv.startswith('조사관') else '조사관 ' + inv)
    # 두 번째 표: 4열 목록 표 (번 호 | 기 록 명 | 작 성 일 | 쪽 수)
    m_list = tbls[1]
    trs = list(re.finditer(r'<hp:tr\b.*?</hp:tr>', m_list.group(2), re.S))
    header, data_rows = trs[0], trs[1:]
    proto = data_rows[-1].group(0)
    need = max(len(rows), len(data_rows))
    new_rows = []
    for r in range(need):
        tr = data_rows[r].group(0) if r < len(data_rows) else proto
        tr = re.sub(r'rowAddr="\d+"', f'rowAddr="{r + 1}"', tr)
        vals = rows[r] if r < len(rows) else ['', '', '', '']
        vals = (list(vals) + ['', '', '', ''])[:4]
        for col in range(4):
            tr = _set_tbl_cell(tr, r + 1, col, vals[col])
        tr = re.sub(r'<hp:linesegarray>.*?</hp:linesegarray>', '', tr, flags=re.S)
        new_rows.append(tr)
    inner = m_list.group(2)
    body = inner[:header.end()] + ''.join(new_rows) + inner[data_rows[-1].end():]
    head = d.x[m_list.start():m_list.start(2)]
    head = re.sub(r'rowCnt="\d+"', f'rowCnt="{need + 1}"', head)
    list_xml = head + body + '</hp:tbl>'
    # 뒤쪽 표부터 바꿔 앞쪽 인덱스가 밀리지 않게 한다
    d.x = d.x[:m_list.start()] + list_xml + d.x[m_list.end():]
    d.x = d.x[:tbls[0].start()] + hdr + d.x[tbls[0].end():]
    d.save(out)
    return out


def safe_name(s):
    """파일·폴더 이름에서 경로 이탈('..', 구분자)과 윈도우 금지 문자를 막는다."""
    cleaned = re.sub(r'[\\/:*?"<>|\r\n]', '_', str(s or ''))
    cleaned = re.sub(r'\.{2,}', '_', cleaned).strip(' .')
    if not cleaned or cleaned in ('.', '..') or re.fullmatch(r'_+', cleaned):
        return '문서'
    return cleaned[:80]
