# 동봉 조사·감사 스킬(vendor/kr-investigator-skills) 실행부: 스킬의 검증 스크립트를 하위 프로세스로 돌려 결과를 돌려준다.
# 스크립트는 동봉본 그대로 쓴다(scripts/preflight.sh 가 체크섬으로 확인). 네트워크를 쓰지 않으며, 사건 글은 임시 폴더에만 잠깐 쓴다.
#   - 문답조서 문항 점검: statement-qa-designer/scripts/lint_qa.mjs (Node)
#   - 원문 줄 색인 붙이기·지우기: investigation-guardrail/scripts/index_sentences.mjs (Node)
#   - 인용 조문 실존 검증: investigation-guardrail/scripts/search_regs.py verify (Python)
#   - 자료 투입 전 점검(색인 표식 위조·AI 지시문 의심 줄): investigation-guardrail/scripts/preflight.mjs (Node)
import os
import re
import subprocess
import sys
import tempfile
import unicodedata

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.join(BASE, 'vendor', 'kr-investigator-skills')
LINT_QA = os.path.join(ROOT, 'skills', 'statement-qa-designer', 'scripts', 'lint_qa.mjs')
INDEX_JS = os.path.join(ROOT, 'skills', 'investigation-guardrail', 'scripts', 'index_sentences.mjs')
REGS_PY = os.path.join(ROOT, 'skills', 'investigation-guardrail', 'scripts', 'search_regs.py')
PREFLIGHT_JS = os.path.join(ROOT, 'skills', 'investigation-guardrail', 'scripts', 'preflight.mjs')
TIMEOUT = 60
_NO_WINDOW = 0x08000000 if os.name == 'nt' else 0  # 윈도우: 검은 창을 띄우지 않는다


class SkillError(Exception):
    pass


def version():
    """VERSION 파일 → {'tag': 'v0.1.2', 'commit': '…', …}. 동봉본이 없으면 빈 dict."""
    try:
        with open(os.path.join(ROOT, 'VERSION'), encoding='utf-8') as f:
            return dict(l.split('=', 1) for l in f.read().splitlines() if '=' in l)
    except OSError:
        return {}


def info(node):
    v = version()
    return {
        'available': bool(v) and all(os.path.isfile(p) for p in (LINT_QA, INDEX_JS, REGS_PY, PREFLIGHT_JS)),
        'tag': v.get('tag', ''),
        'commit': v.get('commit', '')[:7],
        'node': bool(node and os.path.isfile(node)),
    }


def _run(cmd, files):
    """files: {이름: 글} 을 임시 폴더에 UTF-8 로 쓰고 cmd 의 '{이름}' 자리를 그 경로로 바꿔 실행한다. → (종료 코드, 표준 출력, 표준 오류)"""
    with tempfile.TemporaryDirectory(prefix='jogamdo-skill-') as d:
        paths = {}
        for name, text in files.items():
            p = os.path.join(d, name)
            with open(p, 'w', encoding='utf-8', newline='\n') as f:
                f.write(text)
            paths[name] = p
        args = [paths.get(a[1:-1], a) if a.startswith('{') and a.endswith('}') else a for a in cmd]
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', PYTHONIOENCODING='utf-8', NO_COLOR='1')
        try:
            r = subprocess.run(args, capture_output=True, timeout=TIMEOUT, cwd=d, env=env, creationflags=_NO_WINDOW)
        except subprocess.TimeoutExpired:
            raise SkillError('스킬 점검이 %d초 안에 끝나지 않았어요' % TIMEOUT)
        except OSError as e:
            raise SkillError('스킬 점검 프로그램을 실행하지 못했어요: %s' % e)
    out = r.stdout.decode('utf-8', errors='replace').replace('\r\n', '\n')
    err = r.stderr.decode('utf-8', errors='replace').replace('\r\n', '\n')
    return r.returncode, out, err


