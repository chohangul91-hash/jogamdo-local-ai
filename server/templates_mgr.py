# 내 기관 양식함(Custom HWPX Templates):
# 사용자가 기관의 빈 HWPX 양식을 1회 등록하면, 내부 표 셀·문단 구조를 추출하고
# 로컬 AI(Ollama) + 규칙 보조로 입력 위치(사건번호·사건명·작성일·본문·목차)를 1회 자동 인식해
# data/custom_templates/<kind>.hwpx + <kind>.map.json 으로 영구 저장한다.
# 이후 내보내기 시 원본 서식(로고·결재란·테두리·글꼴)을 100% 유지한 채 결정론적으로 채워 출력한다.
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.request

import hwpx

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CUSTOM_DIR = os.path.join(BASE, 'data', 'custom_templates')

KINDS = [
    ('qa_reporter', '신고인 문답조서'),
    ('qa_respondent', '피신고인 문답조서'),
    ('qa_written', '서면 문답조서'),
    ('report', '조사결과보고서'),
    ('precheck', '사전조사 보고서'),
    ('reason', '결정 이유서'),
]
KIND_LABELS = dict(KINDS)

QA_KINDS = {'qa_reporter', 'qa_respondent', 'qa_written'}

META_LABEL_PATTERNS = {
    'caseNo': re.compile(r'사건\s*번호|접수\s*번호|감사\s*번호|관리\s*번호'),
    'caseName': re.compile(r'사건\s*명|건\s*명|제\s*목|안건\s*명'),
    'date': re.compile(r'작성\s*일|조사\s*일시|일\s*시|(?<!생)년\s*월\s*일|작성\s*일자'),
    'person': re.compile(r'신고인|피신고인|진술인|진술자|대상자|피조사자|성\s*명'),
    'investigator': re.compile(r'조사관|담당자|작성자|감사관|조사자'),
}

BODY_ANCHOR_PATTERNS = re.compile(
    r'조사\s*내용|문답\s*내용|진술\s*내용|조사\s*결과|사건\s*개요|결정\s*이유|판단|검토\s*내용|본\s*문|처분\s*사유|조치\s*의견'
)
OUTLINE_RE = re.compile(r'^(?:[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\.|[1-9]\.|[가-하]\.|□|\[\s*[ⅠⅡⅢⅣⅤ1-9]\s*\])\s*\S+')
EMPTY_QA_RE = re.compile(r'^(?:문|답|질문|답변)\s*[:.\-]?\s*$')
FOOTER_CUTOFF_RE = re.compile(r'조사\s*과정\s*확인서|위의\s*조서를\s*진술자에게|열람하게\s*하였던\s*바|확인서\s*$')
FORM_HEADER_RE = re.compile(r'^■.*\[별지|별지\s*제\d+호\s*서식')


def _ensure_dir():
    os.makedirs(CUSTOM_DIR, exist_ok=True)


def _hwpx_path(kind):
    return os.path.join(CUSTOM_DIR, f'{kind}.hwpx')


def _map_path(kind):
    return os.path.join(CUSTOM_DIR, f'{kind}.map.json')


def has_custom(kind):
    return kind in KIND_LABELS and os.path.isfile(_hwpx_path(kind)) and os.path.isfile(_map_path(kind))


