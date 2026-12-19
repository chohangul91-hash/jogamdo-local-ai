"""check_bundle.py 시험: 작은 가짜 zip 으로 필수/금지 규칙과 보고서·해시 목록을 확인한다."""
import glob
import hashlib
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CHECK = os.path.join(HERE, 'check_bundle.py')
MODEL = 'JoGamDo/models/manifests/registry.ollama.ai/library/gemma4/12b-it-qat'
SHARP = 'JoGamDo/mcp/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node'


def required(lite=False):
    names = ['JoGamDo/data/mcp.json', 'JoGamDo/mcp/node_modules/kordoc/dist/cli.js',
             'JoGamDo/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js',
             'JoGamDo/python/python.exe', 'JoGamDo/node/node.exe', 'JoGamDo/ollama/ollama.exe',
             'JoGamDo/server/node_offline_guard.cjs', 'JoGamDo/firewall.ps1',
             'JoGamDo/samples/가상_진술조서.pdf', SHARP,
             'JoGamDo/vendor/kr-investigator-skills/SHA256SUMS',
             'JoGamDo/vendor/kr-investigator-skills/VERSION']
    for pat in ('server/*.py', 'web/*.html', 'web/*.js'):
        names += ['JoGamDo/' + os.path.relpath(p, ROOT).replace(os.sep, '/')
                  for p in glob.glob(os.path.join(ROOT, pat))]
    if not lite:
        names.append(MODEL)
    return names


class BundleCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.zip = os.path.join(self.tmp.name, 't.zip')

    def tearDown(self):
        self.tmp.cleanup()

    def make(self, names, extra=()):
        with zipfile.ZipFile(self.zip, 'w') as z:
            for n in list(names) + list(extra):
                z.writestr(n, 'x:' + n)
            z.writestr(zipfile.ZipInfo('JoGamDo/data/'), '')

    def run_check(self, *args):
        p = subprocess.run([sys.executable, '-I', '-X', 'utf8', '-B', CHECK, self.zip, *args],
                           capture_output=True, text=True, encoding='utf-8', errors='replace', cwd=self.tmp.name)
        with open(self.zip + '.report.txt', encoding='utf-8') as f:
            return p.returncode, f.read()

    def test_pass(self):
        self.make(required())
        rc, rep = self.run_check()
        self.assertEqual(rc, 0, rep)
        self.assertIn('판정: 통과', rep)

    def test_missing_node_exe(self):
        self.make([n for n in required() if not n.endswith('node.exe')])
        rc, rep = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn('JoGamDo/node/node.exe', rep)
        self.assertIn('판정: 실패', rep)

    def test_state_json_forbidden(self):
        self.make(required(), ['JoGamDo/data/state.json'])
        rc, rep = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn('JoGamDo/data/state.json', rep)
        self.assertIn('판정: 실패', rep)

    def test_darwin_sharp_forbidden(self):
        self.make(required(), ['JoGamDo/mcp/node_modules/@img/sharp-darwin-arm64/lib/sharp-darwin-arm64.node'])
        rc, _ = self.run_check()
        self.assertEqual(rc, 1)

    def test_other_forbidden(self):
        for bad in ('JoGamDo/logs/a.log', 'JoGamDo/server/__pycache__/a.pyc', 'JoGamDo/web/.DS_Store',
                    'JoGamDo/review/x.md', 'JoGamDo/outputs/o.txt', 'JoGamDo/a/state.json'):
            self.make(required(), [bad])
            rc, _ = self.run_check()
            self.assertEqual(rc, 1, bad)

    def test_lite_does_not_need_model(self):
        self.make(required(lite=True))
        rc, _ = self.run_check('--lite')
        self.assertEqual(rc, 0)
        rc, rep = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn('gemma4/12b-it-qat', rep)
        rc, _ = self.run_check('--model', 'gemma4:12b-it-qat')
        self.assertEqual(rc, 1)

    def test_manifest_matches_sha256(self):
        self.make(required())
        self.run_check()
        with open(self.zip + '.sha256', encoding='utf-8') as f:
            lines = f.read().splitlines()
        paths = [l.split('  ', 1)[1] for l in lines]
        self.assertEqual(paths, sorted(paths))
        with zipfile.ZipFile(self.zip) as z:
            for l in lines:
                h, p = l.split('  ', 1)
                self.assertEqual(h, hashlib.sha256(z.read(p)).hexdigest())
            self.assertEqual(len(lines), len([n for n in z.namelist() if not n.endswith('/')]))

    def make_with_real_sources(self, lite=False, tamper=None):
        import check_bundle
        src_map = {zip_name: src_path for src_path, zip_name in check_bundle.source_pairs()}
        names = set(required(lite=lite)) | set(src_map.keys())
        with zipfile.ZipFile(self.zip, 'w') as z:
            for n in sorted(names):
                if n in src_map:
                    with open(src_map[n], 'rb') as sf:
                        raw = sf.read()
                    if tamper and n == tamper:
                        raw = raw + b'\n# stale\n'
                    # PowerShell 및 사용 안내.txt UTF-8 BOM 추가 시에도 본문 일치로 통과해야 한다
                    if (n.endswith('.ps1') or n.endswith('사용 안내.txt')) and not raw.startswith(b'\xef\xbb\xbf'):
                        raw = b'\xef\xbb\xbf' + raw
                    z.writestr(n, raw)
                else:
                    z.writestr(n, 'x:' + n)
            z.writestr(zipfile.ZipInfo('JoGamDo/data/'), '')

    def test_check_source_passes_when_matching(self):
        sys.path.insert(0, HERE)
        self.make_with_real_sources(lite=True)
        rc, rep = self.run_check('--lite', '--check-source')
        self.assertEqual(rc, 0, rep)
        self.assertIn('[소스 일치]\n  OK', rep)

    def test_check_source_fails_when_stale(self):
        sys.path.insert(0, HERE)
        self.make_with_real_sources(lite=True, tamper='JoGamDo/web/checks.js')
        rc, rep = self.run_check('--lite', '--check-source')
        self.assertEqual(rc, 1, rep)
        self.assertIn('[소스 일치]', rep)
        self.assertIn('JoGamDo/web/checks.js', rep)
        self.assertIn('판정: 실패', rep)

    def test_check_source_covers_vendor_templates_and_bat(self):
        sys.path.insert(0, HERE)
        for target in (
            'JoGamDo/vendor/kr-investigator-skills/VERSION',
            'JoGamDo/templates/report.hwpx',
            'JoGamDo/로컬AI 켜기.bat',
            'JoGamDo/config/agency.json',
            'JoGamDo/mcp/package.json',
            'JoGamDo/mcp/package-lock.json',
            'JoGamDo/사용 안내.txt',
        ):
            self.make_with_real_sources(lite=True, tamper=target)
            rc, rep = self.run_check('--lite', '--check-source')
            self.assertEqual(rc, 1, f'{target}: {rep}')
            self.assertIn(target, rep)

    def test_firewall_discovers_nested_runtime_exes(self):
        with open(os.path.join(ROOT, 'win', 'firewall.ps1'), encoding='utf-8-sig') as f:
            ps = f.read()
        self.assertIn('Get-TargetPrograms', ps)
        self.assertIn("Filter '*.exe' -Recurse", ps)
        for d in ('python', 'node', 'ollama', 'llama'):
            self.assertIn(f"'{d}'", ps)