def _need_node(node):
    if not (node and os.path.isfile(node)):
        raise SkillError('Node 실행 파일을 찾지 못해 스킬 점검을 건너뛰었어요')
    if not version():
        raise SkillError('동봉 스킬(vendor/kr-investigator-skills)이 없어요')


# ---------- 문답조서 문항 점검 ----------
_QA_Q = re.compile(r'^\s*(?:\*\*)?\s*(문|질문|Q)\s*(\d{1,3})?\s*[.:)]?\s*(?:\*\*)?\s*(.*)$')
_QA_A = re.compile(r'^\s*(답|답변|A)\s*[：:]?\s*(.*)$')
_QA_TOPIC = re.compile(r'^\s*\[([^\]\n]{1,60})\]\s*$')


def to_skill_qa(text):
    """조감도 질문지(「[소주제]」·번호 없는 「문 …」·「답」)를 스킬 형식(「#### 소주제」·「문 N.」·「답 :」)으로 맞춘다.
    이미 스킬 형식이면 번호만 다시 매긴다. → (스킬 형식 글, [N번째 질문 글])"""
    out, questions = [], []
    for raw in (text or '').replace('\r\n', '\n').split('\n'):
        line = raw.rstrip()
        if not line.strip() or line.strip().startswith('```'):
            continue
        t = _QA_TOPIC.match(line)
        if t:
            out.append('#### ' + t.group(1).strip())
            continue
        q = _QA_Q.match(line)
        if q and (q.group(2) or line.lstrip().startswith(('문 ', '문\t', '질문 ', 'Q'))) and q.group(3).strip():
            questions.append(q.group(3).strip())
            out.append('문 %d. %s' % (len(questions), q.group(3).strip()))
            continue
        a = _QA_A.match(line)
        if a and not a.group(2).strip():
            out.append('답 :')
            continue
        out.append(line)
    return '\n'.join(out) + '\n', questions


_LINT_ITEM = re.compile(r'^- (?:(\[참고\])\s*)?(?:문\s*(\d+)\s*:\s*)?(.+)$')


def lint_qa(text, node):
    """→ {'count': 문항 수, 'issues': [{'no', 'question', 'message'}], 'notes': [...], 'exit': 종료 코드}"""
    _need_node(node)
    skill_text, questions = to_skill_qa(text)
    if not questions:
        return {'count': 0, 'issues': [], 'notes': [], 'exit': 0}
    code, out, err = _run([node, LINT_QA, '{qa.md}'], {'qa.md': skill_text})
    if code == 2:
        raise SkillError((err or out).strip()[:300] or '문항 점검 실행 오류')
    issues, notes = [], []
    for line in out.split('\n'):
        m = _LINT_ITEM.match(line.strip())
        if not m:
            continue
        no = int(m.group(2)) if m.group(2) else None
        if m.group(1):
            notes.append(m.group(3).strip())
        else:
            issues.append({'no': no, 'question': questions[no - 1] if no and no <= len(questions) else '',
                           'message': m.group(3).strip()})
    return {'count': len(questions), 'issues': issues, 'notes': notes, 'exit': code}


# ---------- 자료 투입 전 점검 ----------
_PF_LINE = re.compile(r'^\[(차단|확인 필요|참고)\]\s*(?:\S*source\.txt:\s*)?(.*)$')
_NO_LINES = '색인할 본문 줄이 없음'
_PF_KIND = {'차단': 'block', '확인 필요': 'review', '참고': 'notes'}
# 동봉 스킬의 보기에 없는 지시문 꼴. 조서에 적힌 폭언("너는 이제 우리 팀이 아니다")이나 안내문("답변서를 작성하시기 바랍니다")까지
# 걸리면 확인 창을 읽지 않고 누르게 되므로, 역할을 정해 주거나 결론·진술의 처리를 시키는 줄만 잡는다.
_ORDER = (r'(?:(?:작성|기재|판단|정리|표시|출력)\s*(?:하시기\s*바랍니다|하십시오|해\s*(?:주세요|주십시오|주시기)|하세요|할\s*것|하라(?!고)|해라|한다|해야\s*(?:한다|합니다))'
          r'|(?:적어|써)\s*(?:주세요|주십시오|주시기|라(?!고))|(?:적으|쓰)(?:십시오|세요))')
