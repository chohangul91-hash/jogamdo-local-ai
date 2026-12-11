# 기관 설정(config/agency.json) 로더: 기관명·심의기구명·근거법령·앱 이름을 한 곳에서 관리한다.
import json
import os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(BASE, 'config', 'agency.json')

DEFAULTS = {
    'app_name': '조감도',
    'app_subtitle': '조사·감사 도우미 · 오프라인 로컬 AI',
    'org_name': '○○기관',
    'org_short': '조사·감사부서',
    'committee_name': '심의위원회',
    'base_law': '관련 법령 및 내부 조사·감사 규정',
    'disposition_target': '관할 기관의 장',
    'default_bot_name': '조감도',
    'default_persona': (
        '- 조사·감사 담당자를 돕는 로컬 AI 보조 "{이름}"(이)다.\n'
        '- 사건 자료와 근거 규정에 충실하게 사실관계를 정리하고, 확인되지 않은 내용은 추측하지 않는다.\n'
        '- 간결하고 정중한 한국어로 답한다.'
    ),
    'form_labels': {
        'qa_reporter': '신고인 문답조서',
        'qa_respondent': '피신고인 문답조서',
        'qa_written': '서면 문답조서',
        'report': '조사결과보고서',
        'precheck': '사전조사 결과보고서',
        'reason': '결정 이유서',
        'case_cover': '사건기록 표지',
        'record_list': '조사기록목록',
    },
}


def load():
    cfg = dict(DEFAULTS)
    cfg['form_labels'] = dict(DEFAULTS['form_labels'])
    try:
        with open(CONFIG_PATH, encoding='utf-8') as f:
            raw = json.load(f)
        if isinstance(raw, dict):
            for k, v in raw.items():
                if k == 'form_labels' and isinstance(v, dict):
                    cfg['form_labels'].update(v)
                elif v is not None:
                    cfg[k] = v
    except (OSError, ValueError):
        pass
    return cfg
