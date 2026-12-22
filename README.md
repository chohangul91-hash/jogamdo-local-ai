<p align="center">
  <img src="docs/banner.png" alt="조감도(JoGamDo) — 사건 기록이 PC 밖으로 나가지 않는 조사·감사 AI" width="100%">
</p>

# 조감도 (JoGamDo) — 조사·감사 도우미 오프라인 로컬 AI

**[Windows 경량 번들 내려받기(최신 릴리스)](https://github.com/chohangul91-hash/jogamdo-local-ai/releases/latest)** · [빠른 시작](#빠른-시작) · [기관 맞춤 설정](CUSTOMIZING.md)

100% 오프라인·로컬 환경에서 동작하는 **조사·감사·감찰 실무 보조 AI 워크스페이스**입니다.  
외부 서버나 클라우드로 사건 기록이 전혀 전송되지 않으며, 16GB RAM·GPU 없는 일반 업무용 Windows PC에서도 바로 실행할 수 있도록 저사양 튜닝과 휴대용 런타임 패키징을 기본으로 설계했습니다.

## 핵심 특징

- **완전 오프라인 & 다중 네트워크 차단**
  - Python 표준 라이브러리만 사용 (`pip install` 불필요), 프런트엔드는 순수 HTML/JS (빌드 단계 없음).
  - `server/offline_guard.py`가 서버 시작 시 파이썬 프로세스의 외부 소켓(TCP·UDP)·DNS·`urllib` 연결과 프록시 환경변수를 차단하고, 서버가 띄우는 Node 하위 프로세스(kordoc·MCP·스킬)에도 같은 잠금(`server/node_offline_guard.cjs`)을 주입해 로컬 루프백(`127.0.0.1`) 외 통신을 막습니다.
  - 코드 잠금이 닿지 않는 Ollama·PowerShell 같은 프로그램까지 막으려면 Windows에서 `폐쇄망 잠금 켜기.bat`(관리자 권한)으로 번들 안 프로그램의 외부 연결을 Windows 방화벽에서 차단합니다. 경량(Lite) 번들은 첫 실행 때 모델을 온라인에서 받으므로 모델을 받은 뒤 켭니다.
  - 모든 HTTP 응답에 `Content-Security-Policy`·`X-Frame-Options`·`Referrer-Policy` 헤더를 적용해 브라우저 단계의 외부 전송도 차단합니다.
- **저사양 CPU PC 자동 최적화**
  - `gemma4:12b-it-qat` 기준 16GB RAM CPU 전용 PC에서 스왑·멈춤을 막도록 `OLLAMA_KV_CACHE_TYPE=q8_0`, 물리 코어 자동 감지, 여유 RAM 기반 컨텍스트 자동 조정(`32768` → `24576`)을 내장했습니다.
  - 선택형 `llama-server` N-gram 추측 디코딩 가속(`LOCAL_AI_ENGINE=llamacpp`)을 지원합니다.
- **조사·감사 실무 파이프라인 & 기관 양식 HWPX 자동 작성**
  - ① 신고서 분석 → ② 신고인 문답조서 → ③ 피신고인 문답조서(서면조사 포함) → ④ 조사결과보고서(쟁점별 대조표·체크포인트·조사기록목록·각주 자동 삽입) → ⑤ 결정 이유서(신고인/피신고인용) → 사전조사 결과보고서(각하·취하 종결) → 사건기록 표지·목록 일괄 생성.
  - **기관 양식 보관함**: 웹 화면에서 소속 기관의 `.hwpx`·`.hwp` 빈 서식을 올리면 표·본문 삽입 위치를 자동 인식해 원본 서식 그대로 채워 출력합니다. 기본 9종 범용 양식(`templates/*.hwpx`)은 `scripts/generate_templates.py`로 재생성할 수 있습니다.
- **조사실: 문답을 적는 동안 기록과 실시간 대조**
  - 왼쪽 메뉴의 `조사실 · 실시간 대조`에서 기록을 넣고 문답을 적으면, 답변이 참고인 진술·기관 회신·증빙이나 그 사람이 전에 한 말과 어긋날 때 그 기록 문장이 옆에 바로 뜹니다. 녹음과 음성 인식은 쓰지 않습니다.
  - AI에게 글을 쓰게 하지 않습니다. 어긋나는지는 한 글자로, 어느 문장인지는 번호로만 받고 화면에는 원문 문장을 그대로 보여 줍니다. 기록에 없는 금액과 날짜는 코드가 따로 찾아 알립니다.
  - 확실하지 않은 것은 경고 대신 `함께 볼 기록`으로 보여 줍니다. 표시가 없다고 답변이 사실이라는 뜻은 아니며, 판단은 조사관이 합니다.
  - 적은 문답은 바로 저장되고, 닫으면 문답조서로 정리되어 한글(.hwpx) 저장과 조사결과보고서 작성으로 이어집니다.
  - 12b 이상 모델을 권합니다. `gemma4:e4b`는 시험에서 어긋남을 자주 잘못 판단했습니다. GPU 없는 업무용 PC의 속도는 아직 재지 않았습니다.
- **골라서 쓰기: 분석 결과에서 넣을 것만 체크해 보고서로**
  - 조사결과보고서가 대조표까지 쓰고 멈추면 `넣을 내용 골라서 쓰기`를 누르세요. 넣을 줄을 체크하고, 없는 내용과 결론 이유는 대충 적고, 결론 방향을 고르면 그것만으로 보고서를 마무리합니다. 끝까지 자동으로 쓰는 방식도 그대로 있습니다.
  - 확인된 사실만 미리 체크합니다. 목록에서 빠진 신고 내용, 한 번도 근거로 쓰이지 않은 자료, 넣지 않은 것의 수를 알려 줍니다.
  - 체크한 줄은 AI가 문장으로 옮깁니다. 줄과 어긋나 보이거나 ⚠가 붙은 줄은 원문 인용으로만 씁니다. 결론 방향 문장은 고른 그대로 들어갑니다.
  - 참고인의 말은 이름을 붙여 진술로 씁니다. 참고인의 말뿐인 일은 "확인된다"로 쓰지 않고, 피신고인이 부인하면 미리 체크하지도 않습니다.
- **보고서 초안 다듬기: 대충 적은 초안을 보고서 문장으로**
  - 왼쪽 메뉴의 `보고서 초안 다듬기`에서 장마다 대충 적으면 AI가 말투와 오탈자를 고칩니다. 내용은 사람이 정하고, 모르는 것은 채우지 않습니다. 가벼운 모델(`gemma4:e4b`)을 따로 고를 수 있습니다.
  - 초안과 고친 글을 나란히 보여 주고, 빠진 숫자·초안에 없던 낱말·뜻이 달라 보이는 곳을 표시합니다. 표시가 없어도 뜻이 바뀐 곳이 있을 수 있으니 읽어 보고 눌러서 고치세요.
  - 닫으면 보고서로 정리되어 한글(.hwpx)로 저장됩니다. 문장 끝의 `[자료 이름]`은 각주가 됩니다.
- **환각·오류 방지 자동 검증 (조사·감사 가드레일)**
  - 동봉 스킬(`vendor/kr-investigator-skills`)과 연동해 문장 색인(`[S001]`) 근거 추적, 문답조서 문항 점검(`/api/skills/lint-qa`), 인용 조문 실존 검증(`/api/skills/verify-regs`), 인물·역할 혼동 및 미확인 수치 경고를 UI에서 바로 확인합니다.
  - 첨부한 자료와 프로젝트 폴더의 파일, 도구가 읽어 온 글은 모두 투입 전 점검(`preflight.mjs` + `server/skills.py`)을 거칩니다. 원본에 근거 번호(`[S001]`)가 이미 든 자료는 넣지 않고, AI 지시문으로 의심되는 줄이 있으면 그 줄을 보여 주고 사람이 확인해야 모델에 들어갑니다(원문 글자는 바꾸지 않음). 폴더 파일은 한 번 답하면 내용이 바뀔 때까지 다시 묻지 않습니다.
  - 원문 대조에서 찾지 못한 값(이름·날짜·시각·금액·횟수·인원·비율·조항(규정 이름과 항·호·목))이나 근거·진술 주체 불일치가 있으면 본문에 밑줄로 표시합니다. 밑줄을 누르면 이유와 원문에서 가장 가까운 대목이 함께 열리고, 그 자리에서 고칠 수 있습니다. `✎ 고치기`로 글 전체를 고칠 수도 있습니다. 고친 글은 처음 쓸 때와 같은 검사로 다시 대조하며, 화면 글과 한글 파일에 들어갈 글이 함께 바뀝니다. AI가 처음 쓴 글로 되돌릴 수 있습니다.
  - 표시가 남아 있어도 한글(.hwpx) 저장·복사·다음 업무 이어가기는 막지 않습니다. 혼자 쓰는 앱이라 승인 단추, 확인자 이름, 확인 기록 파일은 두지 않습니다. 저장하기 전에 밑줄 친 곳을 원문과 맞춰 보세요.
  - 이어서 묻는 질문은 기록이 기억 한도 안이면 원문을 통째로, 넘으면 질문마다 기록 전체에서 가까운 대목을 다시 찾아 읽고 답합니다. 한 파일에서 읽는 글자는 100만 자까지이고, 넘으면 읽지 못한 분량을 첨부 칩과 결과 메모에 알립니다.
  - 원문에 없는 따온 말(큰따옴표·작은따옴표)과 근거로 단 문장과 했다·안 했다가 반대인 문장도 저장을 막습니다. 따옴표 없이 옮긴 말은 바꿔 쓴 맞는 문장과 완전히 가려낼 수 없어, 자료에 같은 말이 없으면 알리기만 합니다.
- **오프라인 규정 보관함 (BM25) · PDF 개인정보 가리기 · 사건기록 텍스트 정제(추가기능)**
  - 기관 내부 규정 파일(`.txt`, `.hwpx`, `.pdf` 등)을 등록하면 관련 조문만 오프라인 BM25 검색으로 자동 첨부합니다.
  - Windows 내장 OCR·얼굴 인식(또는 macOS Vision)을 활용한 PDF 개인정보 마스킹과, 스캔 PDF·HWP·이미지를 AI 요약 없이 원문 그대로 깔끔한 `.txt`로 정리하는 **사건기록 텍스트 정제(추가기능)**를 제공합니다.

## 빠른 시작

### macOS (13 Ventura 이상, Apple Silicon·Intel)
1. Ollama를 설치하고 `ollama pull gemma4:12b-it-qat` (또는 26B 모델)을 내려받습니다.
2. 터미널에서 실행합니다:
   ```bash
   ./launch.sh
   ```
3. 브라우저에서 자동으로 `127.0.0.1:11450`이 열립니다. 종료는 `./stop.sh`, 로그는 `logs/` 폴더에 기록됩니다.
4. (선택) `./install_mac_dock.sh`로 `조감도.app` Dock 바로가기를 만들 수 있습니다.
5. 동봉된 macOS 보조 바이너리(`server/imgocr`, `server/pdftext`, `server/pdfredact`)는 Apple Silicon·Intel 겸용(universal, 최소 macOS 13)입니다. `.swift` 소스를 고친 뒤에는 `./scripts/build_mac_helpers.sh`로 다시 빌드하세요(기본 `swiftc` 대상으로 빌드하면 배포 전 점검이 막습니다). 내려받은 압축본의 격리 속성은 `launch.sh`가 실행 때 풀어 줍니다.

### Windows (16GB RAM · CPU 전용 PC 포함)
1. [최신 릴리스](https://github.com/chohangul91-hash/jogamdo-local-ai/releases/latest)에서 경량 번들 `JoGamDo-Windows-Lite.zip`을 내려받아 원하는 폴더(예: `C:\JoGamDo`)에 압축을 풉니다.
   - 모델까지 든 오프라인 풀 번들(`JoGamDo-Windows.zip`, 약 7.5GB)은 GitHub 릴리스 첨부 파일 크기 제한(2GB) 때문에 올리지 않습니다. 인터넷이 안 되는 PC에 설치하려면 아래 [Windows 배포 번들 직접 만들기](#windows-배포-번들-직접-만들기-macos-빌드)로 만들어 옮깁니다.
2. `로컬AI 켜기.bat`을 더블클릭합니다.
   - 경량(`Lite`) 번들은 첫 실행 시 인터넷을 통해 `gemma4:12b-it-qat`(약 7GB)을 자동 다운로드합니다.
   - 풀(오프라인) 번들은 인터넷 없이 바로 실행됩니다.
   - 브라우저에서 `127.0.0.1:11435`가 자동으로 열립니다.
3. `설치 점검.bat`으로 환경·OCR·엔진 응답 속도를 한 번에 확인할 수 있습니다.
   - `[안내] Visual C++ 런타임 없음`이 나오면 kordoc의 선택 기능(스캔 문서 문자 인식·인명 모델)만 쓸 수 없고, 한글 문서 읽기·변환과 조감도 자체 문자 인식(Windows OCR)은 정상입니다. 필요하면 PC 관리자가 Microsoft Visual C++ 재배포 패키지(x64)를 설치합니다.

## Windows 배포 번들 직접 만들기 (macOS 빌드)

```bash
# 오프라인 풀 번들 (win_dl/ 런타임 + 로컬 gemma4:12b-it-qat 모델 포함)
./make_windows_bundle.sh

# 경량 온라인 번들 (모델 제외, 첫 실행 시 자동 다운로드)
./make_windows_bundle.sh --lite
```

번들을 만들 때마다 zip 옆에 검사 보고서 `<zip>.report.txt`와 파일별 해시 목록 `<zip>.sha256`이 함께 생성됩니다.

## 프로젝트 구조

```text
jogamdo-local-ai/
├── config/agency.json          # 기관명·앱명·기본 봇 이름/말투 설정
├── server/
│   ├── offline_guard.py        # 프로세스 전역 외부 네트워크·DNS 차단 잠금
│   ├── agency.py               # 기관 설정 로더
│   ├── app.py                  # 로컬 HTTP 서버 + CSP 헤더 (기본 11435, macOS launch.sh는 11450)
│   ├── hwpx.py                 # 9종 HWPX 양식 채우기·각주·합본 엔진
│   ├── templates_mgr.py        # 기관 맞춤 양식 보관함 (HWP→HWPX 변환·자동 구조 인식)
│   ├── skills.py               # 동봉 조사·감사 스킬 점검 브리지 (lint-qa·verify-regs·index)
│   ├── regs.py                 # 오프라인 규정 BM25 검색기
│   ├── dismiss.py              # 사건철 표지·조사기록목록 파서
│   ├── redact.py / winredact.ps1  # PDF 개인정보 마스킹
│   └── mcp.py                  # 로컬 stdio MCP 브리지 (kordoc)
├── web/
│   ├── index.html              # 단일 페이지 워크스페이스 UI(마크업·스타일)
│   ├── app.js                  # 화면 스크립트(CSP로 인라인 스크립트 금지)
│   ├── gates.js                # 게이트형 파이프라인 판정(자료 격리·색인·형식·확인할 곳)
│   ├── tasks.js                # 조사·감사 9종 업무 프롬프트·파이프라인
│   ├── checks.js               # 환각·근거·역할 혼동 자동 검증기
│   ├── room.js                 # 조사실: 적는 답변을 기록과 실시간 대조
│   ├── polish.js               # 보고서 초안 다듬기: 대충 적은 초안을 보고서 문장으로
│   ├── pick.js                 # 골라서 쓰기: 대조표에서 넣을 것만 체크하고 덧붙여 보고서로 마무리
│   └── assets/                 # 앱 아이콘(`logo.svg`)·마스코트(`mascot.png`)
├── templates/                  # 9종 범용 HWPX 양식
├── scripts/
│   ├── preflight.sh            # 8단계 배포 전 자동 점검 (문법·kordoc·스킬·오프라인 보안)
│   ├── ci.sh                   # 상시 점검 진입점 (preflight + 리뷰 결함 재현기 + 오프라인 잠금 우회 기준선)
│   ├── regress/                # 배포 전 리뷰 결함 재현기·잠금 우회 실측기와 기준선
│   ├── check_bundle.py         # 윈도우 번들 zip 검사 보고서·해시 목록
│   ├── check_lockfile.py       # node_modules ↔ package-lock.json 일치 검사(공급망)
│   ├── generate_templates.py   # 9종 HWPX 양식 백지 생성 스크립트
│   └── sync_skills.sh          # 스킬 릴리스를 vendor/로 복사(오프라인)
├── vendor/kr-investigator-skills/  # 동봉 조사·감사 스킬(고정 릴리스)
├── samples/                    # 가상사건 2종(직장내괴롭힘·회계부정) + 가상규정
├── win/                        # Windows 실행·종료·점검 스크립트 및 안내문
├── docs/                       # README 배너(banner.html → banner.png)·화면 디자인 기록
├── .githooks/ · .github/       # 커밋·푸시 때 ci.sh(git 훅) · GitHub Actions 점검
├── launch.sh / stop.sh / install_mac_dock.sh
├── 조감도.app / 조감도 끄기.app    # macOS 켜기·끄기 앱(Dock 바로가기용)
├── make_windows_bundle.sh
├── CUSTOMIZING.md              # 기관 맞춤 커스터마이징 가이드
└── LICENSE                     # MIT
```

## 동봉 스킬 (kr-investigator-skills)

조감도는 공개 스킬 저장소 [kr-investigator-skills](https://github.com/chohangul91-hash/kr-investigator-skills)의 정해진 릴리스를 `vendor/kr-investigator-skills/`에 통째로 넣어 함께 배포합니다. 실행·설치 중에 스킬을 인터넷에서 받아 오지 않으므로 폐쇄망 PC에서도 그대로 동작합니다.

- 현재 버전: `vendor/kr-investigator-skills/VERSION`
- 갱신(인터넷이 되는 PC에서 스킬 저장소를 받아 둔 뒤): `./scripts/sync_skills.sh <스킬 저장소 경로> <태그>`
- `./scripts/preflight.sh`가 동봉본의 파일 체크섬을 대조하고 스킬 자체 회귀 테스트를 오프라인으로 실행합니다.

## 기록 보관·삭제

- 대화 기록(`data/state.json`)은 저장 때마다 이전 판을 `.bak`·`.bak2`·`.bak3` 3세대로 남기고, 다른 창의 저장을 덮거나 대화가 한꺼번에 사라지는 저장은 거절합니다.
- 깨져서 옮겨 둔 기록 사본(`state.corrupt-*.json`)은 30일이 지나거나 최근 3개 밖이면 서버를 켤 때 지웁니다.
- 프로젝트 편집 창의 `사건 종결 · 기록 완전 삭제`는 그 프로젝트의 대화를 백업·깨진 사본에서도 지우고, 그 사건에서 만든 파일(다시 저장하기 전 파일, 정제본, 조사기록목록, 가린 PDF까지)과 개인정보 가리기 작업 폴더도 함께 지웁니다.
  - 만든 파일은 `data/outputs.json`에 사건별로 적어 두고, 지우기 전에 목록을 보여 줍니다.
  - 어느 사건 것인지 알 수 없는 파일(이 기능 전에 만든 파일, 여러 사건 표지를 한꺼번에 만든 것)은 지우지 않고 끝난 뒤 위치를 알려 줍니다.
  - 되돌릴 수 없고, 연결 폴더의 다른 파일은 그대로 둡니다.
- SSD에서는 덮어쓰기 삭제가 믿을 수 없어 일반 삭제를 쓰니, 디스크 전체 암호화(FileVault·BitLocker)를 켜 두세요.

## 상시 점검(CI)

- `./scripts/ci.sh` 하나로 전체 점검을 돌립니다: 배포 전 점검(`preflight.sh`, 화면 시험 포함) → 배포 전 리뷰 결함 재현기(원문 훼손·데이터 소실·주입 4건, 원문 대조 반례 9건이 모두 0건이어야 통과) → 오프라인 잠금 우회 실측(`scripts/regress/guard_baseline.json`에 없는 새 우회 경로가 생기면 실패).
- 화면 시험(`scripts/test_screen.mjs`)은 브라우저 없이 `web/index.html`과 화면 스크립트를 그대로 열어, 밑줄 친 곳을 고치면 화면 글과 한글 파일에 들어갈 글이 함께 바뀌는지, 이어서 물은 질문의 답이 든 원문이 모델에 들어가는지, 피신고인이 부인한 가상 사건의 보고서에 하지 않은 인정이 들어가지 않는지를 봅니다. 인정 문구 규칙을 고칠 때는 `scripts/test_admission.mjs`의 부인·인정 답 묶음에 새 예를 더하세요.
- 저장소를 받은 뒤 `git config core.hooksPath .githooks`를 한 번 실행하면 커밋·푸시 때마다 `ci.sh`가 돌고, 실패하면 커밋·푸시가 멈춥니다.
- GitHub에 올리면 `.github/workflows/preflight.yml`이 macOS 러너에서 `npm ci --ignore-scripts` 후 같은 `ci.sh`를 돌립니다. 병합 차단은 저장소 설정의 브랜치 보호 규칙에서 `ci` 작업을 필수로 지정해야 합니다.
- 공급망: `mcp/node_modules`가 잠금 파일과 버전·출처(npm 공식 저장소)·sha512까지 같은지, 맥 보조 바이너리가 `scripts/binaries.sha256`과 같은지 preflight가 확인합니다. 윈도우 번들은 만들 때마다 `scripts/check_bundle.py`가 검사 보고서와 해시 목록을 zip 옆에 남깁니다(`./scripts/ci.sh --bundle <zip>`로 다시 검사).

## 기관 맞춤 설정

기관명, 위원회명, 서식 양식, 내부 규정을 우리 기관에 맞게 바꾸는 방법은 [CUSTOMIZING.md](CUSTOMIZING.md)를 참고하세요.

## 라이선스

MIT License — 자세한 내용은 [LICENSE](LICENSE)를 참고하세요.
