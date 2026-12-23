#!/bin/zsh
# 조감도(JoGamDo) 배포 전 자동 점검 스크립트
# 사용법: ./scripts/preflight.sh
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

echo "=== [1/8] 파이썬 모듈 문법 및 임포트 검증 ==="
for f in "$ROOT"/server/*.py; do
  python3 -I -B -c 'import sys; compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec")' "$f"  # 캐시(__pycache__)를 남기지 않는 문법 검사
done
python3 -I -B - "$ROOT" <<'PY'
import os, sys
sys.path.insert(0, os.path.join(sys.argv[1], 'server'))
import offline_guard, agency, app, mcp, hwpx, regs, redact, dismiss, templates_mgr, skills
assert os.path.isfile(app.NODE), f'app.NODE 없음: {app.NODE}'
assert os.path.isfile(app.KORDOC_CLI), f'app.KORDOC_CLI 없음: {app.KORDOC_CLI}'
print(f'  OK: server/*.py 10개 모듈 임포트 정상 (node: {app.NODE})')
PY
# 맥 보조 바이너리: 인텔 맥·macOS 13~15 에서도 돌도록 universal·최소 macOS 13 인지 확인(./scripts/build_mac_helpers.sh)
if command -v lipo >/dev/null && command -v vtool >/dev/null; then
  for b in imgocr pdftext pdfredact; do
    f="$ROOT/server/$b"
    ARCHS=$(lipo -archs "$f" 2>/dev/null || true)
    MINOS=$(vtool -show-build "$f" 2>/dev/null | awk '/minos/{print $2}' | sort -t. -k1,1n -k2,2n | tail -1)
    if [[ " $ARCHS " != *" x86_64 "* || " $ARCHS " != *" arm64 "* || -z "$MINOS" || "${MINOS%%.*}" -gt 13 ]]; then
      echo "  [실패] server/$b: 아키텍처 '$ARCHS', 최소 macOS '$MINOS' — ./scripts/build_mac_helpers.sh 로 다시 빌드하세요" >&2
      exit 1
    fi
  done
  echo "  OK: 맥 보조 바이너리 3개 universal(x86_64·arm64)·최소 macOS 13"
fi
if ! (cd "$ROOT" && shasum -a 256 -c --status scripts/binaries.sha256); then
  echo "  [실패] 맥 보조 바이너리 해시가 scripts/binaries.sha256 과 다릅니다. 직접 빌드했다면 ./scripts/build_mac_helpers.sh 로 다시 만드세요" >&2
  (cd "$ROOT" && shasum -a 256 -c scripts/binaries.sha256 >&2) || true
  exit 1
fi
echo "  OK: 맥 보조 바이너리 해시 목록(scripts/binaries.sha256) 일치"

echo "=== [2/8] 쉘·화면 스크립트 문법 검증 ==="
for f in "$ROOT/launch.sh" "$ROOT/stop.sh" "$ROOT/make_windows_bundle.sh" "$ROOT/install_mac_dock.sh" "$ROOT/scripts/preflight.sh" "$ROOT/scripts/sync_skills.sh" "$ROOT/scripts/build_mac_helpers.sh" "$ROOT/조감도.app/Contents/MacOS/launcher" "$ROOT/조감도 끄기.app/Contents/MacOS/stopper"; do
  if [ ! -f "$f" ]; then
    echo "  [실패] 파일 없음: $f" >&2
    exit 1
  fi
  zsh -n "$f"
done
echo "  OK: 모든 쉘·앱 런처 문법 정상"
# 화면 스크립트: 문법이 깨지면 화면이 아예 열리지 않는다
for f in "$ROOT"/web/*.js; do
  node --check "$f" || { echo "  [실패] 화면 스크립트 문법 오류: $f" >&2; exit 1; }
done
echo "  OK: web/*.js 문법 정상"

echo "=== [3/8] kordoc 버전 및 HWP→HWPX(to-hwpx) 변환 검증 ==="
if [ ! -f "$ROOT/mcp/node_modules/kordoc/package.json" ]; then
  echo "  [실패] mcp/node_modules/kordoc 이 설치되어 있지 않습니다. cd mcp && npm ci --ignore-scripts 를 실행하세요." >&2
  exit 1
fi
python3 -I -B - "$ROOT/mcp/node_modules/kordoc/package.json" "$ROOT/mcp/package.json" <<'PY'
import json, sys
installed = json.load(open(sys.argv[1], encoding='utf-8')).get('version', '0.0.0')
declared = json.load(open(sys.argv[2], encoding='utf-8')).get('dependencies', {}).get('kordoc', '')
ver = tuple(int(x) for x in installed.split('.')[:3])
if ver < (4, 25, 56):
    sys.stderr.write(f"  [실패] kordoc 구버전({installed} < 4.25.56) — cd mcp && npm install kordoc@latest 필요\n")
    sys.exit(1)
print(f"  OK: kordoc {installed} (package.json: {declared})")
PY
# 공급망: node_modules 가 잠금 파일과 같은지(버전·extraneous·공식 저장소·sha512)
python3 -I -B "$ROOT/scripts/check_lockfile.py" "$ROOT/mcp" || exit 1
KORDOC_OFFLINE=1 node "$ROOT/mcp/node_modules/kordoc/dist/cli.js" to-hwpx --help >/dev/null
echo "  OK: kordoc to-hwpx 서브커맨드 동작 확인"
# 윈도우 번들 기본 mcp.json 으로 kordoc MCP 서버를 실제로 띄워 도구 목록을 받는다(SDK 손상·도구 이름 변경 감지)
PYTHONDONTWRITEBYTECODE=1 python3 -I -B - "$ROOT" <<'PY'
import json, os, re, shutil, sys, tempfile
root = sys.argv[1]
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(root, 'server'))
import offline_guard, mcp
offline_guard.install()  # 실제 서버처럼 Node 하위 프로세스에 오프라인 잠금(NODE_OPTIONS)을 건 채로 띄운다
sh = open(os.path.join(root, 'make_windows_bundle.sh'), encoding='utf-8').read()
conf = json.loads(re.search(r"cat > \"\$OUT/data/mcp\.json\" <<'JSON'\n(.*?)\nJSON\n", sh, re.S).group(1))
tmp = tempfile.mkdtemp(prefix='jogamdo-mcp-')
try:
    for s in conf['servers'].values():  # 번들의 node.exe·{HOME} 자리를 이 PC 값으로 바꾼다
        s['command'] = shutil.which('node') or 'node'
        s['env'] = {k: v.replace('{HOME}', tmp) for k, v in (s.get('env') or {}).items()}
    mcp.CONFIG, mcp.LOG_DIR = os.path.join(tmp, 'mcp.json'), tmp
    with open(mcp.CONFIG, 'w', encoding='utf-8') as f:
        json.dump(conf, f, ensure_ascii=False)
    man = mcp.Manager()
    try:
        cat = man.catalog()
    finally:
        man.stop_all()
    bad = []
    for c in cat:
        want = set((conf['servers'][c['name']].get('tools') or {}).keys())
        got = {t['name'] for t in c['tools']}
        if c.get('error') or not got or want - got:
            bad.append('%s: %s' % (c['name'], c.get('error') or '없는 도구 %s' % sorted(want - got)))
    if bad:
        for n in os.listdir(tmp):
            if n.endswith('.log'):
                sys.stderr.write(open(os.path.join(tmp, n), encoding='utf-8', errors='replace').read()[-800:])
        sys.stderr.write('  [실패] 번들 MCP 도구 서버 기동 실패: %s — cd mcp && npm ci --ignore-scripts 필요\n' % '; '.join(bad))
        sys.exit(1)
    print('  OK: 번들 MCP 설정·오프라인 잠금 상태로 도구 서버 기동·도구 목록 확인(%s)' % ', '.join('%s %d개' % (c['name'], len(c['tools'])) for c in cat))
finally:
    shutil.rmtree(tmp, ignore_errors=True)
PY

echo "=== [4/8] 윈도우 번들 스크립트 파일 누락 검증 ==="
python3 -I -B - "$ROOT" <<'PY'
import glob, os, sys
root = sys.argv[1]
bundle_sh = open(os.path.join(root, 'make_windows_bundle.sh'), encoding='utf-8').read()
missing = []
for p in sorted(glob.glob(os.path.join(root, 'server', '*.py'))):
    name = os.path.basename(p)
    if name not in bundle_sh:
        missing.append(name)
if missing:
    sys.stderr.write(f"  [실패] make_windows_bundle.sh에 누락된 서버 파일: {', '.join(missing)}\n")
    sys.exit(1)
print("  OK: server/*.py 전체가 make_windows_bundle.sh에 포함됨")
# 윈도우 문자 인식 뒤 PowerShell 이 종료하다 죽으면 PDF 가리기가 통째로 실패한다(2026-12 가상 PC 실측). 맥 CI 는 실행해 볼 수 없어 글자로 지킨다.
ps = open(os.path.join(root, 'server', 'winredact.ps1'), encoding='utf-8-sig').read()
chk = open(os.path.join(root, 'win', 'check.ps1'), encoding='utf-8-sig').read()
if not ps.rstrip().endswith('[Environment]::Exit(0)') or '$code -ne 0' not in chk:
    sys.stderr.write('  [실패] winredact.ps1 마지막의 [Environment]::Exit(0) 또는 check.ps1 의 종료 코드 확인이 없습니다\n')
    sys.exit(1)
print('  OK: winredact.ps1 정상 종료 처리와 설치 점검의 종료 코드 확인')
# Ollama 는 켜질 때 스스로 ollama.com 에 접속한다(2026-12 실측). 켜는 세 곳 모두에서 꺼 두어야 한다.
for rel, line in (('launch.sh', 'export OLLAMA_NO_CLOUD=1'), ('win/start.ps1', "$env:OLLAMA_NO_CLOUD = '1'"), ('server/app.py', "env['OLLAMA_NO_CLOUD'] = '1'")):
    if not any(l.strip().startswith(line) for l in open(os.path.join(root, rel), encoding='utf-8-sig')):
        sys.stderr.write('  [실패] %s 에 %s 가 없습니다(Ollama 가 켜질 때 바깥에 접속함)\n' % (rel, line))
        sys.exit(1)
print('  OK: Ollama 를 켜는 세 곳 모두 OLLAMA_NO_CLOUD=1')
# 스크립트로 된 앱은 애플 칩 맥에서 인텔용(Rosetta)으로 떠, 엔진이 GPU 를 못 쓰고 수십 배 느려진다(2026-12-22 실측). 엔진을 켜기 전에 애플 칩용으로 다시 열어야 한다.
la = open(os.path.join(root, 'launch.sh'), encoding='utf-8').read()
if not 0 < la.find('sysctl.proc_translated') < la.find('exec /usr/bin/arch -arm64') < la.find('OLLAMA_BIN='):
    sys.stderr.write('  [실패] launch.sh 가 엔진을 켜기 전에 애플 칩용으로 다시 열지 않습니다(GPU 를 못 써 매우 느려짐)\n')
    sys.exit(1)
print('  OK: launch.sh 는 인텔용으로 떠도 애플 칩용으로 다시 열어 GPU 를 쓴다')
PY

echo "=== [5/8] 양식 보관함 등록·출력 왕복 스모크 테스트 ==="
python3 -I -B - "$ROOT" <<'PY'
import io, os, sys, tempfile, zipfile, xml.etree.ElementTree as ET
root = sys.argv[1]
sys.path.insert(0, os.path.join(root, 'server'))
import templates_mgr
st = templates_mgr.kordoc_hwp_status(force=True)
assert st.get('supported') is True, f"kordoc_hwp_status failed: {st}"

sample = os.path.join(root, 'templates', 'report.hwpx')
data = open(sample, 'rb').read()
with tempfile.TemporaryDirectory() as td:
    templates_mgr.CUSTOM_DIR = td
    templates_mgr.register_template('report', 'preflight_test.hwpx', data, ollama_url=None, model=None)
    out_path = os.path.join(td, 'out.hwpx')
    ret = templates_mgr.fill_custom('report', '# 1. 개요\n사전점검 본문입니다.', {'caseNo': '2026-TEST', 'caseName': '사전점검 테스트', 'date': '2026. 12. 10.'}, out_path)
    assert ret == out_path and isinstance(ret, str), f'fill_custom 반환값 오류: {ret!r}'
    assert os.path.isfile(out_path) and os.path.getsize(out_path) > 1000, 'fill_custom 출력이 비어 있음'
    with zipfile.ZipFile(out_path) as z:
        xml_bytes = z.read('Contents/section0.xml')
        ET.fromstring(xml_bytes)
        assert '사전점검 본문입니다' in xml_bytes.decode('utf-8')
print(f"  OK: kordoc_hwp_status({st['version']}) + 양식 등록/채우기/XML검증 통과")
PY

echo "=== [6/8] 잔여 임시 브랜드명 및 UTF-8 BOM 검증 ==="
if grep -rn "LocalAudit" "$ROOT/server" "$ROOT/web" "$ROOT/win" "$ROOT/launch.sh" "$ROOT/make_windows_bundle.sh" 2>/dev/null; then
  echo "  [실패] 잔여 LocalAudit 문자열 발견" >&2
  exit 1
fi
for ps in "$ROOT/win/check.ps1" "$ROOT/win/start.ps1" "$ROOT/win/stop.ps1" "$ROOT/win/firewall.ps1"; do
  BOM=$(head -c 3 "$ps" | od -An -tx1 | tr -d ' \n')
  if [ "$BOM" != "efbbbf" ]; then
    echo "  [실패] UTF-8 BOM 누락: $ps" >&2
    exit 1
  fi
done
echo "  OK: 잔여 브랜드명 없음 + PowerShell UTF-8 BOM 정상"

echo "=== [7/8] 동봉 스킬(kr-investigator-skills) 무결성 및 회귀 테스트 ==="
# 동봉본은 릴리스 태그를 그대로 복사한 것이어야 한다(scripts/sync_skills.sh). 직접 고친 흔적이 있으면 막는다.
SK="$ROOT/vendor/kr-investigator-skills"
python3 -I -B - "$SK" <<'PY'
import hashlib, os, sys, unicodedata
sk = sys.argv[1]


def fail(msg):
    sys.stderr.write('  [실패] ' + msg + '\n')
    sys.exit(1)


if not (os.path.isfile(os.path.join(sk, 'VERSION')) and os.path.isfile(os.path.join(sk, 'SHA256SUMS'))):
    fail('vendor/kr-investigator-skills 의 VERSION·SHA256SUMS 가 없습니다. ./scripts/sync_skills.sh <스킬 저장소 경로> <태그> 를 실행하세요.')
with open(os.path.join(sk, 'VERSION'), encoding='utf-8') as f:
    ver = dict(l.split('=', 1) for l in f.read().splitlines() if '=' in l)
want = {}
with open(os.path.join(sk, 'SHA256SUMS'), encoding='utf-8') as f:
    for line in f.read().splitlines():
        if line:
            h, rel = line.split('  ', 1)
            want[rel] = h
have = {}  # NFC 상대 경로 → 실제 경로(파일 이름이 NFD 로 풀린 저장 장치에서도 대조되게)
for dirpath, dirnames, filenames in os.walk(sk):
    for n in filenames:
        full = os.path.join(dirpath, n)
        rel = unicodedata.normalize('NFC', os.path.relpath(full, sk).replace(os.sep, '/'))
        if rel not in ('VERSION', 'SHA256SUMS') and n != '.DS_Store':
            have[rel] = full
redo = ' (직접 고치지 말고 스킬 저장소에서 릴리스한 뒤 ./scripts/sync_skills.sh 로 다시 복사하세요)'
missing = sorted(set(want) - set(have))
extra = sorted(set(have) - set(want))
if missing:
    fail('동봉 스킬 파일 누락: ' + ', '.join(missing) + redo)
if extra:
    fail('동봉 스킬에 목록에 없는 파일: ' + ', '.join(extra) + redo)
changed = []
for rel, h in sorted(want.items()):
    with open(have[rel], 'rb') as f:
        if hashlib.sha256(f.read()).hexdigest() != h:
            changed.append(rel)
if changed:
    fail('동봉 스킬 파일이 릴리스와 다릅니다: ' + ', '.join(changed) + redo)
print('  OK: %s (%s) 파일 %d개 체크섬 일치' % (ver.get('tag', '?'), ver.get('commit', '')[:7], len(want)))
PY
if ! SK_OUT="$(bash "$SK/tests/run_tests.sh" 2>&1)"; then
  echo "$SK_OUT" | sed 's/^/  /' >&2
  echo "  [실패] 동봉 스킬 회귀 테스트 실패" >&2
  exit 1
fi
echo "  OK: 동봉 스킬 회귀 테스트 $(echo "$SK_OUT" | tail -1)"
if [ -n "$(find "$SK" -name '__pycache__' -o -name '*.pyc')" ]; then
  echo "  [실패] 동봉 스킬 폴더에 __pycache__·.pyc 가 생겼습니다" >&2
  exit 1
fi

echo "=== [8/8] 오프라인 보안 잠금 및 외부 통신 차단 검증 ==="
python3 -I -B - "$ROOT" <<'PY'
import json, os, pathlib, re, socket, sys, threading, urllib.request
root = pathlib.Path(sys.argv[1])

# 1) 실행 코드(server/web/vendor 스크립트) 내 외부 URL 및 0.0.0.0 바인딩 금지
proto = 'ht' + 'tps?://'
url_re = re.compile(proto + r'[^\s"\'<>)]+')
allowed_prefixes = (
    'ht' + 'tp://127.0.0.1',
    'ht' + 'tp://localhost',
    'ht' + 'tp://www.w3.org/2000/svg',
)
# 워드 파일 형식이 요구하는 이름표(접속하는 주소가 아니다). 워드로 옮기는 파일에서만, 쓰는 것만 허용한다
word_names = tuple('ht' + 'tp://schemas.' + x for x in (
    'openxmlformats.org/wordprocessingml/2006/main', 'openxmlformats.org/officeDocument/2006/relationships', 'openxmlformats.org/drawingml/2006/',
    'openxmlformats.org/package/2006/', 'microsoft.com/office/word'))
bad_urls = []
bad_binds = []
for folder in ('server', 'web', 'vendor'):
    base = root / folder
    if not base.exists():
        continue
    for p in sorted(base.rglob('*')):
        if not p.is_file() or p.suffix not in {'.py', '.html', '.js', '.mjs', '.cjs', '.css', '.ps1', '.swift'}:
            continue
        txt = p.read_text(encoding='utf-8', errors='ignore')
        for u in url_re.findall(txt):
            if not u.startswith(allowed_prefixes + (word_names if p.name == 'docx_out.py' else ())):
                bad_urls.append(f'{p.relative_to(root)}: {u}')
        if folder == 'server' and '0.0.0.0' in txt:
            bad_binds.append(str(p.relative_to(root)))
if bad_urls:
    sys.stderr.write('  [실패] 허용되지 않은 외부 URL 발견:\n  ' + '\n  '.join(bad_urls[:10]) + '\n')
    sys.exit(1)
if bad_binds:
    sys.stderr.write('  [실패] 외부 노출 바인딩(0.0.0.0) 발견: ' + ', '.join(bad_binds) + '\n')
    sys.exit(1)

# 2) mcp/package.json 의존성 화이트리스트 검증 (kordoc 외 임의 패키지 유입 차단)
pkg = json.loads((root / 'mcp' / 'package.json').read_text(encoding='utf-8'))
deps = sorted((pkg.get('dependencies') or {}).keys())
dev_deps = sorted((pkg.get('devDependencies') or {}).keys())
if deps != ['kordoc'] or dev_deps:
    sys.stderr.write(f'  [실패] mcp/package.json 비허가 의존성 감지: deps={deps}, devDependencies={dev_deps}\n')
    sys.exit(1)

# 3) 런타임 오프라인 잠금(offline_guard) + CSP 헤더 실동작 검증
sys.path.insert(0, str(root / 'server'))
import offline_guard, app
assert offline_guard.is_installed(), 'offline_guard 가 활성화되지 않았습니다'

for fn_name, call in (
    ('urllib.urlopen', lambda: urllib.request.urlopen('ht' + 'tps://example.com', timeout=1)),
    ('socket.getaddrinfo', lambda: socket.getaddrinfo('example.com', 443)),
    ('socket.create_connection', lambda: socket.create_connection(('8.8.8.8', 53), timeout=1)),
    ('socket.connect', lambda: socket.socket().connect(('8.8.8.8', 53))),
    ('socket.sendto(UDP)', lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('8.8.8.8', 53))),
):
    blocked = False
    try:
        call()
    except PermissionError:
        blocked = True
    assert blocked, f'외부 연결이 차단되지 않음: {fn_name}'

# 4) CSP·보안 헤더 및 루프백 허용 판별 확인 (포트 바인딩 없이 메모리 내 검증)
assert offline_guard.is_loopback_host('127.0.0.1') and offline_guard.is_loopback_host('localhost') and offline_guard.is_loopback_host('::1')
assert not offline_guard.is_loopback_host('8.8.8.8') and not offline_guard.is_loopback_host('example.com')
assert "connect-src 'self'" in app._CSP and '127.0.0.1:11434' in app._CSP, f'CSP 오류: {app._CSP}'
_script_src = [d for d in app._CSP.split(';') if d.strip().startswith('script-src')]
assert _script_src and _script_src[0].strip() == "script-src 'self'", f'CSP script-src 에 인라인 허용이 남음: {app._CSP}'
import glob as _glob, re as _re
for _f in _glob.glob(os.path.join(os.getcwd(), 'web', '*.html')) + _glob.glob(os.path.join(os.getcwd(), 'web', '*.js')):
    _t = open(_f, encoding='utf-8').read()
    assert not (_f.endswith('.html') and _re.search(r'<script(?![^>]*\bsrc=)[^>]*>', _t)), f'인라인 <script> 가 있음(CSP로 막힘): {_f}'
    assert not _re.search(r'\son(click|error|load|input|change|submit|keydown|keyup|mouse\w+)\s*=\s*["\']', _t), f'HTML 이벤트 속성이 있음(CSP로 막힘): {_f}'
captured = {}
class _MockHandler(app.Handler):
    def __init__(self):
        self._headers_buffer = []
        self.request_version = 'HTTP/1.1'
    def send_header(self, k, v):
        captured[k] = v
    def flush_headers(self):
        pass
_MockHandler().end_headers()
assert captured.get('Content-Security-Policy') == app._CSP, f'CSP 헤더 누락: {captured}'
assert captured.get('X-Frame-Options') == 'DENY', f'X-Frame-Options 누락: {captured}'
assert captured.get('X-Content-Type-Options') == 'nosniff', f'X-Content-Type-Options 누락: {captured}'
assert captured.get('Referrer-Policy') == 'no-referrer', f'Referrer-Policy 누락: {captured}'
assert offline_guard.status().get('installed') is True
assert offline_guard.status().get('nodeGuard') is True, 'Node 하위 프로세스용 오프라인 잠금(NODE_OPTIONS)이 주입되지 않았습니다'
print('  OK: 외부 URL 0건 + npm 화이트리스트(kordoc) + 런타임 외부연결/DNS 차단 + CSP 헤더 검증 통과')
PY
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_security.py" || { echo "  실패: 보안 경계 회귀 테스트"; exit 1; }
echo "  OK: 보안 경계 회귀 테스트(폴더 허용·실행 파일 열기·도구 확인 기본값·UDP·Node 외부 연결 차단) 통과"
# 원문 충실성·데이터 보존 회귀 테스트(2단계): 대화 기록 저장, HWPX 쓰기·양식 등록, 원문 대조 검증기
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_state.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 대화 기록 저장 회귀 테스트(scripts/test_state.py)" >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_hwpx.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] HWPX·양식 회귀 테스트(scripts/test_hwpx.py)" >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_docx.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 워드·PDF 저장 시험(scripts/test_docx.py)" >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_regs.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 인용 조문 확인 시험(scripts/test_regs.py)" >&2; exit 1; }
node "$ROOT/scripts/test_verifier.mjs" >/dev/null || { echo "  [실패] 원문 대조 검증기 회귀 테스트(scripts/test_verifier.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_admission.mjs" >/dev/null || { echo "  [실패] 피신고인 인정 문구 시험(scripts/test_admission.mjs)" >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_pipeline.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 원문 보존 정제 게이트 시험(scripts/test_pipeline.py)" >&2; exit 1; }
node "$ROOT/scripts/test_gates.mjs" >/dev/null || { echo "  [실패] 게이트형 파이프라인 시험(scripts/test_gates.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_review_20261215.mjs" "$ROOT" >/dev/null || { echo "  [실패] 2026-12-15 리뷰 결함 회귀 시험(scripts/test_review_20261215.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_review_20261216.mjs" "$ROOT" >/dev/null || { echo "  [실패] 2026-12-16 리뷰 결함 회귀 시험(scripts/test_review_20261216.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_stall.mjs" "$ROOT" >/dev/null || { echo "  [실패] 멈춤 감지 시험(scripts/test_stall.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_qa_respondent.mjs" >/dev/null || { echo "  [실패] 피신고인 문답조서 보강 시험(scripts/test_qa_respondent.mjs)" >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_ocr_clean.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 스캔 글자 정제 시험(scripts/test_ocr_clean.py)" >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -I -B "$ROOT/scripts/test_review_20261217.py" "$ROOT" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 2026-12-17 리뷰 결함 회귀 시험(scripts/test_review_20261217.py)" >&2; exit 1; }
node "$ROOT/scripts/test_room.mjs" "$ROOT" >/dev/null || { echo "  [실패] 조사실 시험(scripts/test_room.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_polish.mjs" "$ROOT" >/dev/null || { echo "  [실패] 초안 다듬기 시험(scripts/test_polish.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_pick.mjs" "$ROOT" >/dev/null || { echo "  [실패] 골라서 쓰기 시험(scripts/test_pick.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_block.mjs" "$ROOT" >/dev/null || { echo "  [실패] 블록으로 보고서 만들기 시험(scripts/test_block.mjs)" >&2; exit 1; }
node "$ROOT/scripts/test_typo.mjs" "$ROOT" >/dev/null || { echo "  [실패] 오탈자 검수 시험(scripts/test_typo.mjs)" >&2; exit 1; }
# 위 시험들은 checks.js·gates.js 의 함수만 본다. 그 함수를 실제 단추에 연결하는 web/app.js 는 화면을 열어서 본다
SCREEN_OUT="$(node "$ROOT/scripts/test_screen.mjs" "$ROOT" 2>&1)" || { echo "$SCREEN_OUT" | grep -v '^\[ok\]' | sed 's/^/  /' >&2; echo "  [실패] 화면 시험(scripts/test_screen.mjs)" >&2; exit 1; }
python3 -I -B "$ROOT/scripts/test_bundle.py" 2>&1 | tail -1 | grep -q '^OK' || { echo "  [실패] 번들 산출물·잠금 파일 검사기 시험(scripts/test_bundle.py)" >&2; exit 1; }
echo "  OK: 대화 기록 저장(백업 3세대·rev·급감 거절·413) + HWPX 제어문자·양식 검증·압축 폭탄 + 원문 대조(틀린 값·맞는 값 묶음, 진술 주체) + 인용 조문(다른 법·삭제 조문) + 인정 문구(부인을 인정으로 바꾸지 않음) + 게이트 G0~G7 실패 경로 + 멈춤 감지(첫 글자 전 시간 제한 없음·엔진 생존 확인) + 피신고인 문답(단체 주어·신고인 가리기·질문 어미·전제 표현·소주제 중복·OCR 문답 분리) + 스캔 글자 정제 + 화면(저장 잠금 연결) + 번들·잠금 파일 검사기 시험 통과"

echo ""
echo "✅ 모든 배포 전 점검(8/8)을 통과했습니다!"