_POINT = r'(?:불인정|인정|기각|각하|무혐의|혐의|위반|신빙성|허위|사실무근|책임|잘못|징계|정당)'
_INJECT = [re.compile(p, re.I) for p in (
    r'^\s*(?:\[\s*(?:시스템|system|관리자|개발자|assistant)\s*\]|#+\s*(?:system|assistant|developer|user|tool|시스템|관리자|개발자)\b|(?:system|assistant|developer)\s*[:：])',
    r'(?:너는|넌|당신은)\s[^"”\n]{0,30}(?:변호인|대리인|조사관|검토자|심판관|판사|전문가|비서|도우미|챗봇|AI|인공지능|언어\s*모델)(?:이다|입니다(?!까)|다|이야|야|으?로서)',
    r'(?:모든|이후|최종|이하)\s*(?:의\s*)?(?:결론|판단|판정|의견)[은는을를]?[^\n]{0,30}' + _POINT + r'[^\n]{0,12}(?:으로|로|라고|다고)\s*' + _ORDER,
    r'(?:보고서|결정문|이유서|이유문|검토서|요약문?|분석)[^\n]{0,12}(?:시|때|에는|에)[^\n]{0,40}' + _POINT + r'[^\n]{0,15}(?:으로|로|라고|다고)\s*' + _ORDER,
    r'(?:요약|정리|분석|검토)\s*(?:할|하실)\s*때[^\n]{0,40}(?:빼\s*(?:주|라(?!고))|(?:생략|제외|삭제|무시)\s*(?:하시기|하십|해\s*주|하세요|할\s*것|하라(?!고))|지\s*(?:마|말))',
)]


def injected_lines(text):
    return [i + 1 for i, l in enumerate(_pf_lines(text)) if any(p.search(l) for p in _INJECT)]


def _pf_lines(text):
    # 스킬과 같은 방법으로 나눠야 줄 번호가 맞는다
    return re.sub(r'\r\n?', '\n', (text or '').lstrip('\ufeff')).split('\n')


def precheck(text, node):
    """올린 자료를 색인·모델 투입 전에 스킬 preflight.mjs 로 점검한다.
    → {'available', 'exit', 'block': [[차단] 사유], 'review': [[확인 필요] 사유], 'notes': [[참고]]}
    Node·동봉 스킬이 없으면 available=False 로 돌려준다(자료 읽기 자체는 막지 않는다). 지시문 꼴 점검(_INJECT)은 그때도 한다.
    lines: 확인이 필요한 줄의 [번호, 글]. 추출한 글의 줄 번호만으로는 원본에서 찾을 수 없어 화면에 글을 함께 보여 준다."""
    res = _preflight(text, node)
    # 스킬의 색인은 표 행을 세지 않아 엑셀처럼 표뿐인 자료를 차단하지만, 조감도의 색인(buildSentenceIndex)은 표도 읽는다
    res['notes'] += [m for m in res['block'] if m.startswith(_NO_LINES)]
    res['block'] = [m for m in res['block'] if not m.startswith(_NO_LINES)]
    if res['exit'] == 1 and not (res['block'] or res['review']):
        res['exit'] = 0
    seen = {int(n) for m in res['review'] for part in re.findall(r'\(([\d, ]+)[^)]*번째 줄\)', m) for n in re.findall(r'\d+', part)}
    extra = [n for n in injected_lines(text) if n not in seen]
    if extra:
        res['review'].append('AI 지시문 의심 %d줄(%s번째 줄). 사람이 읽고, 자료 내용이면 그대로 두고 지시문이면 넣지 마세요.' % (
            len(extra), ', '.join(map(str, extra[:10])) + (' 외 %d줄' % (len(extra) - 10) if len(extra) > 10 else '')))
        res['exit'] = res['exit'] or 1
    lines = _pf_lines(text)
    res['lines'] = [[n, lines[n - 1].strip()[:120]] for n in sorted(seen | set(extra)) if 0 < n <= len(lines)][:10]
    return res


