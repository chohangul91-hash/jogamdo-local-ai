# 근거 규정 보관함: 규정·법령 파일을 조문 단위로 잘라 저장하고, 사건 내용과 관련된 조문을 골라 준다.
# 검색은 외부 모델 없이 글자 두 개 묶음(bigram) BM25 로 한다. 저장 위치: data/regs/
import json
import math
import os
import re
import unicodedata
import tempfile
import threading
import time
from collections import Counter
import agency

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(BASE, 'data', 'regs')
INDEX = os.path.join(DIR, 'index.json')
_LOCK = threading.Lock()
_CACHE = None  # (sig, arts, bm25) — 규정 파일이 바뀌지 않으면 디스크 재로드·bigram 재계산을 건너뛴다

ARTICLE = re.compile(r'^\s*(제\s*\d+\s*조(?:\s*의\s*\d+)?)\s*(?:\(([^)\n]{1,40})\))?(.*)$')


def _load(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return default


def _replace_retry(src, dst):
    # 윈도우 백신 등이 파일을 잠깐 잡고 있으면 짧게 기다렸다가 바꿔 넣는다.
    for attempt in range(5):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == 4:
                raise
            time.sleep(0.05 * (attempt + 1))


def _save(path, data):
    os.makedirs(DIR, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix='reg.tmp-', suffix='.tmp', dir=DIR)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        _replace_retry(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def _invalidate():
    global _CACHE
    _CACHE = None


def norm_no(no):
    s = re.sub(r'\s+', '', no)
    return re.sub(r'^(별[표지])제(\d+(?:의\d+)?)호?$', r'\1\2', s)


# 별표 머리: "[별표 1]", "■ 관련 법령 시행령 [별표 1] <개정 …>" (본문 속 "[별표 1]과 같다"는 제외)
APPENDIX = re.compile(r'^(?:[■□◆]\s*[^\[\]]{0,40}|[^\[\]]{0,30}(?:법|령|규칙|규정|지침)\s*)?\[\s*(별\s*표|별\s*지)\s*(\d+(?:\s*의\s*\d+)?)\s*\]\s*(?![과와에의를을은는로])(.*)$')
PIECE = 1800  # 조문 하나가 이보다 길면(큰 별표 표 등) 나누어 저장한다
_MD_SEP_ROW = re.compile(r'^\|(?:\s*:?-{2,}:?\s*\|)+\s*$')
# 이어지는 조각에 함께 실을 상위 항목 머리줄(1. 일반기준, 2. 개별기준, 가. ..., 제1호 등 60자 이내)
_SUB_HEAD = re.compile(r'^(?:\d{1,2}[.)]\s*|[가-하][.)]\s*|제\s*\d+\s*[항호목](?:\s*의\s*\d+)?(?:\s|$|\())')


def _is_md_table_row(ln):
    s = ln.strip()
    return s.startswith('|') and len(s.strip('|').split('|')) >= 2


def _is_sub_head(ln):
    s = ln.strip()
    return bool(s) and len(s) <= 60 and not s.startswith('|') and bool(_SUB_HEAD.match(s))


def _cont_header(a, section_ctx, table_hdr, next_ln):
    """긴 조문·별표가 다음 조각으로 넘어갈 때 직전 상위 항목과 마크다운 표 머리줄을 함께 붙인다."""
    if a['no'] == '부칙':
        return ''
    parts = [a['no'] + ' ' + a['title'][:60] + ' (이어서)']
    max_hdr = PIECE // 3  # 본문이 최소 2/3 이상 들어갈 여유를 남긴다
    if section_ctx and section_ctx != next_ln.strip() and section_ctx != a['title']:
        cand = '\n'.join(parts + [section_ctx])
        if len(cand) <= max_hdr:
            parts.append(section_ctx)
    if table_hdr and _is_md_table_row(next_ln) and not _MD_SEP_ROW.match(next_ln.strip()):
        cand = '\n'.join(parts + [table_hdr[0], table_hdr[1]])
        if len(cand) <= max_hdr:
            parts.extend(table_hdr)
    return '\n'.join(parts) + '\n'


def split_articles(text):
    """규정 본문을 조문 목록 [{no, title, text}] 으로. 부칙은 '부칙'으로 묶고, [별표 4의3] 같은 별표·별지는
    '별표4의3' 단위로 둔다. 조문 형식이 없는 문서(지침·매뉴얼 등)는 문단 묶음 단위로 나눈다."""
    arts, cur, in_appendix = [], None, False
    for raw in text.replace('\r', '').split('\n'):
        stripped = raw.strip()
        # 다열 마크다운 표 줄(| 칸 | 칸 | 및 구분선 | --- | --- |)은 조문·별표 경계가 섞여 있지 않으면
        # 표 구조를 그대로 살려 이어지는 조각에 표 머리줄을 주입할 수 있게 한다.
        if cur is not None and _is_md_table_row(stripped):
            raw_cells = [c.strip().strip('*#').strip() for c in stripped.strip('|').split('|')]
            has_boundary = False
            for c in raw_cells:
                if not c or re.fullmatch(r':?-{2,}:?', c):
                    continue
                if APPENDIX.match(c) or re.match(r'^부\s*칙', c):
                    has_boundary = True
                    break
                if not in_appendix and not cur['no'].startswith('별'):
                    m_art = ARTICLE.match(c)
                    if m_art and (m_art.group(2) or len(m_art.group(3).strip()) > 0):
                        has_boundary = True
                        break
            if not has_boundary:
                cur['text'] += '\n' + stripped
                continue
        # 표 칸은 한 줄씩 본다(kordoc 이 단일 칸 상자나 표 안에 조문 머리를 넣는 경우)
        cells = [c for c in raw.split('|')] if stripped.startswith('|') else [raw]
        for cell in cells:
            line = cell.strip().strip('*#').strip()
            if not line or re.fullmatch(r':?-{2,}:?', line):
                continue
            m = None if ARTICLE.match(line) else APPENDIX.match(line)
            if m:
                in_appendix = False
                kind = re.sub(r'\s', '', m.group(1))
                cur = {'no': kind + norm_no(m.group(2)), 'title': re.sub(r'<[^>]*>', '', m.group(3)).strip(), 'text': line}
                arts.append(cur)
                continue
            if re.match(r'^부\s*칙', line):
                in_appendix = True
                cur = {'no': '부칙', 'title': '', 'text': line}
                arts.append(cur)
                continue
            m = None if in_appendix or (cur and cur['no'].startswith('별')) else ARTICLE.match(line)
            if m and (m.group(2) or len(m.group(3).strip()) > 0):
                cur = {'no': norm_no(m.group(1)), 'title': (m.group(2) or '').strip(), 'text': line}
                arts.append(cur)
            elif cur is not None and not re.match(r'^제\s*\d+\s*(장|절|관)\b', line):
                if cur['no'].startswith('별') and not cur['title'] and len(cur['text']) == len(cur['text'].split('\n')[0]):
                    cur['title'] = line[:60]  # 별표 바로 다음 줄은 보통 별표 제목
                cur['text'] += '\n' + line
    if not [a for a in arts if a['no'] != '부칙']:
        arts = _paragraphs(text)
    out = []
    for a in arts:  # 긴 조문·별표는 같은 번호로 여러 조각(문맥 머리글 주입)
        raw_lines = a['text'].split('\n')
        buf = ''
        section_ctx = ''
        table_hdr = None
        n_lines = len(raw_lines)
        for idx, raw_ln in enumerate(raw_lines):
            nxt_ln = raw_lines[idx + 1] if idx + 1 < n_lines else ''
            is_tbl = _is_md_table_row(raw_ln)
            is_sep = bool(_MD_SEP_ROW.match(raw_ln.strip()))
            starts_new_table = is_tbl and not is_sep and bool(_MD_SEP_ROW.match(nxt_ln.strip()))
            is_new_sub = _is_sub_head(raw_ln)

            # 표가 끝나거나 새 표·새 상위 항목이 시작되면 직전 표 머리줄은 더 이상 이어 붙이지 않는다
            if not is_tbl or starts_new_table or is_new_sub:
                table_hdr = None
            prev_section = '' if is_new_sub else section_ctx

            # 표 머리줄과 바로 아래 구분선(| --- |)이 서로 다른 조각으로 갈라지지 않게 함께 길이를 잰다
            need_len = len(raw_ln) + (1 + len(nxt_ln) if starts_new_table else 0)
            sep_char = 1 if (buf and not buf.endswith('\n')) else 0
            if buf and len(buf) + sep_char + need_len > PIECE:
                out.append(dict(a, text=buf))
                buf = _cont_header(a, prev_section, table_hdr, raw_ln)

            sep_char = 1 if (buf and not buf.endswith('\n')) else 0
            if len(buf) + sep_char + len(raw_ln) > PIECE:
                cont_hdr = _cont_header(a, prev_section, table_hdr, raw_ln)
                wrap_w = max(200, PIECE - max(len(buf) + sep_char, len(cont_hdr)))
                for p_i, piece in enumerate(_wrap(raw_ln, width=wrap_w)):
                    if p_i > 0:
                        out.append(dict(a, text=buf))
                        buf = cont_hdr
                    buf += ('\n' if buf and not buf.endswith('\n') else '') + piece
            else:
                buf += ('\n' if buf and not buf.endswith('\n') else '') + raw_ln

            if is_new_sub:
                section_ctx = raw_ln.strip()
            elif starts_new_table:
                table_hdr = (raw_ln.strip(), nxt_ln.strip())
        if buf:
            out.append(dict(a, text=buf))
    return out


def _wrap(line, width=None):
    """PIECE 보다 긴 한 줄을 여러 줄로. 조각은 줄 단위로만 나누므로, 줄바꿈 없이 긴 글(문단 하나가 한 줄인 지침,
    줄바꿈이 빠진 채 추출된 조문)은 통째로 수천 자 조각이 되어 검색 예산을 혼자 다 쓴다. 이어지는 조각 머리글이
    붙어도 PIECE 를 넘지 않게 여유를 두고, 가능하면 빈칸에서 끊는다."""
    width = max(200, width or (PIECE - 100))
    while len(line) > width:
        cut = line.rfind(' ', width // 2, width)
        if cut <= 0:
            cut = width
        yield line[:cut]
        line = line[cut:].lstrip()
    if line:
        yield line


def _paragraphs(text):
    """조문 형식이 없는 문서: 빈 줄로 나뉜 문단을 약 1,200자씩 묶어 '부분1', '부분2' … 로"""
    out, buf = [], ''
    for para in re.split(r'\n\s*\n', text.replace('\r', '')):
        para = para.strip()
        if not para:
            continue
        if buf and len(buf) + len(para) > 1200:
            out.append(buf)
            buf = ''
        buf += ('\n' if buf else '') + para
    if buf:
        out.append(buf)
    return [{'no': '부분%d' % (i + 1), 'title': p.split('\n')[0].strip('*# ')[:40], 'text': p} for i, p in enumerate(out)]


def regs_list():
    return _load(INDEX, [])


def _reg_path(rid):
    # 등록 때 만드는 형식만 허용해 운영체제별 경로 구분자·드라이브 해석 차이로 우회하지 못하게 한다.
    if not isinstance(rid, str) or re.fullmatch(r'r[0-9]+', rid) is None:
        return None
    base = os.path.realpath(DIR)
    path = os.path.join(base, rid + '.json')
    try:
        # 링크의 실제 대상까지 비교해 접두사가 같은 다른 폴더나 다른 드라이브로 빠지지 못하게 한다.
        if os.path.normcase(os.path.commonpath((base, os.path.realpath(path)))) != os.path.normcase(base):
            return None
    except ValueError:
        return None
    return path


def add(name, date, filename, text):
    arts = split_articles(text)
    if not arts:
        raise ValueError('파일에서 글자를 찾지 못했습니다. 스캔한 그림 파일이면 글자가 있는 원문 파일로 넣어 주세요')
    with _LOCK:
        cur = regs_list()
        index = [r for r in cur if r['name'] != name]  # 같은 이름은 새 판으로 교체
        rid = 'r%d' % int(time.time() * 1000)
        while any(r['id'] == rid for r in index):  # 연달아 넣어도 겹치지 않게
            rid = 'r%d' % (int(rid[1:]) + 1)
        path = _reg_path(rid)
        if path is None:
            raise ValueError('규정 저장 경로가 규정 폴더 밖을 가리킵니다')
        _save(path, arts)
        for old in cur:
            if old['name'] == name:
                old_path = _reg_path(old['id'])
                if old_path is None:
                    continue
                try:
                    os.remove(old_path)
                except FileNotFoundError:
                    pass
        index.append({'id': rid, 'name': name, 'date': date, 'file': filename, 'count': len([a for a in arts if a['no'] != '부칙']),
                      'added': '{0.tm_year}. {0.tm_mon}. {0.tm_mday}.'.format(time.localtime())})  # 윈도우는 %-m 형식을 못 쓴다
        _save(INDEX, index)
        _invalidate()
        return index[-1]


def delete(rid):
    with _LOCK:
        path = _reg_path(rid)
        if path is None:
            return
        cur = regs_list()
        # 목록에 없는 ID 는 형식이 맞아도 건드리지 않아 기존 화면의 목록 갱신 흐름을 유지한다.
        if not any(r['id'] == rid for r in cur):
            return
        _save(INDEX, [r for r in cur if r['id'] != rid])
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
        _invalidate()


def _sig():
    try:
        st = os.stat(INDEX)
        idx_sig = (st.st_mtime_ns, st.st_size)
    except OSError:
        return None
    regs = regs_list()
    files = []
    for r in regs:
        p = _reg_path(r['id'])
        if p is None:
            continue
        try:
            fst = os.stat(p)
            files.append((r['id'], fst.st_mtime_ns, fst.st_size))
        except OSError:
            files.append((r['id'], 0, 0))
    return (idx_sig, tuple(files)), regs


def _cached_corpus():
    """[(규정 정보, 조문)] 전체와 BM25 용 bigram 인덱스(부칙 제외)를 캐시한다."""
    global _CACHE
    with _LOCK:
        info = _sig()
        if info is None:
            _CACHE = None
            return [], None
        sig, regs = info
        if _CACHE is not None and _CACHE[0] == sig:
            return _CACHE[1], _CACHE[2]
        out = []
        for r in regs:
            path = _reg_path(r['id'])
            if path is None:
                continue
            for a in _load(path, []):
                out.append((r, a))
        main_arts = [(r, a) for r, a in out if a['no'] != '부칙']
        if main_arts:
            docs = [Counter(_grams(a['title'] * 3 + a['text'])) for _, a in main_arts]
            lens = [sum(d.values()) or 1 for d in docs]
            avg = sum(lens) / len(docs)
            df = Counter(g for d in docs for g in d)
            # 검색어 bigram → [(조문 번호, 빈도)]. 긴 검색어에서 조문마다 검색어 낱말을 다 훑으면(조문 수 × 낱말 수)
            # 느려지므로, 낱말마다 그 낱말이 든 조문만 더한다. 더하는 순서가 같아 짧은 검색어의 점수는 예전 방식과 같다.
            post = {}
            for i, d in enumerate(docs):
                for g, n in d.items():
                    post.setdefault(g, []).append((i, n))
            # 조각 번호: 긴 조문·별표는 저장할 때 같은 번호로 여러 조각이 되는데 저장 파일에는 순번이 없다.
            # 이미 등록된 규정 파일을 다시 만들지 않으려고, 파일 안 순서대로 (규정, 조문 번호)마다 1부터 매긴다.
            parts, cnt = [], Counter()
            for r, a in main_arts:
                cnt[(r['id'], a['no'])] += 1
                parts.append(cnt[(r['id'], a['no'])])
            # 어간(조사 제거 어절) 역색인: 띄어쓰기·조사 변이 질의에서 bigram BM25 를 RRF 로 보조한다.
            s_docs = [Counter(_stems((' ' + a['title']) * 3 + ' ' + a['text'])) for _, a in main_arts]
            s_lens = [sum(d.values()) or 1 for d in s_docs]
            s_avg = sum(s_lens) / len(s_docs)
            s_df = Counter(t for d in s_docs for t in d)
            s_post = {}
            for i, d in enumerate(s_docs):
                for t, n in d.items():
                    s_post.setdefault(t, []).append((i, n))
            stem_idx = (s_lens, s_avg, s_df, s_post)
            bm25 = (main_arts, docs, lens, avg, df, post, parts, stem_idx)
        else:
            bm25 = None
        _CACHE = (sig, out, bm25)
        return out, bm25


def articles():
    """[(규정 정보, 조문)] 전체"""
    out, _ = _cached_corpus()
    return out


def _grams(s):
    s = re.sub(r'[^0-9A-Za-z가-힣]', '', s)
    return [s[i:i + 2] for i in range(len(s) - 1)]


# 외부 형태소 분석기 없이 어절 끝의 흔한 조사만 가볍게 뗀다(긴 조사부터 검사, 뗀 뒤 2글자 이상일 때만 채택).
_JOSA_RE = re.compile(r'(?:에서|에게|으로|부터|까지|이란|은|는|이|가|을|를|의|에|로|와|과|도|만|라|란)$')
_STEM_TOK_RE = re.compile(r'[0-9A-Za-z가-힣]{2,}')


def _stems(s):
    out = []
    for tok in _STEM_TOK_RE.findall(s):
        if '가' <= tok[-1] <= '힣':
            m = _JOSA_RE.search(tok)
            if m and m.start() >= 2:
                tok = tok[:m.start()]
        if len(tok) >= 2:
            out.append(tok)
    return out


def _org_strip_re():
    org = (agency.load().get('org_name') or '').strip()
    if org and org != '○○기관':
        return re.compile(re.escape(org) + r'|[「」『』]')
    return re.compile(r'[「」『』]')


def _short(name):
    # 맥에서 올린 파일 이름은 한글이 자모로 풀린(NFD) 채 규정 이름이 되기도 해서, 초안(NFC)과 같은 글자로 모아 비교한다
    return re.sub(r'\s+', '', _org_strip_re().sub('', unicodedata.normalize('NFC', name)))


def cited(text):
    """글에 인용된 (규정명 또는 None, 조문번호) 목록"""
    out = []
    for m in re.finditer(r'(?:「([^」]{2,40})」\s*)?(제\s*\d+\s*조(?:\s*의\s*\d+)?|\[?\s*별\s*[표지]\s*\d+(?:\s*의\s*\d+)?\]?)', text):
        out.append((m.group(1), norm_no(m.group(2).strip('[]')), m.group(0)))
    return out


def _match_reg(r, name):
    return name is None or _short(name) in _short(r['name']) or _short(r['name']) in _short(name)


# 자동 검색의 '명시 인용'은 규정 이름이 붙은 조문만 쓴다. 사건 자료에 정관·다른 규정이 들어 있으면 이름 없는
# "제7조" 가 수십 번 나오는데, 이를 등록된 모든 규정의 같은 번호 조문과 맞추면 관련 없는 조문이 글자 예산을
# 먼저 채워 BM25 결과가 밀려났다. (lookup·verify 는 사람이 직접 친 번호라 cited() 를 그대로 쓴다.)
_CITE = re.compile(r'(?:「([^」]{2,40})」\s*)?(제\s*\d+\s*조(?:\s*의\s*\d+)?|\[?\s*별\s*[표지]\s*(?:제\s*)?\d+(?:\s*의\s*\d+)?(?:\s*호)?\]?)')
# "같은 규정 제5조", "동법 제3조": 바로 앞에 이름으로 인용한 규정을 가리킨다.
_SAME_REG = re.compile(r'(?:같은|동)\s*(?:규정|법률|법|시행령|시행규칙|규칙|지침|정관)\s*$|동법\s*$')
# "「규정」 제23조 제1항 제3호, 제24조 및 제25조": 앞 조문과 이 조문 사이에 괄호 제목·항·호와 이음말만 있으면 같은 규정이다.
# 줄바꿈은 이음말로 치지 않는다(다음 줄의 "제N조"는 다른 자료일 수 있다).
_JOIN = re.compile(r'^(?:[ \t]*\([^()\n]{1,40}\))?(?:[ \t]*제[ \t]*\d+[ \t]*[항호목](?:[ \t]*의[ \t]*\d+)?)*(?:[ \t,·/~\-∼～]|및|와|과|또는|내지|부터|까지)*\Z')
_RANGE_GAP = re.compile(r'(?:[~∼～\-]|내지|부터)')
_PLAIN_ART_NO = re.compile(r'^제(\d+)조$')
# "「규정」 제5조 제1항에 따른 별표 9", "「규정」 제5조의 별표 2": 조문 직후 수식어 연결구를 거쳐 이어지는 별표·별지도 같은 규정으로 귀속한다.
_ANNEX_JOIN = re.compile(r'^(?:[ \t]*\([^()\n]{1,40}\))?(?:[ \t]*제[ \t]*\d+[ \t]*[항호목](?:[ \t]*의[ \t]*\d+)?)*(?:[ \t,·/~\-∼～]|및|와|과|또는|내지|부터|까지|의|에[ \t]*따른|에[ \t]*따라|에[ \t]*의한|에[ \t]*의하여|에서[ \t]*정한|에서[ \t]*규정한|관련|에[ \t]*관한|상|의[ \t]*규정에[ \t]*따른)*\Z')
# 규정명·낫표 뒤에 붙는 조사·관형절("「규정」상", "「규정」에 규정된", "복무규정의")을 벗겨 규정 귀속을 유지한다.
_LAW_MOD_TAIL = re.compile(r'(」|시행규칙|시행령|규정|회칙|정관|법률|법|규칙|지침|기준|세칙|요강|강령|조례|훈령|예규|내규|규약)(?:\s*(?:에\s*(?:규정된|따른|따라|의한|의하여|정한|관한)|에서\s*(?:정한|규정한)|상|의|중|내의?))+\s*$')
# 이름은 적혀 있지만 등록 규정과 맞지 않는 인용("가상협회 회칙 제1조" 등)인지 알아보는 꼬리말. 이런 인용 뒤의
# "같은 규정"은 그 미등록 규정을 가리키므로 앞서 맞춘 규정으로 이어 주면 안 된다.
_REG_WORD = re.compile(r'(?:규정|회칙|정관|법률|법|시행령|시행규칙|규칙|지침|기준|세칙|요강|강령)\s*$')
_NAME_TAIL_MIN = 4  # "규정"·"정관"처럼 짧은 꼬리는 어느 규정에나 붙으니 4자 이상일 때만 이름으로 본다


def _name_tails(name):
    """등록 이름의 뒤쪽 낱말 묶음들(긴 것부터). '○○기관 징계위원회 규정' → 그 전체, '징계위원회 규정'.
    낱말 단위로만 자르는 까닭: 글자 단위로 자르면 '윤리위원회 규정'이 '…위원회 규정'과 맞아 버린다."""
    words = _org_strip_re().sub(' ', name).split()
    out = []
    for j in range(len(words)):
        if len(''.join(words[j:])) >= _NAME_TAIL_MIN:
            out.append(words[j:])
    return out


def _tail_patterns(regs):
    """규정마다 [(규정, 겹친 길이, 정규식, 띄어쓰기 뺀 이름 묶음)]. 인용마다 다시 만들지 않게 검색 한 번에 한 번만 만든다."""
    out = []
    for r in regs:
        for ws in _name_tails(r['name']):
            pat = re.compile(r'(?:^|[^0-9A-Za-z가-힣])' + r'\s*'.join(re.escape(w) for w in ws) + r'\Z')
            out.append((r, len(''.join(ws)), pat, ''.join(ws)))
    return out


def _regs_by_tail(before, pats):
    """조문 번호 바로 앞 글이 등록 규정 이름(또는 뒤쪽 낱말 묶음)으로 끝나면 그 규정들. 가장 길게 겹친 것만.
    이름 앞이 글자로 이어지면('징계조사규정') 다른 규정이므로 맞추지 않는다."""
    before = re.sub(r'[\s「」『』"\'“”‘’]+$', '', before)
    flat = re.sub(r'\s+', '', before)
    best, hit, done = 0, [], set()
    for r, n, pat, joined in pats:
        # 띄어쓰기를 뺀 끝부분부터 안 맞으면 정규식을 돌리지 않는다(이름 없는 "제N조"가 수천 번 나와도 빠르게)
        if r['id'] in done or not flat.endswith(joined) or not pat.search(before):
            continue
        done.add(r['id'])  # 긴 묶음부터 보므로 처음 맞은 것이 그 규정의 가장 긴 겹침
        if n > best:
            best, hit = n, [r]
        elif n == best:
            hit.append(r)
    return hit


def named_cites(text, regs):
    """자동 검색용: 규정 이름이 붙은 인용만 [(규정 목록, 조문번호)]. 이름 없는 "제N조"는 버린다."""
    return [(hit, no) for _, hit, no in _resolve_cites(text, regs) if hit]


def _resolve_cites(text, regs):
    """글 속 인용마다 (원문 조각, 가리키는 등록 규정 목록(없으면 빈 목록), 조문번호)"""
    prev_regs, prev_end, prev_no, last_named = [], -1, '', []
    pats, memo = _tail_patterns(regs), {}
    for m in _CITE.finditer(text):
        no = norm_no(m.group(2).strip('[]'))
        before = text[max(0, m.start() - 60):m.start()]  # 앞 60자 중 같은 줄만(처음부터 줄바꿈을 찾으면 긴 글에서 느리다)
        before = re.sub(r'(?:\s*\([^()]*\))+\s*$', '', before[before.rfind('\n') + 1:])  # 「규정」 (2026-01-01 시행) 제24조
        before_clean = _LAW_MOD_TAIL.sub(r'\1', before)
        bracket = m.group(1) or (re.search(r'「([^」]{2,40})」\s*$', before_clean) or [None, None])[1]
        gap = text[prev_end:m.start()] if prev_end >= 0 else ''
        if bracket:  # 「규정명」 제N조: 괄호 안 이름으로 찾는다(등록 안 된 규정이면 빈 목록 → 쓰지 않음)
            hit = [r for r in regs if _match_reg(r, bracket)] if len(_short(bracket)) >= _NAME_TAIL_MIN else []
        elif _SAME_REG.search(before_clean):
            hit = last_named
        else:
            if before_clean not in memo:
                memo[before_clean] = _regs_by_tail(before_clean, pats)
            hit = memo[before_clean]
            if not hit and prev_regs and (_JOIN.match(gap) or (no.startswith('별') and '\n' not in gap and _ANNEX_JOIN.match(gap))):
                hit = prev_regs
        # 범위 인용("제1조~제4조", "제1조부터 제4조까지", "제1조 내지 제4조")의 중간 조문을 같은 규정으로 전개한다.
        if hit and prev_regs and {r['id'] for r in hit} == {r['id'] for r in prev_regs} and '\n' not in gap and _JOIN.match(gap) and _RANGE_GAP.search(gap):
            m1, m2 = _PLAIN_ART_NO.match(prev_no), _PLAIN_ART_NO.match(no)
            if m1 and m2:
                a1, a2 = int(m1.group(1)), int(m2.group(1))
                if 1 < a2 - a1 <= 30:
                    for k in range(a1 + 1, a2):
                        kno = f'제{k}조'
                        yield kno, hit, kno
        yield m.group(0).strip(), hit, no
        if hit:
            last_named = hit
        elif bracket or _REG_WORD.search(before_clean):
            last_named = []  # 이름을 적었는데 등록 규정이 아니면 '직전 규정'을 비운다(다음 "같은 규정"이 엉뚱하게 이어지지 않게)
        prev_regs, prev_end, prev_no = hit, m.end(), no


# 긴 검색어 처리. 화면은 사건 자료 전체(수만~수십만 자)를 검색어로 넘기는데, 예전에는 앞 6,000자만 써서
# 앞에 붙은 정관 같은 자료만 검색되고 뒤쪽의 신고 내용·진술은 빠졌다.
# 두 방법을 가상사건 + 가상규정 + 시험용 가상 정관으로 견주어 보고(samples/harness/regs_test.py) 첫째를 골랐다.
#   ① 글 전체에서 bigram 을 세어, 규정 쪽에서 드물고(idf) 글에 자주 나오는(1+log 빈도) 낱말을 골라 쓴다.
#   ② 앞·가운데·끝에서 고르게 6,000자를 뽑는다.
# ②는 뽑은 칸 사이에 끼인 자료(예: 정관 사이에 낀 피신고인 진술)를 통째로 놓쳐 관련 조문이 빠지는 경우가 있었고,
# ①은 자료 어디에 있든 사건에 특징적인 낱말을 살려 관련 조문이 더 많이 올라왔다. 속도는 둘 다 20만 자에 0.1초 안팎.
# 또 ①에서는 낱말 무게를 예전처럼 min(빈도, 3) 으로 두면 첨부 정관처럼 분량이 큰 자료의 흔한 낱말이 모두 3 을
# 받아 점수를 휩쓸었다. 그래서 긴 글에서는 고를 때 쓴 점수((1+log 빈도)×idf)를 그대로 무게로 쓴다.
QUERY_FULL = 6000  # 이 길이까지는 예전과 똑같이 글 전체의 bigram 을 min(빈도, 3) 무게로 쓴다
QUERY_TERMS = 800  # 더 길면 이 사건에 특징적인 bigram 을 이만큼만 고른다(많을수록 흔한 낱말이 섞이고 느려진다)


def _idf(N, n):
    return math.log(1 + (N - n + 0.5) / (n + 0.5))


def _query_weights(query, N, df):
    """{bigram: 무게}. 짧은 글은 예전 방식, 긴 글은 특징 낱말만 골라 (1+log 빈도)×idf 무게."""
    if len(query) <= QUERY_FULL:
        return {g: min(n, 3) for g, n in Counter(_grams(query)).items()}
    q = Counter(g for g in _grams(query) if g in df)
    w = {g: (1 + math.log(n)) * _idf(N, df[g]) for g, n in q.items()}
    return dict(sorted(w.items(), key=lambda gw: -gw[1])[:QUERY_TERMS])


# 비슷한 말 넓히기. bigram 검색은 글자가 겹쳐야 찾으므로 사건 글의 '욕설'과 규정 원문의 '언어폭력'을 잇지 못한다.
# 그래서 사건 글에 흔히 나오는 말이 있으면 규정 원문의 비위 유형 이름을 검색어에 더한다. 원문 이름은 일반적인
# 조사·감사 및 징계 기준 표에 자주 쓰이는 용어를 따랐다. 일부러 작고 고정된 표로 둔다: 넓게 잡을수록
# 엉뚱한 조문을 끌어오고, 조사관이 결과를 예측하기 어려워진다.
# 찾는 말은 정규식이고 띄어쓰기를 그대로 둔 검색어에서 찾는다(띄어쓰기를 빼면 '그때 리그'가 '때리'가 된다).
# 흔한 낱말 속에 든 경우도 막는다: '목욕을'의 '욕을', '~에 비하여'의 '비하', '유용한'(쓸모 있는), '감사행위'의
# '사행', '매표소'의 '매표', '최고 성적'의 '고성' 같은 것은 찾지 않는다.
SYNONYMS = [
    (r'(?<!목)욕(?:설|을|했|하)|쌍욕|폭언|모욕|막말|고성(?:을|으로|이)|소리쳤|소리를?\s*지르|소리\s*질|인격\s*모독',
     ('언어폭력',)),
    (r'때림|때렸|때리|구타|폭행|체벌|손찌검|뺨을|발로\s*차|얼차려|얻어\s*맞|두들겨', ('폭력', '폭행', '신체폭력')),  # 법 본문은 '폭행'도 쓴다
    (r'추행|신체\s*접촉|불법\s*촬영|몰래\s*카메라|몰카|강간', ('성폭력', '성추행')),
    (r'성희롱|성적인?\s*발언|음담\s*패설', ('성희롱',)),
    (r'따돌림|왕따|괴롭혔|괴롭히|갑질', ('괴롭힘', '집단따돌림')),
    (r'학대', ('아동학대',)),
    (r'차별|강요|사생활\s*침해|훈련(?:에서)?\s*배제', ('인권침해',)),
    (r'승부\s*조작|경기\s*조작|편파|오심|판정\s*시비|불공정\s*판정', ('승부조작', '편파판정')),
    (r'횡령|착복|(?:공금|회비|예산)을?\s*유용|유용했|빼돌|공금|배임|회계\s*부정|장부\s*조작', ('횡령', '배임', '회계부정')),
    (r'뇌물|금품|촌지|접대|청탁|상납', ('뇌물수수',)),
    (r'부정\s*선거|선거\s*부정', ('선거', '부정행위')),
    (r'직권\s*남용|권한\s*남용|직무\s*유기|직무\s*태만|방관|묵인', ('권한남용', '직무태만')),
    (r'입시\s*비리|부정\s*입학|입시\s*부정', ('입시비리',)),
    (r'불법\s*도박|도박|토토|베팅|사행성|사행\s*산업', ('불법사행산업',)),
]
_SYN = [(re.compile(pat), terms) for pat, terms in SYNONYMS]
# 더한 말의 무게: 원래 검색어에서 한 번 나온 낱말보다 낮게 둬 원래 검색어가 우선하게 한다.
EXPAND_W = 0.7


def _expand(query, weights, N, df):
    """weights 에 비슷한 말(규정 원문 용어)의 bigram 을 낮은 무게로 더한다. 이미 있는 bigram 은 그대로 둔다."""
    long_q = len(query) > QUERY_FULL
    add = {}
    for pat, terms in _SYN:
        if not pat.search(query):
            continue
        for term in terms:
            for g in _grams(term):
                if g in weights or g not in df:
                    continue
                # 짧은 글은 한 번 나온 낱말 무게(1), 긴 글은 (1+log 1)×idf = idf 를 기준으로 EXPAND_W 배
                add[g] = max(add.get(g, 0.0), EXPAND_W * (_idf(N, df[g]) if long_q else 1.0))
    weights.update(add)
    return weights


# 어간 BM25 + Reciprocal Rank Fusion(1 / (RRF_K + rank)):
# 기존 2-gram BM25 점수를 주축으로 유지하되, 조사·띄어쓰기 변이 질의에서 어간 상위 조문에 보조 가산점을 준다.
# 어절 단위 어간은 글자 2-gram 보다 고유 개수가 훨씬 적으므로 긴 검색어(정관 등 대용량 첨부 포함)에서는
# 상위 특징 어간만 추리고 RRF 가중치도 보수적으로 낮춰 첨부 문서의 흔한 어간이 본래 점수를 덮지 않게 한다.
RRF_K = 60
RRF_WEIGHT = 0.20
RRF_WEIGHT_LONG = 0.06
STEM_QUERY_TERMS = 120


def _stem_query_weights(query, N, df):
    if len(query) <= QUERY_FULL:
        return {t: min(n, 3) for t, n in Counter(_stems(query)).items() if t in df}
    q = Counter(t for t in _stems(query) if t in df)
    w = {t: (1 + math.log(n)) * _idf(N, df[t]) for t, n in q.items()}
    return dict(sorted(w.items(), key=lambda tw: -tw[1])[:STEM_QUERY_TERMS])


def _expand_stems(query, weights, N, df):
    if EXPAND_W <= 0:
        return weights
    long_q = len(query) > QUERY_FULL
    add = {}
    for pat, terms in _SYN:
        if not pat.search(query):
            continue
        for term in terms:
            for t in _stems(term):
                if t in weights or t not in df:
                    continue
                add[t] = max(add.get(t, 0.0), EXPAND_W * (_idf(N, df[t]) if long_q else 1.0))
    weights.update(add)
    return weights


# 조각을 자를 때 붙이는 표시와 최소 길이. 화면(web/index.html 의 REG_CUT_MARK·REG_MIN_CUT)과 같은 문구·숫자로 둔다.
# 너무 짧게 남기면 조문 머리만 남아 쓸모가 없으니, 남은 자리가 이보다 작으면 자르지 않고 건너뛴다.
REG_MIN_CUT = 300
REG_CUT_MARK = '\n…(글자 수 한도로 뒷부분을 줄임. 전체는 규정 보관함에서 확인)'


def _cut_front(text, room):
    """앞에서부터 room 자(표시 포함) 안으로 남긴다. 화면 mergeRegs 의 cutFront 와 같은 규칙."""
    keep = text[:room - len(REG_CUT_MARK)]
    nl = keep.rfind('\n')  # 줄 가운데서 끊지 않게, 너무 많이 버리지 않는 선에서 줄 끝에 맞춘다
    return (keep[:nl] if nl >= len(keep) / 2 else keep) + REG_CUT_MARK


def search(query, k=6, budget=5000):
    """관련 조문 선택: ① 규정 이름을 붙여 인용한 조문 ② bigram BM25 + 어간 BM25 RRF 상위. 글자 수 예산 안에서.
    응답 항목: regId, reg, date, no, title, text 에 더해 part(같은 조문 안 조각 순번, 1부터),
    잘라 넣은 조각에는 cut: True."""
    _, bm25 = _cached_corpus()
    if not bm25:
        return []
    arts, docs, lens, avg, df, post, parts = bm25[:7]
    stem_idx = bm25[7] if len(bm25) > 7 else None
    picked, seen, used = [], set(), 0

    def take(i):
        nonlocal used
        r, a = arts[i]
        text = a['text']
        # 중복은 규정·조문 번호·본문 전체가 같을 때만. 긴 별표의 조각은 같은 번호·같은 머리글('… (이어서)')로
        # 시작하므로 앞부분만 보면 같은 별표의 다른 조각이 화면에 가기 전에 빠진다.
        key = (r['id'], a['no'], text)
        if key in seen:
            return False
        room = budget - used
        cut = False
        if len(text) > room:
            # 예산은 어떤 경우에도 넘지 않는다. 아직 하나도 못 넣었으면(첫 조각) 앞부분만 남기고 줄였다고 적고,
            # 그 밖에 넘는 조각은 예전처럼 건너뛴다. 조문 분리에서 긴 한 줄이 통째로 한 조각으로 남는 경우가 있다.
            if picked or room < REG_MIN_CUT:
                return False
            text, cut = _cut_front(text, room), True
        seen.add(key)
        item = {'regId': r['id'], 'reg': r['name'], 'date': r['date'], 'no': a['no'], 'title': a['title'], 'text': text,
                'part': parts[i]}
        if cut:
            item['cut'] = True
        picked.append(item)
        used += len(text)
        return True

    regs = list({r['id']: r for r, _ in arts}.values())
    by_no = {}  # 조문번호 → [조문 위치]. 인용마다 전체 조문을 훑지 않게
    for i, (r, a) in enumerate(arts):
        by_no.setdefault(a['no'], []).append(i)
    n_cited = 0
    for hit, no in named_cites(query, regs):
        ids = {r['id'] for r in hit}
        for i in by_no.get(no, ()):
            if arts[i][0]['id'] in ids and take(i):
                n_cited += 1
    N = len(docs)
    scores = [0.0] * N
    for g, w in _expand(query, _query_weights(query, N, df), N, df).items():
        if g not in post:
            continue
        idf = _idf(N, df[g])
        for i, n in post[g]:
            scores[i] += idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * lens[i] / avg)) * w
    # 어간 BM25 상위 조문에 RRF(1 / (60 + rank)) 기반 보조 가산점을 부여해 조사·띄어쓰기 변이 검색력을 높인다
    if stem_idx:
        s_lens, s_avg, s_df, s_post = stem_idx
        s_scores = [0.0] * N
        for t, w in _expand_stems(query, _stem_query_weights(query, N, s_df), N, s_df).items():
            if t not in s_post:
                continue
            idf = _idf(N, s_df[t])
            for i, n in s_post[t]:
                s_scores[i] += idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * s_lens[i] / s_avg)) * w
        stem_ranked = sorted(((s, i) for i, s in enumerate(s_scores) if s > 0), reverse=True)
        if stem_ranked:
            top_gram = max(scores) if scores else 0.0
            rrf_w = RRF_WEIGHT_LONG if len(query) > QUERY_FULL else RRF_WEIGHT
            scale = (top_gram if top_gram > 0 else 1.0) * (RRF_K + 1) * rrf_w
            limit_rrf = min(len(stem_ranked), max(k * 6, 30))
            for rank, (_, i) in enumerate(stem_ranked[:limit_rrf], 1):
                scores[i] += scale * (1.0 / (RRF_K + rank))
    # 사건 자료에 이미 통째로 들어 있는 조문(첨부한 정관 등)은 BM25 에서 건너뛴다. 검색어 글자와 거의 같아 점수가
    # 가장 높게 나오지만, 자료는 이미 모델에게 함께 가므로 다시 붙이면 예산만 쓰고 정작 관련 규정이 밀려난다.
    # (이름을 붙여 인용한 조문은 규정명·시행일을 밝혀 주려고 위에서 그대로 붙인다.)
    qc = _compact(query) if len(query) > 200 else ''
    cap = k + n_cited
    tried = 0  # 건너뛴 조문은 세지 않고, 예산에 걸려 못 넣은 조문까지 k*2 개만 살핀다(예전과 같은 범위)
    for s, i in sorted(((s, i) for i, s in enumerate(scores)), reverse=True):
        if len(picked) >= cap or s <= 0 or tried >= k * 2:
            break
        if qc and _in_query(arts[i][1], qc):
            continue
        tried += 1
        take(i)
    return picked


