#!/usr/bin/env python3
"""윈도우 번들 zip 산출물 검사기. zip 을 풀지 않고 필수/금지 항목과 저장소 소스 일치 여부를 확인해 보고서와 해시 목록을 쓴다.

사용: python3 -I -B scripts/check_bundle.py <zip> [--lite] [--model NS:TAG] [--report PATH] [--check-source]
종료 코드: 통과 0, 실패 1
"""
import argparse
import datetime
import glob
import hashlib
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOP = 'JoGamDo/'
DEFAULT_MODEL = 'gemma4:12b-it-qat'  # make_windows_bundle.sh 의 MODEL_NS:MODEL_TAG 와 같아야 한다

# make_windows_bundle.sh 의 need 목록과 같은 고정 필수 파일
FIXED_NEED = [
    'JoGamDo/data/mcp.json', 'JoGamDo/mcp/node_modules/kordoc/dist/cli.js',
    'JoGamDo/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js',
    'JoGamDo/python/python.exe', 'JoGamDo/node/node.exe', 'JoGamDo/ollama/ollama.exe',
    'JoGamDo/server/node_offline_guard.cjs', 'JoGamDo/firewall.ps1', 'JoGamDo/samples/가상_진술조서.pdf',
    'JoGamDo/vendor/kr-investigator-skills/SHA256SUMS', 'JoGamDo/vendor/kr-investigator-skills/VERSION',
]
SHARP = 'JoGamDo/mcp/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64'
OTHER_NATIVE = ('/node_modules/@img/sharp-darwin', '/node_modules/@img/sharp-linux',
                '/node_modules/@img/sharp-libvips-darwin', '/node_modules/@img/sharp-libvips-linux')


def repo_files():
    # 저장소에 있는 server/*.py, web/*.html, web/*.js 는 새 파일도 자동으로 필수가 된다
    out = []
    for pat in ('server/*.py', 'web/*.html', 'web/*.js'):
        for p in sorted(glob.glob(os.path.join(ROOT, pat))):
            out.append(TOP + os.path.relpath(p, ROOT).replace(os.sep, '/'))
    return out


def source_pairs():
    # 번들 코드·벤더 스킬·양식·윈도우 실행 스크립트가 현재 저장소 소스와 일치하는지 검사할 (저장소 경로, zip 내 경로) 목록
    pairs = []
    for pat in ('server/*.py', 'server/node_offline_guard.cjs', 'server/winredact.ps1',
                'web/*.html', 'web/*.js', 'web/assets/*', 'templates/*.hwpx',
                'config/agency.json', 'mcp/package.json', 'mcp/package-lock.json'):
        for p in sorted(glob.glob(os.path.join(ROOT, pat))):
            if os.path.isfile(p) and not os.path.basename(p).startswith('.'):
                rel = os.path.relpath(p, ROOT).replace(os.sep, '/')
                pairs.append((p, TOP + rel))
    vendor_root = os.path.join(ROOT, 'vendor', 'kr-investigator-skills')
    if os.path.isdir(vendor_root):
        for dp, dns, fns in os.walk(vendor_root):
            dns[:] = sorted(d for d in dns if d != '__pycache__' and not d.startswith('.'))
            for fn in sorted(fns):
                if fn.startswith('.') or fn.endswith('.pyc'):
                    continue
                p = os.path.join(dp, fn)
                rel = os.path.relpath(p, ROOT).replace(os.sep, '/')
                pairs.append((p, TOP + rel))
    for pat in ('win/*.ps1', 'win/*.bat'):
        for p in sorted(glob.glob(os.path.join(ROOT, pat))):
            if os.path.isfile(p):
                pairs.append((p, TOP + os.path.basename(p)))
    readme = os.path.join(ROOT, 'win', 'README.txt')
    if os.path.isfile(readme):
        pairs.append((readme, TOP + '사용 안내.txt'))
    return pairs


def sha256_nobom(data):
    return hashlib.sha256(data.lstrip(b'\xef\xbb\xbf')).hexdigest()


def forbidden_reason(name):
    parts = name.split('/')
    base = parts[-1]
    is_dir = name.endswith('/')
    if name.startswith('JoGamDo/data/') and not is_dir and name != 'JoGamDo/data/mcp.json':
        return 'data/ 안의 파일'
    if (name.startswith('JoGamDo/logs/') or name.startswith('JoGamDo/outputs/')) and not is_dir:
        return 'logs/ 또는 outputs/ 안의 파일'
    for seg in parts[:-1]:
        if seg == '.git':
            return '.git 폴더'
        if seg == '__pycache__':
            return '__pycache__ 폴더'
    if 'review' in parts[:-1] and (parts[0] == 'review' or parts[:2] == ['JoGamDo', 'review']):
        return 'review/ 폴더'
    if is_dir:
        return None
    if base.endswith('.pyc'):
        return '.pyc 파일'
    if base == '.DS_Store' or base.startswith('._'):
        return 'macOS 부산물'
    if base == 'state.json':
        return 'state.json'
    low = '/' + name
    if any(m in low for m in OTHER_NATIVE):
        return '다른 플랫폼 네이티브 모듈'
    if base.endswith('.node') and ('darwin' in name or 'linux' in name):
        return '다른 플랫폼 .node 파일'
    return None


