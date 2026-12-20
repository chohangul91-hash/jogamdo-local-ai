#!/usr/bin/env python3
"""공급망 점검: node_modules 가 package-lock.json 과 정확히 같은지 오프라인으로 확인한다(npm·인터넷 불필요).

확인하는 것
  1. package.json 의 의존성 선언이 잠금 파일(packages[""])과 같다(잠금 파일이 낡지 않음)
  2. 잠금 파일의 모든 패키지가 같은 버전으로 설치돼 있다(다른 OS용 선택 패키지·개발용은 없어도 됨)
  3. 잠금 파일에 없는 패키지(extraneous)가 설치돼 있지 않다
  4. 모든 패키지가 npm 공식 저장소에서 받은 것이고 무결성 해시(integrity)가 있다(git·로컬 파일·다른 주소 금지)

사용법: python3 -I -B scripts/check_lockfile.py <package.json 이 있는 폴더(예: mcp)>
종료 코드: 통과 0, 실패 1. 고치는 법: cd mcp && rm -rf node_modules && npm ci --ignore-scripts
"""
import json
import os
import sys

REGISTRY = 'https://registry.npmjs.org/'


def installed_packages(base):
    """node_modules 아래 설치된 패키지 경로(잠금 파일 키 모양: node_modules/a/node_modules/@s/b)."""
    out = {}
    stack = [os.path.join(base, 'node_modules')]
    while stack:
        nm = stack.pop()
        if not os.path.isdir(nm):
            continue
        for name in sorted(os.listdir(nm)):
            if name.startswith('.'):
                continue  # .bin, .package-lock.json
            full = os.path.join(nm, name)
            cands = [os.path.join(full, s) for s in sorted(os.listdir(full))] if name.startswith('@') and os.path.isdir(full) else [full]
            for pkg in cands:
                pj = os.path.join(pkg, 'package.json')
                if os.path.isfile(pj):
                    key = os.path.relpath(pkg, base).replace(os.sep, '/')
                    try:
                        out[key] = json.load(open(pj, encoding='utf-8')).get('version')
                    except ValueError:
                        out[key] = None
                stack.append(os.path.join(pkg, 'node_modules'))
    return out


def check(base):
    problems = []
    lock = json.load(open(os.path.join(base, 'package-lock.json'), encoding='utf-8'))
    pkg = json.load(open(os.path.join(base, 'package.json'), encoding='utf-8'))
    pk = lock.get('packages') or {}
    root = pk.get('', {})
    for field in ('dependencies', 'devDependencies', 'optionalDependencies'):
        if (pkg.get(field) or {}) != (root.get(field) or {}):
            problems.append('package.json 의 %s 가 잠금 파일과 다름(npm install 로 잠금 파일을 갱신해야 함)' % field)
    inst = installed_packages(base)
    skipped = 0
    for key, meta in pk.items():
        if not key:
            continue
        if meta.get('link'):
            problems.append('로컬 링크 패키지: %s' % key)
            continue
        resolved = meta.get('resolved', '')
        if not resolved.startswith(REGISTRY):
            problems.append('npm 공식 저장소가 아닌 곳에서 받음: %s (%s)' % (key, resolved or '주소 없음'))
        if not str(meta.get('integrity', '')).startswith('sha512-'):
            problems.append('무결성 해시(sha512) 없음: %s' % key)
        if key not in inst:
            if meta.get('optional') or meta.get('dev') or meta.get('devOptional'):
                skipped += 1
                continue
            problems.append('설치 안 됨: %s@%s' % (key, meta.get('version')))
        elif inst[key] != meta.get('version'):
            problems.append('버전 다름: %s 설치 %s / 잠금 %s' % (key, inst[key], meta.get('version')))
    extra = sorted(k for k in inst if k not in pk)
    for k in extra:
        problems.append('잠금 파일에 없는 패키지(extraneous): %s@%s' % (k, inst[k]))
    return problems, len(inst), skipped


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    base = os.path.abspath(sys.argv[1])
    problems, n, skipped = check(base)
    if problems:
        for p in problems[:30]:
            sys.stderr.write('  [실패] %s\n' % p)
        if len(problems) > 30:
            sys.stderr.write('  … 외 %d건\n' % (len(problems) - 30))
        try:
            shown = os.path.relpath(base)
        except ValueError:  # 윈도우에서 드라이브가 다르면 relpath 가 실패한다
            shown = base
        sys.stderr.write('  고치는 법: cd %s && rm -rf node_modules && npm ci --ignore-scripts\n' % shown)
        return 1
    print('  OK: %s/node_modules 가 잠금 파일과 일치(설치 %d개, 다른 OS용 선택 패키지 %d개 제외, 공식 저장소·sha512)' % (os.path.basename(base), n, skipped))
    return 0


if __name__ == '__main__':
    sys.exit(main())