def _compact(s):
    return re.sub(r'[^0-9A-Za-z가-힣]', '', s)


def _in_query(a, qc):
    """조문 전문(글자·숫자만)이 검색어 안에 그대로 있으면 True. 40자가 안 되는 짧은 조문은 판단하지 않는다.
    앞부분만 보면 개정 전후처럼 앞은 같고 뒤가 다른 조문까지 빠지므로 전문을 본다. 앞 100자를 먼저 대 보는 것은
    대부분의 조문을 빨리 걸러 내려는 것이다. 긴 조문을 나눈 '(이어서)' 조각은 머리 줄을 저장할 때 붙인 것이라 빼고 본다."""
    text = a['text']
    first, _, rest = text.partition('\n')
    if first.endswith('(이어서)'):
        text = rest
    body = _compact(text)
    return len(body) >= 40 and body[:100] in qc and body in qc


def lookup(query, limit=20):
    """규정 창의 조문 찾기: '제14조', '조사규정 제14조', 또는 낱말"""
    query = query.strip()
    out = []
    c = cited(query)
    name = re.sub(r'제\s*\d+\s*조(?:\s*의\s*\d+)?|\[?\s*별\s*[표지]\s*\d+(?:\s*의\s*\d+)?\]?', '', query).strip() or None
    for r, a in articles():
        if c:
            if any(a['no'] == no and _match_reg(r, n or name) for n, no, _ in c):
                out.append({'reg': r['name'], 'date': r['date'], 'no': a['no'], 'title': a['title'], 'text': a['text']})
        elif query and (query in a['text'] or query in a['title']):
            out.append({'reg': r['name'], 'date': r['date'], 'no': a['no'], 'title': a['title'], 'text': a['text']})
        if len(out) >= limit:
            break
    return out