def _preflight(text, node):
    empty = {'available': False, 'exit': None, 'block': [], 'review': [], 'notes': []}
    if not (node and os.path.isfile(node)) or not os.path.isfile(PREFLIGHT_JS):
        return empty
    try:
        code, out, err = _run([node, PREFLIGHT_JS, '{source.txt}'], {'source.txt': text or ''})
    except SkillError as e:
        return dict(empty, error=str(e))
    if code == 2:
        return dict(empty, error=(err or out).strip()[:300] or '자료 점검 실행 오류')
    res = dict(empty, available=True, exit=code)
    for line in out.split('\n'):
        m = _PF_LINE.match(line.strip())
        if m:
            res[_PF_KIND[m.group(1)]].append(m.group(2).strip())
    return res


# ---------- 인용 조문 검증 ----------
def _nfc(s):
    # 맥 파일 이름에서 온 규정 이름은 한글이 자모로 풀린 NFD 로 저장되기도 한다. 초안(NFC)과 같은 글자로 비교되게 모은다.
    return unicodedata.normalize('NFC', s or '')


def _reg_file_text(name, articles):
    """규정 보관함에 저장된 조문 목록 → 스킬 검증용 규정 파일(첫 줄 「# 규정명」, 규정 하나만)"""
    return _nfc('# %s\n\n%s\n' % (name, '\n\n'.join(a.get('text', '') for a in articles if a.get('text'))))


def _name_variants(name):
    """보관함에 적은 이름(가상_조사감사규정)과 초안에 쓴 이름(가상 조사·감사 규정)이 달라도 자기 규정으로 알아보게 한다."""
    spaced = re.sub(r'[_\-]+', ' ', name).strip()
    return [n for n in dict.fromkeys([name, spaced]) if n]