def get_map(kind):
    if not has_custom(kind):
        return None
    try:
        with open(_map_path(kind), 'r', encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def list_templates():
    """6종 핵심 서식의 등록 상태와 요약 정보를 반환한다."""
    out = []
    for kind, label in KINDS:
        m = get_map(kind)
        if m:
            out.append({
                'kind': kind,
                'label': label,
                'custom': True,
                'filename': m.get('filename', f'{kind}.hwpx'),
                'updated_at': m.get('updated_at', ''),
                'mode': m.get('mode', 'rule'),
                'meta_cells': m.get('meta_cells', []),
                'body_insert_after_para': m.get('body_insert_after_para', -1),
                'body_anchor_text': m.get('body_anchor_text', ''),
                'outline': m.get('outline', []),
                'prompt_hint': m.get('prompt_hint', ''),
                'paragraphs': m.get('paragraphs', []),
            })
        else:
            out.append({
                'kind': kind,
                'label': label,
                'custom': False,
                'filename': '',
                'updated_at': '',
                'outline': [],
                'prompt_hint': '',
            })
    return out


def config_summary():
    """/api/config 에 실어 프론트 프롬프트 힌트로 쓸 경량 요약 맵을 반환한다."""
    res = {}
    for kind, _ in KINDS:
        m = get_map(kind)
        if m:
            res[kind] = {
                'filename': m.get('filename', ''),
                'outline': m.get('outline', []),
                'prompt_hint': m.get('prompt_hint', ''),
            }
    return res


def delete_template(kind):
    if kind not in KIND_LABELS:
        raise ValueError(f'알 수 없는 서식 종류: {kind}')
    for p in (_hwpx_path(kind), _map_path(kind)):
        if os.path.isfile(p):
            os.remove(p)
    return list_templates()


def _strip_tags(xml_str):
    texts = re.findall(r'<hp:t(?:\s[^>]*)?>(.*?)</hp:t>', xml_str, re.S)
    raw = ' '.join(re.sub(r'<[^>]+>', ' ', t) for t in texts)
    raw = raw.replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&').replace('&quot;', '"')
    return re.sub(r'\s+', ' ', raw).strip()


def _extract_tables(xml_str):
    """section0.xml 에서 최상위 표(<hp:tbl>)와 각 셀의 (row, col, text)를 추출한다."""
    tables = []
    pos = 0
    for tm in re.finditer(r'<hp:tbl\b[^>]*>', xml_str):
        if tm.start() < pos:
            continue
        depth = 0
        end = tm.start()
        for tag in re.finditer(r'<hp:tbl\b|</hp:tbl>', xml_str[tm.start():]):
            depth += 1 if tag.group(0).startswith('<hp:tbl') else -1
            if depth == 0:
                end = tm.start() + tag.end()
                break
        if end <= tm.start():
            continue
        pos = end
        tbl_xml = xml_str[tm.start():end]
        cells = []
        for cm in re.finditer(r'<hp:tc\b[^>]*>.*?</hp:tc>', tbl_xml, re.S):
            tc = cm.group(0)
            addr = re.search(r'<hp:cellAddr\b[^>]*colAddr="(\d+)"[^>]*rowAddr="(\d+)"', tc)
            if not addr:
                addr = re.search(r'<hp:cellAddr\b[^>]*rowAddr="(\d+)"[^>]*colAddr="(\d+)"', tc)
                if addr:
                    r_idx, c_idx = int(addr.group(1)), int(addr.group(2))
                else:
                    continue
            else:
                c_idx, r_idx = int(addr.group(1)), int(addr.group(2))
            cells.append({'row': r_idx, 'col': c_idx, 'text': _strip_tags(tc)})
        tables.append({'index': len(tables), 'start': tm.start(), 'end': end, 'cells': cells})
    return tables


def inspect_hwpx(path):
    """HWPX 파일에서 문단 목록과 표 셀 격자를 추출한다."""
    try:
        d = hwpx.Doc(path)
    except hwpx.FillError as e:
        raise ValueError(f'유효한 HWPX 파일이 아닙니다: {e}')
    except Exception as e:
        raise ValueError(f'유효한 HWPX 파일이 아닙니다: {e}')
    tables = _extract_tables(d.x)
    paras = []
    for idx, (s, e, text, ppr, cpr, pb) in enumerate(d.paras()):
        clean_t = text.replace(hwpx.TAB, ' ').strip()
        in_tbl = any(t['start'] <= s < t['end'] for t in tables)
        paras.append({'index': idx, 'text': clean_t, 'in_table': in_tbl})
    return {'paras': paras, 'tables': tables}


# 값 칸의 자리표시 글자(○○○, 0000, 20  .  .  ., 년 월 일 등): 비어 있는 것과 같게 보고 채워도 되는 칸으로 친다
_PLACEHOLDER_RE = re.compile(r'^(?:20)?[\s○◯●□_.\-/:~()·×xX0년월일시분]*$')


def _is_label_text(text):
    """셀 글자가 알려진 항목 이름(사건번호·성명 등)인가. 자리표시 글자는 이름으로 보지 않는다"""
    if not text or len(text) > 20 or _PLACEHOLDER_RE.match(text):
        return False
    return any(pat.search(text) for pat in META_LABEL_PATTERNS.values())


def validate_package(path):
    """등록 전 검사: zip 인지, 해제 크기 상한, 모든 XML 이 파싱되는지, 본문 문단이 1개 이상인지.
    통과하면 문단 수를 돌려주고, 아니면 한국어 ValueError. 파일은 바꾸지 않는다."""
    try:
        infos, files = hwpx.open_package(path)
        hwpx.check_xml_parts(files)
    except hwpx.FillError as e:
        raise ValueError(f'양식을 등록할 수 없습니다: {e}')
    if 'Contents/section0.xml' not in files:
        raise ValueError('양식을 등록할 수 없습니다: HWPX 안에 본문(Contents/section0.xml)이 없습니다.')
    try:
        d = hwpx.Doc(path)
        n = len(d.paras())
    except hwpx.FillError as e:
        raise ValueError(f'양식을 등록할 수 없습니다: {e}')
    if n < 1:
        raise ValueError('양식을 등록할 수 없습니다: 본문에 문단이 하나도 없는 빈 양식입니다. 한글에서 내용을 확인해 다시 저장해 주세요.')
    return n


def _heuristic_map(kind, info):
    """규칙 기반 기본 매핑(AI 미응답 또는 보조용).
    값 칸은 오른쪽 이웃 셀이 비었거나 자리표시일 때만 쓴다: 이웃이 다른 항목 이름이거나 이미 글이 들어 있으면 덮어쓰지 않는다.
    같은 항목 이름이 여러 곳에 있으면 빈 값 칸을 먼저 고른다."""
    meta_cells = []
    cands = {f: [] for f in META_LABEL_PATTERNS}  # field → [(순위, 순서, 셀)]
    order = 0
    for tbl in info['tables']:
        by_row = {}
        for c in tbl['cells']:
            by_row.setdefault(c['row'], []).append(c)
        for r_cells in by_row.values():
            r_cells.sort(key=lambda x: x['col'])
        for c in tbl['cells']:
            label = c['text']
            if not _is_label_text(label):
                continue
            # 병합 셀(colSpan)을 고려해 같은 행에서 가장 가까운 오른쪽 셀을 본다
            rights = [x for x in by_row.get(c['row'], []) if x['col'] > c['col']]
            if not rights:
                continue
            tgt = rights[0]
            txt = tgt['text']
            if _is_label_text(txt):
                continue  # 오른쪽이 다른 항목 이름 → 값 칸이 아님
            if txt == '':
                rank = 0
            elif len(txt) <= 30 and _PLACEHOLDER_RE.match(txt):
                rank = 1
            else:
                continue  # 이미 글이 있는 칸은 덮어쓰지 않는다
            for field, pat in META_LABEL_PATTERNS.items():
                if pat.search(label):
                    order += 1
                    cands[field].append((rank, order, tbl['index'], tgt, label))
    used = set()
    for field in META_LABEL_PATTERNS:
        for rank, _, t_idx, tgt, label in sorted(cands[field], key=lambda x: (x[0], x[1])):
            key = (t_idx, tgt['row'], tgt['col'])
            if key in used:
                continue
            used.add(key)
            meta_cells.append({
                'field': field,
                'table': t_idx,
                'row': tgt['row'],
                'col': tgt['col'],
                'label_hint': label,
            })
            break

    is_qa = kind in QA_KINDS
    outline = []
    body_para = -1
    body_text = ''
    replace_placeholders = []

    # 뒤쪽 부속 서식(조사 과정 확인서·열람 서명부·두 번째 별지 서식)이 시작되는 경계 탐지
    cutoff_idx = len(info['paras'])
    seen_form_header = 0
    for p in info['paras']:
        t = p['text']
        if not t:
            continue
        if FORM_HEADER_RE.search(t):
            seen_form_header += 1
            if seen_form_header >= 2:
                cutoff_idx = p['index']
                break
        if p['index'] > 5 and FOOTER_CUTOFF_RE.search(t):
            cutoff_idx = p['index']
            break

    main_paras = [p for p in info['paras'] if p['index'] < cutoff_idx]

    # 1) 문답조서: 표 바깥의 연속된 빈 '문'/'답' 자리표시 문단 블록 자동 탐지
    if is_qa:
        run = []
        for p in main_paras:
            if not p.get('in_table') and EMPTY_QA_RE.match(p['text']):
                if not run or p['index'] == run[-1] + 1:
                    run.append(p['index'])
                else:
                    if len(run) >= 2:
                        break
                    run = [p['index']]
            elif run:
                if len(run) >= 2:
                    break
                run = []
        if run:
            body_para = run[0]
            replace_placeholders = run
            body_text = f'본문 문답 자리 (빈 문/답 {len(run)}줄 자동 대체)'

    # 2) 일반 보고서·이유서: 본문 앵커 및 목차 추출 (표지·별지·부속 확인서 제외)
    if not is_qa:
        for p in main_paras:
            t = p['text']
            if not t or FORM_HEADER_RE.search(t):
                continue
            if len(t) <= 40 and OUTLINE_RE.match(t):
                outline.append(t)
            if body_para < 0 and not p.get('in_table') and BODY_ANCHOR_PATTERNS.search(t) and len(t) <= 40:
                body_para = p['index']
                body_text = t

    if body_para < 0 and main_paras:
        top_non_empty = [p for p in main_paras if p['text'] and not p.get('in_table')]
        non_empty = top_non_empty or [p for p in main_paras if p['text']]
        pick = non_empty[-1] if non_empty else main_paras[-1]
        body_para = pick['index']
        body_text = pick['text'][:40]

    prompt_hint = ''
    if outline:
        prompt_hint = '등록된 기관 양식의 목차 순서(' + ' → '.join(outline[:10]) + ')에 맞춰 항목을 구성할 것.'

    return {
        'meta_cells': meta_cells,
        'body_insert_after_para': body_para,
        'body_anchor_text': body_text,
        'replace_placeholder_paras': replace_placeholders,
        'outline': outline[:12],
        'prompt_hint': prompt_hint,
    }


def _ai_analyze(kind, info, ollama_url, model):
    """로컬 Ollama 모델로 HWPX 양식 구조를 1회 판독한다. 실패 시 None 반환."""
    if not ollama_url or not model:
        return None
    para_lines = [f"[{p['index']}] {p['text'][:70]}" for p in info['paras'][:70] if p['text']]
    tbl_lines = []
    for tbl in info['tables'][:4]:
        tbl_lines.append(f"표 {tbl['index']}:")
        for c in tbl['cells'][:40]:
            tbl_lines.append(f"  ({c['row']},{c['col']}): {c['text'][:35] or '(빈칸)'}")

    prompt = (
        f"아래는 한국 공공·기업 조사/감사 서식({KIND_LABELS.get(kind, kind)})의 HWPX 내부 문단과 표 구조입니다.\n"
        "JSON만 출력하세요. 다른 설명은 쓰지 마세요.\n"
        "찾아야 할 항목:\n"
        "1) meta_cells: 사건번호(caseNo), 사건명(caseName), 작성일/조사일시(date), 대상자/성명(person), 조사관/담당자(investigator) 값을 써넣어야 할 표의 빈칸 좌표 [{field, table, row, col, label_hint}]\n"
        "2) body_insert_after_para: 본문(조사내용·문답내용·이유문 등)을 삽입할 바로 위 문단 번호(정수)\n"
        "3) body_anchor_text: 해당 문단의 텍스트\n"
        "4) outline: 이 양식에서 확인되는 주요 목차/장 제목 배열(문자열 리스트)\n\n"
        "=== 문단 목록 ===\n" + '\n'.join(para_lines[:60]) + "\n\n"
        "=== 표 셀 목록 ===\n" + '\n'.join(tbl_lines[:80])
    )

    body = {
        'model': model,
        'stream': False,
        'format': 'json',
        'options': {'temperature': 0, 'num_ctx': 8192},
        'messages': [
            {'role': 'system', 'content': '당신은 한국 HWPX 공문서 양식 구조 분석기입니다. 반드시 유효한 JSON 객체만 출력합니다.'},
            {'role': 'user', 'content': prompt},
        ],
    }
    try:
        req = urllib.request.Request(
            ollama_url.rstrip('/') + '/api/chat',
            json.dumps(body).encode('utf-8'),
            {'Content-Type': 'application/json'},
        )
        with urllib.request.urlopen(req, timeout=45) as r:
            res = json.loads(r.read().decode('utf-8'))
        content = (res.get('message') or {}).get('content', '').strip()
        parsed = json.loads(content)
        if not isinstance(parsed, dict):
            return None
        return parsed
    except Exception:
        return None



WIN = os.name == 'nt'


def _find_kordoc_cmd():
    node_cands = [
        os.environ.get('LOCAL_AI_NODE_BIN'),
        os.path.join(BASE, 'node', 'node.exe' if WIN else os.path.join('bin', 'node')),
        shutil.which('node'),
        '/opt/homebrew/bin/node',
        '/usr/local/bin/node',
    ]
    node_exe = next((c for c in node_cands if c and os.path.isfile(c)), None)
    cli_path = os.path.join(BASE, 'mcp', 'node_modules', 'kordoc', 'dist', 'cli.js')
    if node_exe and os.path.isfile(cli_path):
        return [node_exe, cli_path]
    kordoc_bin = shutil.which('kordoc')
    if kordoc_bin:
        return [kordoc_bin]
    return None


_KORDOC_HWP_CACHE = None


def kordoc_hwp_status(force=False):
    """설치된 kordoc이 구형 .hwp -> .hwpx 변환(to-hwpx)을 지원하는지 1회 확인한다."""
    global _KORDOC_HWP_CACHE
    if _KORDOC_HWP_CACHE is not None and not force:
        return _KORDOC_HWP_CACHE
    cmd_base = _find_kordoc_cmd()
    if not cmd_base:
        _KORDOC_HWP_CACHE = {'supported': False, 'version': '', 'reason': 'kordoc 미설치'}
        return _KORDOC_HWP_CACHE
    ver = ''
    pkg_json = os.path.join(BASE, 'mcp', 'node_modules', 'kordoc', 'package.json')
    if os.path.isfile(pkg_json):
        try:
            ver = json.load(open(pkg_json, encoding='utf-8')).get('version', '')
        except Exception:
            ver = ''
    cli_js = os.path.join(BASE, 'mcp', 'node_modules', 'kordoc', 'dist', 'cli.js')
    if os.path.isfile(cli_js):
        try:
            with open(cli_js, 'r', encoding='utf-8', errors='ignore') as f:
                has_cmd = 'to-hwpx' in f.read()
            if has_cmd:
                _KORDOC_HWP_CACHE = {'supported': True, 'version': ver, 'reason': ''}
                return _KORDOC_HWP_CACHE
            _KORDOC_HWP_CACHE = {'supported': False, 'version': ver, 'reason': f'구버전 kordoc({ver or "unknown"})'}
            return _KORDOC_HWP_CACHE
        except Exception:
            pass
    try:
        r = subprocess.run(cmd_base + ['--help'], capture_output=True, text=True, timeout=10, env=dict(os.environ, KORDOC_OFFLINE='1'))
        ok = 'to-hwpx' in ((r.stdout or '') + (r.stderr or ''))
        _KORDOC_HWP_CACHE = {'supported': ok, 'version': ver, 'reason': '' if ok else 'to-hwpx 미지원'}
    except Exception as e:
        _KORDOC_HWP_CACHE = {'supported': False, 'version': ver, 'reason': str(e)[:80]}
    return _KORDOC_HWP_CACHE


def _convert_hwp_to_hwpx(data):
    """구형 .hwp 양식을 kordoc(to-hwpx)으로 서식 그대로 .hwpx 로 변환한다."""
    cmd_base = _find_kordoc_cmd()
    if not cmd_base:
        raise ValueError(
            '구형 .hwp 자동 변환에 필요한 kordoc CLI를 찾지 못했습니다. '
            '터미널에서 `cd mcp && npm install`을 실행하거나, 한글에서 "다른 이름으로 저장 → HWPX" 후 올려주세요.'
        )
    with tempfile.TemporaryDirectory() as td:
        src_hwp = os.path.join(td, 'template.hwp')
        out_hwpx = os.path.join(td, 'template.hwpx')
        with open(src_hwp, 'wb') as f:
            f.write(data)
        env = dict(os.environ, KORDOC_OFFLINE='1')
        try:
            r = subprocess.run(
                cmd_base + ['to-hwpx', src_hwp, '-o', out_hwpx],
                capture_output=True, text=True, timeout=120, env=env,
            )
        except subprocess.TimeoutExpired:
            raise ValueError('HWP → HWPX 변환 시간이 초과되었습니다(2분). 한글에서 .hwpx로 저장해 올려주세요.')
        if r.returncode != 0 or not os.path.isfile(out_hwpx):
            detail = (r.stderr or r.stdout or '').strip()
            if 'to-hwpx' in detail and ('찾을 수 없습니다' in detail or 'ENOENT' in detail or 'not found' in detail.lower()):
                raise ValueError(
                    '설치된 kordoc이 구버전이라 HWP → HWPX 변환(to-hwpx)을 지원하지 않습니다. '
                    '터미널에서 `cd mcp && npm install kordoc@latest`를 한 번 실행한 뒤 다시 올려주세요.'
                )
            raise ValueError(f'HWP → HWPX 자동 변환에 실패했습니다({detail[:180] or "암호·배포용 문서일 수 있음"}). 한글에서 .hwpx로 저장해 올려주세요.')
        with open(out_hwpx, 'rb') as f:
            return f.read()


def register_template(kind, filename, data, ollama_url=None, model=None):
    """사용자 HWPX 양식을 저장하고 1회 AI+규칙 구조 분석 후 매핑 JSON을 생성한다."""
    if kind not in KIND_LABELS:
        raise ValueError(f'지원하지 않는 서식 종류입니다: {kind}')
    low = filename.lower()
    converted_from_hwp = False
    if low.endswith('.hwp'):
        data = _convert_hwp_to_hwpx(data)
        converted_from_hwp = True
    elif not low.endswith('.hwpx'):
        raise ValueError('한글 문서(.hwp, .hwpx) 파일만 등록할 수 있어요.')
    if len(data) > hwpx.MAX_ZIP_BYTES:
        raise ValueError(f'양식 파일이 너무 큽니다({len(data) // 1048576}MB, 상한 {hwpx.MAX_ZIP_BYTES // 1048576}MB).')
    _ensure_dir()
    dst = _hwpx_path(kind)
    # 임시 파일에 먼저 쓰고 검증한 뒤에만 교체한다: 거절된 양식이 기존 양식을 건드리지 않는다
    fd, tmp = tempfile.mkstemp(prefix=f'.{kind}-', suffix='.tmp', dir=CUSTOM_DIR)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
        validate_package(tmp)
        info = inspect_hwpx(tmp)
        os.replace(tmp, dst)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)

    heur = _heuristic_map(kind, info)
    ai = _ai_analyze(kind, info, ollama_url, model)
    mode = 'rule'

    meta_cells = heur['meta_cells']
    body_para = heur['body_insert_after_para']
    body_text = heur['body_anchor_text']
    replace_placeholders = heur.get('replace_placeholder_paras', [])
    outline = heur['outline']

    if ai:
        mode = 'ai'
        valid_fields = set(META_LABEL_PATTERNS.keys())
        ai_cells = []
        for c in (ai.get('meta_cells') or []):
            if isinstance(c, dict) and c.get('field') in valid_fields:
                try:
                    t_i, r_i, c_i = int(c['table']), int(c['row']), int(c['col'])
                    if 0 <= t_i < len(info['tables']):
                        ai_cells.append({
                            'field': c['field'],
                            'table': t_i,
                            'row': r_i,
                            'col': c_i,
                            'label_hint': str(c.get('label_hint') or ''),
                        })
                except (KeyError, ValueError, TypeError):
                    continue
        if ai_cells:
            meta_cells = ai_cells
        if not replace_placeholders:
            try:
                bp = int(ai.get('body_insert_after_para'))
                if 0 <= bp < len(info['paras']) and not info['paras'][bp].get('in_table'):
                    body_para = bp
                    body_text = info['paras'][bp]['text'][:50] or str(ai.get('body_anchor_text') or '')
            except (TypeError, ValueError):
                pass
        if kind not in QA_KINDS and isinstance(ai.get('outline'), list):
            ai_out = [str(x).strip() for x in ai['outline'] if str(x).strip() and not FORM_HEADER_RE.search(str(x))][:12]
            if ai_out:
                outline = ai_out

    prompt_hint = ''
    if outline:
        prompt_hint = '등록된 기관 양식의 목차 순서(' + ' → '.join(outline[:10]) + ')에 맞춰 항목을 구성할 것.'

    para_choices = [{'index': p['index'], 'text': p['text'][:60]} for p in info['paras'] if p['text'] and not p.get('in_table')][:80]
    if not para_choices:
        para_choices = [{'index': p['index'], 'text': p['text'][:60]} for p in info['paras'] if p['text']][:80]
    mapping = {
        'kind': kind,
        'label': KIND_LABELS[kind],
        'filename': os.path.basename(filename),
        'updated_at': time.strftime('%Y-%m-%d %H:%M'),
        'mode': mode,
        'converted_from_hwp': converted_from_hwp,
        'meta_cells': meta_cells,
        'body_insert_after_para': body_para,
        'body_anchor_text': body_text,
        'replace_placeholder_paras': replace_placeholders,
        'outline': outline,
        'prompt_hint': prompt_hint,
        'paragraphs': para_choices,
    }
    mtmp = _map_path(kind) + '.tmp'
    with open(mtmp, 'w', encoding='utf-8') as f:
        json.dump(mapping, f, ensure_ascii=False, indent=2)
    os.replace(mtmp, _map_path(kind))
    return mapping