_DEAD = re.compile(r'^\s*(?:[\[(（<〈]\s*)?삭제\s*(?:[\])）>〉]|[<(〈\[]|\d|\.|$)')
_HEAD_NO = re.compile(r'^\s*제\s*\d+\s*조(?:\s*의\s*\d+)?')


def _dead(a):
    """'제2조 삭제 <2025. 1. 1.>', '제3조(삭제) …', '제5조 [삭제 2024. 3. 1.]'처럼 번호만 남은 조문"""
    return a['title'].strip() == '삭제' or bool(_DEAD.match(_HEAD_NO.sub('', a['text'].split('\n')[0])))


def verify(text):
    """인용된 조문이 등록 규정에 있는지: [{raw, no, found, why?, articles?}] (규정이 하나도 없으면 빈 목록)
    found: True 있음(articles 에 본문) / False 그 규정에 없거나 삭제된 조문 / None 판단하지 않음.
    규정 이름이 없거나 등록되지 않은 규정이면 None 이다. "형법 제30조"를 등록 규정의 제30조로 확인해 주면 없는 근거가 통과한다."""
    arts = articles()
    if not arts:
        return []
    text = unicodedata.normalize('NFC', text)
    regs = list({r['id']: r for r, _ in arts}.values())
    out = []
    for raw, hit, no in _resolve_cites(text, regs):
        c = {'raw': raw, 'no': no, 'found': None}
        if hit:
            ids = {r['id'] for r in hit}
            c['regs'] = [r['name'] for r in hit]
            if len(hit) == 1:
                c['reg'] = hit[0]['name']
            same = [(r, a) for r, a in arts if r['id'] in ids and a['no'] == no]
            live = [(r, a) for r, a in same if not _dead(a)]
            c['found'] = bool(live)
            if live:
                c['articles'] = [{'reg': r['name'], 'text': a['text']} for r, a in live]
            else:
                c['why'] = '삭제된 조문' if same else ('등록 규정에 없는 별표' if no.startswith('별') else '등록 규정에 없는 조문')
        out.append(c)
    return out