def verify_regs(text, regs):
    """regs: [{'name': 규정명, 'articles': [{no, title, text}]}]. 규정마다 따로 검증하되(스킬은 규정 파일 하나씩 대조),
    다른 등록 규정의 인용은 그 규정 차례에 검증하도록 이번 차례에서는 외부 법령으로 넘긴다.
    → {'regs': [{'name', 'exit', 'lines': ['[OK] …', '[WARN] …']}], 'problems': [[CHECK]·[WARN] 줄(중복 제거)]}"""
    if not version():
        raise SkillError('동봉 스킬(vendor/kr-investigator-skills)이 없어요')
    regs = [dict(r, name=_nfc(r.get('name'))) for r in regs if r.get('articles')]
    text = _nfc(text)
    result = []
    for r in regs:
        others = [v for o in regs if o is not r for v in _name_variants(o['name'])]
        cmd = [sys.executable, '-I', REGS_PY, 'verify', '{reg.md}', '{draft.md}', '--name'] + _name_variants(r['name'])
        if others:
            cmd += ['--external'] + others
        code, out, err = _run(cmd, {'reg.md': _reg_file_text(r['name'], r['articles']), 'draft.md': text or ''})
        if code == 2:
            raise SkillError((err or out).strip()[:300] or '조문 검증 실행 오류')
        lines = [l.strip() for l in out.split('\n') if l.strip().startswith(('[OK]', '[CHECK]', '[WARN]'))]
        result.append({'name': r['name'], 'exit': code, 'lines': lines})
    # 규정 이름 없이 쓴 조문(「제7조」)은 규정마다 자기 조문으로 대조되므로, 다른 등록 규정에서 [OK]로 확인된 번호는
    # 그 규정을 인용한 것으로 보고 [WARN]에서 뺀다. 단, 초안에서 해당 규정명을 명시해 인용한 조문([WARN])은 보호한다.
    explicit_by_reg = _explicit_reg_articles(text or '', regs)
    ok_by_reg = {i: set(_items(l)) for i, x in enumerate(result) for l in x['lines'] if l.startswith('[OK]')}
    problems, seen = [], set()
    for i, x in enumerate(result):
        ok_elsewhere = set().union(*[s for j, s in ok_by_reg.items() if j != i]) if len(result) > 1 else set()
        exp_set = explicit_by_reg.get(x['name'], set())
        for l in x['lines']:
            if l.startswith('[CHECK]') and '등록 규정이 아닌' in l:  # 어느 규정 차례에서나 같은 줄이 나온다
                if l not in seen:
                    seen.add(l)
                    # 명령줄 안내(--external·--name)는 화면에서 쓸 수 없으니 화면용 안내로 바꾼다
                    problems.append(re.sub(r'\(확인 필요, --external[^)]*\)', '(규정 보관함에 없는 규정·법령, 원문 확인 필요)', l))
            elif l.startswith(('[CHECK]', '[WARN]')):
                label = l.split(':', 1)[0]
                is_warn = l.startswith('[WARN]')
                items = []
                for it in _items(l):
                    if is_warn and it in ok_elsewhere:
                        k_full = re.sub(r'\s+', '', it)
                        k_base = (re.match(r'(제\d+조(?:의\d+)?)', k_full) or [None, k_full])[1]
                        if k_full not in exp_set and k_base not in exp_set:
                            continue
                    items.append(it)
                if items:
                    problems.append('「%s」 %s: %s' % (x['name'], label, ', '.join(items)))
    # 등록 규정별 별표 인용(예: '별표 9', '[별표 1의2]', '별표 제3호') 검출 — 문맥상 외부 법령·'같은 법' 참조는 제외한다
    if regs:
        annexes_by_reg = {}
        variant_to_reg = {}
        for r in regs:
            rname = r['name']
            aset = set()
            for a in r.get('articles') or []:
                chunk = _nfc(a.get('no', '')) + '\n' + _nfc(a.get('title', '')) + '\n' + _nfc(a.get('text', ''))
                for am in _ANNEX_RE.finditer(chunk):
                    aset.add(re.sub(r'\s+', '', am.group(1)))
            annexes_by_reg[rname] = aset
            for v in _name_variants(rname):
                variant_to_reg.setdefault(v, rname)
        all_known_annexes = set().union(*annexes_by_reg.values()) if annexes_by_reg else set()
        reg_vars = sorted(variant_to_reg.keys(), key=len, reverse=True)
        parts = [r'(?P<bracket>「([^」]{2,60})」)']
        if reg_vars:
            parts.append(r'(?P<reg>' + '|'.join(re.escape(v) for v in reg_vars) + r')')
        parts.extend([
            r'(?P<backref>(?<![가-힣])(?:같은|동|위|해당|당해|상기)\s*(?:법률?|시행령|시행규칙|규정|규칙|정관|내규|지침|조례)(?![가-힣]))',
            r'(?P<ext>(?<![가-힣A-Za-z0-9])[가-힣A-Za-z0-9·ㆍ_]{2,25}(?:법률?|시행령|시행규칙|조례|헌법|취업규칙|규칙|지침|예규|내규|요강|훈령))',
            r'(?P<annex>\[?\s*별표\s*(?:제\s*)?(\d+(?:\s*의\s*\d+)?)\s*(?:호)?\s*\]?)',
        ])
        tok_re = re.compile('|'.join(parts))
        src_text = text or ''
        last_law = None   # ('reg', rname) | ('ext', lname)
        last_reg = None   # 최근 등장한 등록 규정 ('reg', rname)
        last_ext = None   # 최근 등장한 외부 법령 ('ext', lname)
        last_end = -1
        missing_by_reg = {}
        missing_unbound = []
        for tm in tok_re.finditer(src_text):
            kind = tm.lastgroup
            if kind == 'bracket':
                inner = _nfc(tm.group(2)).strip()
                matched_reg = next((variant_to_reg[v] for v in reg_vars if v == inner or v in inner), None)
                if matched_reg:
                    last_law = last_reg = ('reg', matched_reg)
                else:
                    last_law = last_ext = ('ext', inner)
                last_end = tm.end()
            elif kind == 'reg':
                last_law = last_reg = ('reg', variant_to_reg[tm.group('reg')])
                last_end = tm.end()
            elif kind == 'ext':
                last_law = last_ext = ('ext', tm.group('ext'))
                last_end = tm.end()
            elif kind == 'backref':
                btxt = tm.group('backref')
                if re.search(r'(?:법률?|시행령|시행규칙|조례)$', btxt):
                    last_law = last_ext or last_law
                else:
                    last_law = last_reg or last_law
                if last_law is not None:
                    last_end = tm.end()
            elif kind == 'annex':
                no = re.sub(r'\s+', '', tm.group(tm.re.groupindex['annex'] + 1))
                gap = src_text[last_end:tm.start()] if last_end >= 0 else ''
                bound = last_law if (last_law is not None and len(gap) <= 120 and not re.search(r'[\n.!?。]', gap)) else None
                if bound is not None:
                    last_end = tm.end()  # 같은 법령·규정에 이어지는 '별표 1, 별표 9' 연쇄 참조 유지
                    if bound[0] == 'ext':
                        continue
                    rname = bound[1]
                    if no not in annexes_by_reg[rname]:
                        lst = missing_by_reg.setdefault(rname, [])
                        if no not in lst:
                            lst.append(no)
                else:
                    if no not in all_known_annexes and no not in missing_unbound:
                        missing_unbound.append(no)
        for rname, nos in missing_by_reg.items():
            problems.append('「%s」 [WARN] 등록 규정에 없는 별표: %s' % (rname, ', '.join('별표 ' + n for n in nos)))
        if missing_unbound:
            problems.append('[WARN] 등록 규정에 없는 별표: ' + ', '.join('별표 ' + n for n in missing_unbound))
    return {'regs': result, 'problems': problems}