LOCKCHECK = os.path.join(HERE, 'check_lockfile.py')
REG = 'https://registry.npmjs.org/'


class LockfileCheck(unittest.TestCase):
    """공급망: node_modules 가 잠금 파일과 정확히 같아야 한다(오프라인 검사)."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='jogamdo-lock-')
        self.addCleanup(lambda: __import__('shutil').rmtree(self.tmp, ignore_errors=True))
        self.pkg = {'name': 'mcp', 'dependencies': {'kordoc': '^1.0.0'}}
        self.lock = {'lockfileVersion': 3, 'packages': {
            '': {'name': 'mcp', 'dependencies': {'kordoc': '^1.0.0'}},
            'node_modules/kordoc': {'version': '1.0.1', 'resolved': REG + 'kordoc/-/kordoc-1.0.1.tgz', 'integrity': 'sha512-AAA'},
            'node_modules/@img/sharp-win32-x64': {'version': '0.3.0', 'resolved': REG + 'x.tgz', 'integrity': 'sha512-BBB', 'optional': True},
        }}
        self.installed = {'node_modules/kordoc': '1.0.1'}

    def run_check(self):
        import json
        with open(os.path.join(self.tmp, 'package.json'), 'w', encoding='utf-8') as f:
            json.dump(self.pkg, f)
        with open(os.path.join(self.tmp, 'package-lock.json'), 'w', encoding='utf-8') as f:
            json.dump(self.lock, f)
        for key, ver in self.installed.items():
            d = os.path.join(self.tmp, *key.split('/'))
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, 'package.json'), 'w', encoding='utf-8') as f:
                json.dump({'version': ver}, f)
        return subprocess.run([sys.executable, '-I', '-X', 'utf8', '-B', LOCKCHECK, self.tmp], capture_output=True, text=True, encoding='utf-8', errors='replace')

    def test_match_passes_and_optional_other_os_skipped(self):
        r = self.run_check()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('일치', r.stdout)

    def test_version_mismatch_fails(self):
        self.installed['node_modules/kordoc'] = '1.0.0'
        r = self.run_check()
        self.assertEqual(r.returncode, 1)
        self.assertIn('버전 다름', r.stderr)

    def test_extraneous_fails(self):
        self.installed['node_modules/evil'] = '9.9.9'
        r = self.run_check()
        self.assertEqual(r.returncode, 1)
        self.assertIn('extraneous', r.stderr)

    def test_missing_required_fails(self):
        self.installed = {}
        r = self.run_check()
        self.assertEqual(r.returncode, 1)
        self.assertIn('설치 안 됨', r.stderr)

    def test_non_registry_source_fails(self):
        self.lock['packages']['node_modules/kordoc']['resolved'] = 'git+https://example.invalid/kordoc.git'
        r = self.run_check()
        self.assertEqual(r.returncode, 1)
        self.assertIn('공식 저장소가 아닌', r.stderr)

    def test_stale_lockfile_fails(self):
        self.pkg['dependencies']['other'] = '^2.0.0'
        r = self.run_check()
        self.assertEqual(r.returncode, 1)
        self.assertIn('잠금 파일과 다름', r.stderr)

if __name__ == '__main__':
    unittest.main()