def update_mapping(kind, body_insert_after_para=None, prompt_hint=None):
    """사용자가 모달에서 본문 삽입 위치나 목차 프롬프트 힌트를 수정해 저장한다."""
    m = get_map(kind)
    if not m:
        raise ValueError('등록된 기관 양식이 없습니다.')
    if body_insert_after_para is not None:
        bp = int(body_insert_after_para)
        m['body_insert_after_para'] = bp
        for p in m.get('paragraphs', []):
            if p['index'] == bp:
                m['body_anchor_text'] = p['text']
                break
    if prompt_hint is not None:
        m['prompt_hint'] = str(prompt_hint).strip()
    m['updated_at'] = time.strftime('%Y-%m-%d %H:%M')
    with open(_map_path(kind), 'w', encoding='utf-8') as f:
        json.dump(m, f, ensure_ascii=False, indent=2)
    return m


def fill_custom(kind, text, meta, out):
    """등록된 기관 양식(.hwpx) + 매핑(.map.json)으로 원본 서식을 100% 보존하며 채워 저장한다."""
    m = get_map(kind)
    if not m:
        raise hwpx.FillError('등록된 기관 양식이 없습니다.')
    d = hwpx.Doc(_hwpx_path(kind))

    # 1) 매핑된 표 셀 채우기 (뒤에서부터 치환해 오프셋 유지)
    meta_vals = {
        'caseNo': (meta.get('caseNo') or '').strip(),
        'caseName': (meta.get('caseName') or '').strip(),
        'date': (meta.get('date') or time.strftime('%Y. %m. %d.')).strip(),
        'person': (meta.get('person') or '').strip(),
        'investigator': (meta.get('investigator') or '').strip(),
    }
    tables = _extract_tables(d.x)
    by_table = {}
    for cell in m.get('meta_cells', []):
        val = meta_vals.get(cell.get('field', ''), '')
        if val and 0 <= cell.get('table', -1) < len(tables):
            by_table.setdefault(cell['table'], []).append((cell['row'], cell['col'], val))
    for t_idx in sorted(by_table.keys(), reverse=True):
        tbl = tables[t_idx]
        tbl_xml = d.x[tbl['start']:tbl['end']]
        for r_i, c_i, val in by_table[t_idx]:
            tbl_xml = hwpx._set_tbl_cell(tbl_xml, r_i, c_i, val)
        d.x = d.x[:tbl['start']] + tbl_xml + d.x[tbl['end']:]

    # 2) 본문 삽입 (빈 문/답 자리표시 블록이 있으면 깔끔하게 대체, 아니면 선택된 문단 뒤에 원본 스타일 복제해 삽입)
    lines = hwpx.text_lines(text)
    if lines:
        ps = d.paras()
        if not ps:
            raise hwpx.FillError('등록된 기관 양식에 문단이 없어 본문을 넣을 수 없습니다. 양식을 다시 등록해 주세요.')
        if ps:
            bp = m.get('body_insert_after_para', -1)
            if not (0 <= bp < len(ps)):
                bp = len(ps) - 1
            repl = [i for i in (m.get('replace_placeholder_paras') or []) if isinstance(i, int) and 0 <= i < len(ps)]
            if repl and repl[0] == bp and repl[-1] >= repl[0]:
                ppr, cpr = ps[repl[0]][3], ps[repl[0]][4]
                inserted = ''.join(hwpx.P(ppr, cpr, line) for line in lines)
                d.x = d.x[:ps[repl[0]][0]] + inserted + d.x[ps[repl[-1]][1]:]
            else:
                anchor = ps[bp]
                style_p = ps[bp + 1] if bp + 1 < len(ps) else anchor
                ppr, cpr = style_p[3], style_p[4]
                inserted = ''.join(hwpx.P(ppr, cpr, line) for line in lines)
                d.x = d.x[:anchor[1]] + inserted + d.x[anchor[1]:]

    d.save(out)
    return out