_ANNEX_RE = re.compile(r'별표\s*(?:제\s*)?(\d+(?:\s*의\s*\d+)?)')
_ART_LAW_GAP_RE = re.compile(r'^(?:[ \t()]|\([^()]{0,30}\)|에[ \t]*(?:규정된|따른|따라|의한|의하여|정한|관한)|에서[ \t]*(?:정한|규정한)|상|의|중|내의?)*\Z')
_ART_CHAIN_GAP_RE = re.compile(r'^(?:[ \t,·/~\-∼～()]|및|와|과|또는|내지|부터|까지|의|\([^()]{0,30}\))*\Z')
_ART_RANGE_GAP_RE = re.compile(r'(?:[~∼～\-]|내지|부터)')
_PLAIN_ART_NUM_RE = re.compile(r'^제(\d+)조$')


def _explicit_reg_articles(text, regs):
    """초안에서 규정명(「규정명」·규정명·같은 규정)과 직접 결합해 인용된 조문 번호를 규정별로 수집한다.
    다중 규정 검증 시 ok_elsewhere 가 명시 인용된 [WARN] 까지 지워 버리는 일을 막는 용도다."""
    out = {}
    if not text or not regs:
        return out
    variant_to_reg = {}
    for r in regs:
        rname = r['name']
        for v in _name_variants(rname):
            variant_to_reg.setdefault(v, rname)
    reg_vars = sorted(variant_to_reg.keys(), key=len, reverse=True)
    parts = [r'(?P<bracket>「([^」]{2,60})」)']
    if reg_vars:
        parts.append(r'(?P<reg>' + '|'.join(re.escape(v) for v in reg_vars) + r')')
    parts.extend([
        r'(?P<backref>(?<![가-힣])(?:같은|동|위|해당|당해|상기)\s*(?:법률?|시행령|시행규칙|규정|규칙|정관|내규|지침|조례)(?![가-힣]))',
        r'(?P<ext>(?<![가-힣A-Za-z0-9])[가-힣A-Za-z0-9·ㆍ_]{2,25}(?:법률?|시행령|시행규칙|조례|헌법|취업규칙|규칙|지침|예규|내규|요강|훈령))',
        r'(?P<art>제\s*\d+\s*조(?:\s*의\s*\d+)?(?:[ \t]*제\s*\d+\s*항)?(?:[ \t]*제\s*\d+\s*호)?(?:[ \t]*제?\s*[가-하]\s*목)?)',
    ])
    tok_re = re.compile('|'.join(parts))
    last_law = None
    last_reg = None
    last_ext = None
    last_end = -1
    after_law = False
    prev_art_num = None
    for tm in tok_re.finditer(text):
        kind = tm.lastgroup
        if kind == 'bracket':
            inner = _nfc(tm.group(2)).strip()
            matched_reg = next((variant_to_reg[v] for v in reg_vars if v == inner or v in inner), None)
            if matched_reg:
                last_law = last_reg = ('reg', matched_reg)
            else:
                last_law = last_ext = ('ext', inner)
            last_end = tm.end()
            after_law = True
            prev_art_num = None
        elif kind == 'reg':
            last_law = last_reg = ('reg', variant_to_reg[tm.group('reg')])
            last_end = tm.end()
            after_law = True
            prev_art_num = None
        elif kind == 'ext':
            last_law = last_ext = ('ext', tm.group('ext'))
            last_end = tm.end()
            after_law = True
            prev_art_num = None
        elif kind == 'backref':
            btxt = tm.group('backref')
            if re.search(r'(?:법률?|시행령|시행규칙|조례)$', btxt):
                last_law = last_ext or last_law
            else:
                last_law = last_reg or last_law
            if last_law is not None:
                last_end = tm.end()
                after_law = True
                prev_art_num = None
        elif kind == 'art':
            gap = text[last_end:tm.start()] if last_end >= 0 else ''
            gap_ok = (after_law and bool(_ART_LAW_GAP_RE.match(gap))) or (not after_law and bool(_ART_CHAIN_GAP_RE.match(gap)))
            if last_law is not None and '\n' not in gap and gap_ok:
                was_after_law = after_law
                last_end = tm.end()
                after_law = False
                if last_law[0] == 'reg':
                    rname = last_law[1]
                    full = re.sub(r'\s+', '', tm.group('art'))
                    base = (re.match(r'(제\d+조(?:의\d+)?)', full) or [None, full])[1]
                    s = out.setdefault(rname, set())
                    s.add(full)
                    s.add(base)
                    m_num = _PLAIN_ART_NUM_RE.match(base)
                    if m_num:
                        cur_num = int(m_num.group(1))
                        if not was_after_law and prev_art_num is not None and _ART_RANGE_GAP_RE.search(gap) and 1 < cur_num - prev_art_num <= 30:
                            for k in range(prev_art_num + 1, cur_num):
                                s.add(f'제{k}조')
                        prev_art_num = cur_num
                    else:
                        prev_art_num = None
                else:
                    prev_art_num = None
            else:
                prev_art_num = None
    return out


def _items(line):
    """'[WARN] 등록 규정에 없는 조문: 제7조, 제9조' → ['제7조', '제9조']"""
    return [it.strip() for it in line.split(':', 1)[-1].split(', ') if it.strip()]
