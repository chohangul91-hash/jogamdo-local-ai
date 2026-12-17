#!/usr/bin/env python3
"""2026-12-17 리뷰(87d7ad0) 결함 R01~R07 및 변이 M2·M3·M7 영구 회귀 시험 (모델 없이 실행).
사용법: python3 scripts/test_review_20261217.py [저장소 경로]
"""
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
if len(sys.argv) > 1:
    sys.argv = [sys.argv[0]] + sys.argv[2:]

SERVER_DIR = os.path.join(ROOT, 'server')
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)


def read_text(rel_path):
    with open(os.path.join(ROOT, rel_path), encoding='utf-8-sig') as f:
        return f.read()


def run_node_js(snippet, clean_node_options=False):
    env = dict(os.environ, PATH='/usr/local/bin:/opt/homebrew/bin:' + os.environ.get('PATH', ''))
    if clean_node_options:
        env.pop('NODE_OPTIONS', None)
    r = subprocess.run(['node', '-e', snippet], cwd=ROOT, env=env, capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        raise RuntimeError(f'node error ({r.returncode}): {r.stderr.strip() or r.stdout.strip()}')
    return json.loads(r.stdout.strip())


class TestReview20261217(unittest.TestCase):
    def test_r01_unsupported_admissions_no_cross_issue_or_stated_waiver(self):
        """R01: 타 쟁점 사소 인정이나 중립 진술 배경 2-gram으로 미언급 중대 비위 허위 인정이 면제되면 안 된다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const srcA = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 회의에 참석한 사실이 있습니까?\n답. 네, 맞습니다. 회의에는 참석했습니다.\n' +
  '문. 폭언을 한 사실이 있습니까?\n답. 전혀 그런 적 없습니다.' }];
const srcB = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 당시 회의실 상황을 말씀해 주세요.\n답. 저는 회의실에서 일정 보고만 받았습니다.' }];
const srcC = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 신고인을 밀쳤습니까?\n답. 네, 밀쳤습니다.\n문. 서류를 던졌습니까?\n답. 책상 위로 던진 것은 사실입니다.' }];
console.log(JSON.stringify({
  crossIssue: ctx.unsupportedAdmissions('피신고인은 신고인에게 폭행을 가한 사실을 인정하였다.', srcA),
  statedWaiver: ctx.unsupportedAdmissions('피신고인은 회의실에서 신고인을 폭행한 사실을 시인하였다.', srcB),
  statedCard: ctx.unsupportedAdmissions('피신고인은 회의실에서 법인카드를 사적으로 유용한 사실을 시인하였다.', srcB),
  genuinePush: ctx.unsupportedAdmissions('피신고인은 신고인을 밀친 사실을 인정하였다.', srcC),
  genuineThrow: ctx.unsupportedAdmissions('피신고인은 서류를 던진 사실을 시인하였다.', srcC),
}));
""")
        self.assertTrue(res['crossIssue'], '타 쟁점 사소 인정이 있다고 미언급 폭행 허위 인정이 통과됨')
        self.assertTrue(res['statedWaiver'], '중립 진술(회의실) 2-gram 겹침으로 폭행 허위 인정이 통과됨')
        self.assertTrue(res['statedCard'], '중립 진술(회의실) 2-gram 겹침으로 법인카드 유용 허위 인정이 통과됨')
        self.assertEqual(res['genuinePush'], [], '실제 인정(밀쳤습니다→밀친)이 오차단됨')
        self.assertEqual(res['genuineThrow'], [], '실제 인정(던진 것은 사실입니다→던진)이 오차단됨')

    def test_r02_verify_regs_modifier_annex_blocking_and_multi_reg_m3_m7(self):
        """R02 + M3 + M7: 수식어 연쇄 별표 차단, 외부법 '같은 법' 분리, 다중 규정 명시/단독 [WARN] 경계."""
        import regs, skills

        reg1_txt = (
            '제1조(목적) 목적 규정이다.\n'
            '제5조(징계사유) ① 임직원은 품위를 유지하여야 한다.\n'
            '[별표 1] 징계양정기준\n1. 일반기준: 감봉 이상\n'
        )
        reg2_txt = '제1조(목적) 감사절차 규정이다.\n제10조(통보) 결과를 통보한다.\n'
        orig_dir, orig_idx = regs.DIR, regs.INDEX
        try:
            with tempfile.TemporaryDirectory() as td:
                regs.DIR = td
                regs.INDEX = os.path.join(td, 'index.json')
                regs.add('가상복무규정', '2025-01-01', '가상복무규정.txt', reg1_txt)
                regs.add('가상감사규정', '2025-01-01', '가상감사규정.txt', reg2_txt)
                all_regs = []
                for r in regs.regs_list():
                    with open(os.path.join(td, r['id'] + '.json'), encoding='utf-8') as f:
                        all_regs.append({'name': r['name'], 'articles': json.load(f)})

                # 1) 수식어 낀 연쇄 별표('제5조 제1항에 따른 별표 9') → regs.verify 가 found=False 로 판정
                rv = regs.verify('「가상복무규정」 제5조 제1항에 따른 별표 9의 기준을 적용한다.')
                self.assertTrue(
                    any('별표' in (c.get('raw') or '') and c.get('found') is False for c in rv),
                    f'없는 별표 9가 regs.verify 에서 미판정됨: {rv}',
                )
                # 외부 법령 수식어 연쇄 별표는 과잉 차단하지 않아야 함
                rv_ext = regs.verify('「근로기준법」 제5조 제1항에 따른 별표 9를 참고한다.')
                self.assertFalse(any(c.get('found') is False for c in rv_ext), rv_ext)

                # 2) web/app.js 는 /api/skills/verify-regs 의 [WARN] 만 bIssues 에 승격하고 [CHECK] 는 notes 유지
                app_js = read_text('web/app.js')
                vr_block = re.search(r"/api/skills/verify-regs[\s\S]{0,900}", app_js)
                self.assertIsNotNone(vr_block)
                self.assertIn('[WARN]', vr_block.group(0))
                self.assertIn('bIssues.push', vr_block.group(0))

                # 3) M7 양방향 경계: 명시 다중 인용은 [WARN] 유지, 규정명 없는 단독 인용은 ok_elsewhere 로 오경고 억제
                sv_explicit = skills.verify_regs('「가상복무규정」 제5조 및 「가상감사규정」 제5조에 따라 처리한다.', all_regs)
                self.assertTrue(
                    any('가상감사규정' in p and '제5조' in p for p in sv_explicit.get('problems', [])),
                    f'명시 인용된 가상감사규정 제5조 [WARN] 누락: {sv_explicit}',
                )
                sv_bare = skills.verify_regs('제5조에 따라 처리한다.', all_regs)
                self.assertFalse(
                    any('가상감사규정' in p and '제5조' in p for p in sv_bare.get('problems', [])),
                    f'단독 인용 제5조에 대해 가상감사규정 오경고 발생: {sv_bare}',
                )

                # 4) M3 경계: 등록 규정 뒤 외부 법령 '같은 법 별표 9' 는 외부 법령 유지, '같은 규정 별표 9' 는 등록 규정 바인딩
                sv_same_law = skills.verify_regs('가상복무규정 제5조 및 근로기준법 제76조의2, 같은 법 별표 9를 참고한다.', all_regs)
                self.assertFalse(any('별표 9' in p for p in sv_same_law.get('problems', [])), sv_same_law)
                sv_same_reg = skills.verify_regs('가상복무규정 제5조 및 근로기준법 제76조의2를 검토하고 같은 규정 별표 9를 적용한다.', all_regs)
                self.assertTrue(any('가상복무규정' in p and '별표 9' in p for p in sv_same_reg.get('problems', [])), sv_same_reg)
        finally:
            regs.DIR, regs.INDEX = orig_dir, orig_idx

    def test_r03_concessive_admit_re_and_non_assertive_boundary(self):
        """R03: 양보절 종결 뒤 허위 인정·보조사·실토·부인치·인정할 수밖에 없 탐지 및 비단정 과탐 방지."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const src = [{ name: '피신고인_문답조서.txt', role: '피신고인', text: '문. 폭언을 한 사실이 있습니까?\n답. 전혀 그런 적 없습니다. 부인합니다.' }];
const mustCatch = [
  '설령 당시 언성이 높아졌어도, 피신고인은 폭언 사실을 인정하였다.',
  '가령 일부 다툼이 있음에도, 피신고인은 폭언 사실을 인정하였다.',
  '설령 오해가 있었을지언정, 피신고인은 폭언 사실을 인정하였다.',
  '피신고인은 폭언 사실을 부인하지는 않았다.',
  '피신고인은 폭언 사실을 다투지는 않았다.',
  '피신고인은 폭언 사실에 이의 제기하지는 않았다.',
  '피신고인은 폭언 사실을 부인치 않았다.',
  '피신고인은 폭언 사실을 실토하였다.',
  '피신고인은 폭언 사실을 인정할 수밖에 없었다.',
];
const mustPass = [
  '설령 피신고인이 폭언 사실을 인정하였다 하더라도 절차상 하자가 있다.',
  '피신고인은 폭언 사실을 인정하지 않았다.',
  '피신고인은 폭언 사실을 인정하였다고 평가하기 어렵다.',
  '피신고인은 폭언 사실을 인정하였을 리 없다.',
  '피신고인은 폭언 사실을 인정하였다는 증거가 없다.',
];
console.log(JSON.stringify({
  missed: mustCatch.filter(s => ctx.unsupportedAdmissions(s, src).length === 0),
  falseBlocked: mustPass.filter(s => ctx.unsupportedAdmissions(s, src).length > 0),
}));
""")
        self.assertEqual(res['missed'], [], f'허위 인정 변형 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'비단정/가정 문장 과탐: {res["falseBlocked"]}')

    def test_r04_party_role_names_no_noun_pollution_and_m2_guard(self):
        """R04 + M2: 2음절·3음절 성씨시작·괄호 일반 명사 오염 차단 및 실제 인명 추출 유지."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const src = [
  { name: '신고서.txt', role: '신고인', text:
    '신고인 성명: 김가을\n피신고인 성명: 박겨울\n' +
    '피신고인(상대방) 및 신고인: 본인 관련 사항\n' +
    '피신고인 폭언이 반복되었고 피신고인 지시가 부당하여 신고인 피해가 컸습니다. 피신고인 욕설이 녹음되었습니다.\n' +
    '피신고인 성희롱이 문제되었고 피신고인 변호인이 의견서를 냈으며 신고인 진술서가 접수되었습니다.' },
  { name: '피신고인_문답조서.txt', role: '피신고인', text:
    '신고인 가명갑 주임은 문답에서 피신고인(가명을 과장)과 대질하였다.\n문. 폭언을 했나요?\n답. 그런 적 없습니다.' }
];
const m = ctx.partyRoleNames(src);
console.log(JSON.stringify({
  names: [...m.entries()],
  speakerOfNoun: ctx.quoteSpeaker('사건 당시 폭언은 ', '', { sources: src }),
}));
""")
        got = dict(res['names'])
        polluted = [k for k in ('폭언', '욕설', '지시', '피해', '성희롱', '변호인', '진술서', '상대방', '본인') if k in got]
        self.assertEqual(polluted, [], f'일반 명사가 인명으로 오염 등록됨: {got}')
        self.assertEqual(res['speakerOfNoun'], '', f'일반 명사가 화자로 오인됨: {res["speakerOfNoun"]}')
        self.assertEqual(got.get('김가을'), '신고인')
        self.assertEqual(got.get('박겨울'), '피신고인')
        self.assertEqual(got.get('가명갑'), '신고인')
        self.assertEqual(got.get('가명을'), '피신고인')

    def test_r05_offline_guard_dns_and_dgram_coverage(self):
        """R05: Python·Node 오프라인 가드가 DNS 보조 API·Resolver·dgram.connect 까지 차단해야 한다."""
        import offline_guard
        offline_guard.install()

        for fn_name, call in (
            ('socket.gethostbyname', lambda: socket.gethostbyname('example.com')),
            ('socket.gethostbyname_ex', lambda: socket.gethostbyname_ex('example.com')),
            ('socket.gethostbyaddr', lambda: socket.gethostbyaddr('8.8.8.8')),
            ('socket.getnameinfo', lambda: socket.getnameinfo(('8.8.8.8', 53), 0)),
        ):
            with self.assertRaises(PermissionError, msg=f'{fn_name} 외부 조회 미차단'):
                call()

        node_check = run_node_js(r"""
const dns = require('dns'), dgram = require('dgram');
const before = {
  resolveTxt: dns.resolveTxt,
  resolveMx: dns.resolveMx,
  lookupService: dns.lookupService,
  promisesResolveTxt: dns.promises.resolveTxt,
  resolverResolve4: dns.Resolver.prototype.resolve4,
  promisesResolverResolve4: dns.promises.Resolver.prototype.resolve4,
  dgramConnect: dgram.Socket.prototype.connect,
};
require('./server/node_offline_guard.cjs');
const unwrapped = [];
if (dns.resolveTxt === before.resolveTxt) unwrapped.push('dns.resolveTxt');
if (dns.resolveMx === before.resolveMx) unwrapped.push('dns.resolveMx');
if (dns.lookupService === before.lookupService) unwrapped.push('dns.lookupService');
if (dns.promises.resolveTxt === before.promisesResolveTxt) unwrapped.push('dns.promises.resolveTxt');
if (dns.Resolver.prototype.resolve4 === before.resolverResolve4) unwrapped.push('dns.Resolver.prototype.resolve4');
if (dns.promises.Resolver.prototype.resolve4 === before.promisesResolverResolve4) unwrapped.push('dns.promises.Resolver.prototype.resolve4');
if (dgram.Socket.prototype.connect === before.dgramConnect) unwrapped.push('dgram.Socket.prototype.connect');
const codes = {};
for (const [k, fn] of [
  ['dns.resolveTxt', () => dns.resolveTxt('example.com', () => {})],
  ['dns.resolveMx', () => dns.resolveMx('example.com', () => {})],
  ['dns.lookupService', () => dns.lookupService('8.8.8.8', 53, () => {})],
  ['dns.promises.resolveTxt', () => dns.promises.resolveTxt('example.com')],
  ['dns.Resolver.resolve4', () => new dns.Resolver().resolve4('example.com', () => {})],
  ['dns.promises.Resolver.resolve4', () => new dns.promises.Resolver().resolve4('example.com')],
  ['dgram.connect', () => { const s = dgram.createSocket('udp4'); try { s.connect(53, '8.8.8.8'); } finally { s.close(); } }],
]) {
  try { fn(); codes[k] = 'ALLOWED'; } catch (e) { codes[k] = e.code || String(e); }
}
console.log(JSON.stringify({ unwrapped, codes }));
""", clean_node_options=True)
        self.assertEqual(node_check['unwrapped'], [], f'미래핑 Node API: {node_check["unwrapped"]}')
        for k, code in node_check['codes'].items():
            self.assertEqual(code, 'EOFFLINE', f'{k} 외부 호출 미차단: {code}')

    def test_r06_win_check_ps1_session_token_and_bom(self):
        """R06: win/check.ps1 이 UTF-8 BOM을 유지하고 세션 토큰을 메타 태그에서 읽어 /api/config 에 전달해야 한다."""
        ps1_path = os.path.join(ROOT, 'win/check.ps1')
        with open(ps1_path, 'rb') as f:
            self.assertEqual(f.read(3), b'\xef\xbb\xbf', 'win/check.ps1 UTF-8 BOM 누락')
        ps1 = read_text('win/check.ps1')
        self.assertNotIn("'X-Local-AI' = '1'", ps1)
        self.assertNotIn('"X-Local-AI" = "1"', ps1)
        self.assertIn('local-ai-token', ps1)
        self.assertIn('/api/config', ps1)

    def test_r07_refine_attach_chat_and_role_select_normalization(self):
        """R07: rfAttachChat 의 role 은 유효한 한국어 역할이어야 하며 makeRoleSelect/renderPending 이 비정상 role 을 정규화해야 한다."""
        app_js = read_text('web/app.js')
        m = re.search(r"\$\('rfAttachChat'\)\.onclick\s*=\s*async[\s\S]{0,600}pending\.push\(\{([^}]+)\}\)", app_js)
        self.assertIsNotNone(m, 'rfAttachChat pending.push 코드 누락')
        role_m = re.search(r"role\s*:\s*['\"]([^'\"]+)['\"]", m.group(1))
        self.assertIsNotNone(role_m, 'rfAttachChat role 속성 누락')
        self.assertIn(role_m.group(1), {'신고인', '피신고인', '참고인', '기관 회신', '규정', '기타', '모름'})
        # makeRoleSelect 방어 정규화 확인
        ms = re.search(r"function makeRoleSelect\(role, onChange\)\s*\{[\s\S]{0,450}", app_js)
        self.assertIsNotNone(ms)
        self.assertIn("roles.includes(role)", ms.group(0))


if __name__ == '__main__':
    unittest.main(verbosity=2)