def sha256_stream(fp):
    h = hashlib.sha256()
    for chunk in iter(lambda: fp.read(1 << 20), b''):
        h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser(description='조감도 윈도우 번들 zip 검사')
    ap.add_argument('zip')
    ap.add_argument('--lite', action='store_true', help='모델 매니페스트를 필수로 보지 않음')
    ap.add_argument('--model', default=DEFAULT_MODEL, help='NS:TAG (기본 %s)' % DEFAULT_MODEL)
    ap.add_argument('--report', help='보고서 경로 (기본 <zip>.report.txt)')
    ap.add_argument('--check-source', action='store_true', help='번들 핵심 코드가 현재 저장소 소스와 일치하는지 SHA-256 검사')
    a = ap.parse_args()
    if ':' not in a.model:
        ap.error('--model 은 NS:TAG 형식이어야 합니다')
    ns, tag = a.model.split(':', 1)
    report_path = a.report or a.zip + '.report.txt'
    manifest_path = a.zip + '.sha256'

    need = list(FIXED_NEED) + repo_files()
    if not a.lite:
        need.append('JoGamDo/models/manifests/registry.ollama.ai/library/%s/%s' % (ns, tag))

    forbidden, stale, total, count, per_top, lines = [], [], 0, 0, {}, []
    with zipfile.ZipFile(a.zip) as z:
        infos = z.infolist()
        names = set(i.filename for i in infos)
        for i in infos:
            r = forbidden_reason(i.filename)
            if r:
                forbidden.append((i.filename, r))
            if i.filename.endswith('/'):
                continue
            count += 1
            total += i.file_size
            parts = i.filename.split('/')
            key = parts[1] if len(parts) > 2 and parts[0] == 'JoGamDo' else '(루트 파일)'
            per_top[key] = per_top.get(key, 0) + i.file_size
        missing = [n for n in need if n not in names]
        if not any(n.startswith(SHARP) and n.endswith('.node') for n in names):
            missing.append(SHARP + '*.node')
        if a.check_source:
            for src_path, zip_name in source_pairs():
                if zip_name not in names:
                    stale.append((zip_name, '번들에 없음'))
                    continue
                with open(src_path, 'rb') as sf:
                    src_h = sha256_nobom(sf.read())
                zip_h = sha256_nobom(z.read(zip_name))
                if src_h != zip_h:
                    stale.append((zip_name, '저장소 소스와 해시 불일치'))
        for i in sorted((i for i in infos if not i.filename.endswith('/')), key=lambda i: i.filename):
            with z.open(i) as fp:
                lines.append('%s  %s\n' % (sha256_stream(fp), i.filename))

    with open(a.zip, 'rb') as fp:
        zip_sha = sha256_stream(fp)
    ok = not missing and not forbidden and not stale
    rep = ['조감도 번들 검사 보고서',
           '검사 시각: %s' % datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
           '압축 파일: %s' % os.path.basename(a.zip),
           '압축 파일 크기: %d 바이트' % os.path.getsize(a.zip),
           '압축 파일 sha256: %s' % zip_sha,
           '모드: %s' % ('경량(모델 제외)' if a.lite else '풀(모델 %s:%s)' % (ns, tag)),
           '파일 수: %d개' % count,
           '압축 해제 시 전체 크기: %d 바이트' % total,
           '', '[최상위 폴더별 크기]']
    for k in sorted(per_top):
        rep.append('  %s: %d 바이트' % (k, per_top[k]))
    rep += ['', '[필수 항목]', '  OK' if not missing else '  누락 %d건:' % len(missing)]
    rep += ['    - ' + m for m in missing]
    rep += ['', '[금지 항목]', '  없음' if not forbidden else '  발견 %d건:' % len(forbidden)]
    rep += ['    - %s (%s)' % f for f in forbidden]
    if a.check_source:
        rep += ['', '[소스 일치]', '  OK' if not stale else '  불일치 %d건:' % len(stale)]
        rep += ['    - %s (%s)' % s for s in stale]
    rep += ['', '판정: 통과' if ok else '판정: 실패']
    with open(report_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(rep) + '\n')
    with open(manifest_path, 'w', encoding='utf-8') as f:
        f.writelines(lines)
    print('보고서:', report_path)
    print('판정: 통과' if ok else '판정: 실패')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
