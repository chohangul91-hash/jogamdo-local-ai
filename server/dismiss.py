# 사건철 정리 자동화:
# 1) 사전조사 결과보고서 PDF·문서 → 사건기록(표지) 항목 추출 (규칙 기반 초고속)
# 2) 개별 사건기록 파일 목록 또는 합철 PDF → 조사기록목록 항목·작성자·작성일·쪽수 추출 (규칙 + 로컬 AI)
import html
import json
import os
import re
import time
import urllib.error
import urllib.request
from html.parser import HTMLParser

import agency


def _norm_date(y, m, d):
    return '%d. %d. %d.' % (int(y), int(m), int(d))


def _strip_revision_dates(text):
    """서식 머리글의 '<개정 2026. 4. 23.>' 같은 개정일이 작성일/신고일로 오인되지 않게 뺀다."""
    return re.sub(r'[<\[\(]?\s*(?:개정|신설|제정)\s*20\d{2}\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}\s*(?:일|\.)?\s*[>\]\)]?', '', text or '')


def find_date(text, prefer_last=False, ignore_revision=False):
    """문서 안에서 YYYY. M. D. / YYYY-MM-DD / YYYY년 M월 D일 날짜를 찾아 'YYYY. M. D.'로 반환."""
    src = _strip_revision_dates(text) if ignore_revision else (text or '')
    pats = [
        r'(20\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*(?:일|\.)?',
    ]
    found = []
    for pat in pats:
        for m in re.finditer(pat, src):
            y, mo, da = int(m.group(1)), int(m.group(2)), int(m.group(3))
            if 1 <= mo <= 12 and 1 <= da <= 31:
                found.append(_norm_date(y, mo, da))
    if not found:
        return ''
    return found[-1] if prefer_last else found[0]


_STANDALONE_1 = set('및등수것중내외전후간시때바점별총각약매더덜또다못안잘')
_PARTICLE_START = re.compile(r'^(?:의|에|을|를|은|는|이|가|와|과|로|으로|에서|에게|까지|부터|도|만)(?=[\s.,)]|$)')


def _join_wrapped_lines(s):
    """HWP 글자 단위 줄바꿈으로 단어 중간이 끊긴 여러 줄(예: 사건명)을 자연스럽게 잇는다."""
    lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in (s or '').replace('\r', '').split('\n')]
    lines = [ln for ln in lines if ln]
    if not lines:
        return ''
    out = lines[0]
    for nxt in lines[1:]:
        join_tight = False
        if re.search(r'[가-힣]$', out) and re.match(r'^[가-힣]', nxt):
            last_tok = re.search(r'([가-힣]+)$', out).group(1)
            first_tok = re.match(r'^([가-힣]+)', nxt).group(1)
            if (len(last_tok) == 1 and last_tok not in _STANDALONE_1) or \
               (len(first_tok) == 1 and first_tok not in _STANDALONE_1) or \
               bool(_PARTICLE_START.match(nxt)):
                join_tight = True
        out = (out + nxt) if join_tight else (out + ' ' + nxt)
    return re.sub(r'\s+', ' ', out).strip()


def _extract_case_no(text, filename=''):
    # 본문 "사건번호 26091701" 또는 "제26091701호" 우선, 없으면 파일명에서 8자리 숫자
    m = re.search(r'사\s*건\s*번\s*호\s*[:：|]?\s*(?:제\s*)?(\d{8})\b', text)
    if m:
        return m.group(1)
    m = re.search(r'제\s*(\d{8})\s*호', text)
    if m:
        return m.group(1)
    m = re.search(r'(?<!\d)(\d{8})(?!\d)', filename)
    return m.group(1) if m else ''


def _extract_approval(text, report_date=''):
    """결재란(우측 상단 표)에서 결재일(종결일)과 담당 조사관 성명을 추출한다."""
    # 문서 앞부분(첫 800자)에 결재란이 위치한다
    head = text[:1000]
    base_year = None
    base_month = None
    ym = re.match(r'(\d{4})\.\s*(\d{1,2})\.', report_date or '')
    if ym:
        base_year, base_month = int(ym.group(1)), int(ym.group(2))
    else:
        base_year = time.localtime().tm_year

    close_date = ''
    # "전결 10/12" 또는 "10/12" 형태
    md = re.search(r'전\s*결\s*(\d{1,2})\s*/\s*(\d{1,2})', head) or re.search(r'(?<!\d)(\d{1,2})\s*/\s*(\d{1,2})(?!\d)', head)
    if md:
        mo, da = int(md.group(1)), int(md.group(2))
        if 1 <= mo <= 12 and 1 <= da <= 31:
            yr = base_year + 1 if (base_month and mo < base_month and (base_month - mo) >= 6) else base_year
            close_date = _norm_date(yr, mo, da)

    # 조사관 성명: 결재란 줄(조사관·주임·팀장 / 전결 다음 줄의 2~4자 한글 이름)
    manager = ''
    org_name = (agency.load().get('org_name') or '').strip()
    not_names = {
        '조사관', '주임', '팀장', '팀정', '전결', '실장', '국장', '본부장', '이사장', '위원장',
        '결재', '협조', '문서번호', '작성일자', '보존기간', '공개여부', '비공개', '별지', '서식', '개정',
        '사건번호', '제목', '기관', '센터', '위원회', '사전조사', '결과보고', '보고서',
    }
    if org_name:
        not_names.add(org_name)
    org_spaced_re = r'\s*'.join(re.escape(ch) for ch in org_name) if len(org_name) >= 2 else ''
    lines = [l.strip() for l in head.split('\n') if l.strip()]
    for i, ln in enumerate(lines):
        near = ' '.join(lines[i:i + 3])
        if re.search(r'조\s*사\s*관|주\s*임|팀\s*[장정]', ln) and re.search(r'팀\s*[장정]|실\s*장|결\s*재|전\s*결', near):
            # 다음 1~7줄에서 나오는 첫 한글 이름을 조사관으로 본다
            for sub in lines[i + 1:i + 8]:
                if re.search(r'사건번호|제\s*목|사\s*건\s*개\s*요', sub):
                    break
                # 기관명이 글자 사이 띄어쓰기된 줄은 이름 후보에서 제외
                if org_spaced_re and re.search(org_spaced_re, sub):
                    continue
                toks = re.findall(r'[가-힣]+', sub)
                for tok in toks:
                    if 2 <= len(tok) <= 4 and tok not in not_names and not re.match(r'^전결$', tok):
                        manager = tok
                        break
                if manager:
                    break
            if manager:
                break
    return close_date, manager


def _between_labels(section, start_re, end_re, raw=False):
    m = re.search(start_re + r'\s*[:：]?\s*(.*?)(?=' + end_re + r'|$)', section, re.S)
    if not m:
        return ''
    return m.group(1) if raw else _join_wrapped_lines(m.group(1))


_PARTY_ITEM_START = re.compile(r'^\s*(?:\d{1,2}[.)]|[①-⑮]|[가-하]\.|[-•·])\s*\S')


def _format_parties(raw):
    """신고인·피신고인 칸에서 여러 명(1. ○○ / 2. △△ 등)을 항목별 줄바꿈으로 정리한다."""
    lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in (raw or '').replace('\r', '').split('\n')]
    lines = [ln for ln in lines if ln]
    if not lines:
        return ''
    # 1) 원본에 줄바꿈으로 나뉜 번호 항목은 유지하고, 일반 이어쓰기 줄만 앞 항목에 붙인다
    groups = [lines[0]]
    for ln in lines[1:]:
        if _PARTY_ITEM_START.match(ln):
            groups.append(ln)
        else:
            groups[-1] = _join_wrapped_lines(groups[-1] + '\n' + ln)
    # 2) 한 줄에 '1. ○○ 2. △△' / '1) ○○ 2) △△' / '① ○○ ② △△' 로 붙은 경우도 두 번째부터 줄바꿈한다
    out = []
    for g in groups:
        s = g
        if re.search(r'(?:^|\s)1[.)]\s*\S', s):
            s = re.sub(r'(?<=\S)[,\s]+(?=(?:[2-9]|1\d)[.)]\s*[^\d\s])', '\n', s)
        if '①' in s:
            s = re.sub(r'(?<=\S)[,\s]+(?=[②-⑮])', '\n', s)
        for part in s.split('\n'):
            part = part.strip()
            if part:
                out.append(part)
    return '\n'.join(out)


def _guess_categories(text):
    """사건명·본문 키워드로 비리/인권 체크 항목을 추정한다."""
    cats = []
    if re.search(r'인권\s*침해|폭언|욕설|폭행|체벌|성폭력|성희롱|성추행|괴롭힘|따돌림|가혹\s*행위|차별|모욕', text):
        cats.append('인권')
    if re.search(r'직무\s*비리|비리|불공정|선발|횡령|배임|회계|예산|수당|보조금|조작|부정|채용|선거|입시|특혜|권한\s*남용|직권\s*남용|이해\s*충돌', text):
        cats.append('비리')
    return cats or ['비리']


def _extract_result(text):
    """Ⅵ. 검토 의견 및 Ⅴ. 판단에서 조사결과(각하/취하 + 관련 조항)와 종결 구분을 뽑는다."""
    sec6 = ''
    # pdftext('.Ⅵ검토: 의견'), kordoc('## Ⅵ. 검토 의견'), OCR('V. 검토 의견') 모두 허용
    m6 = re.search(r'(?:[ⅥV]|VI)?\s*\.?\s*검\s*토\s*[:：]?\s*의\s*견(.*?)(?:붙\s*임|$)', text, re.S)
    if not m6:
        m6 = re.search(r'가\s*\.\s*관\s*련\s*규\s*정(.*?)(?:붙\s*임|$)', text, re.S)
    if m6:
        sec6 = m6.group(1)
    # 취하 종결 vs 각하
    is_withdraw = bool(re.search(r'신고\s*취하|취하에\s*따른\s*종결|제\s*15\s*조', sec6 or text)) and not bool(re.search(r'각하', sec6))
    # 관련 조항 추출: 제14조(신고의 각하) 제○항 제○호 (여러 호 포함)
    art = ''
    m_art = re.search(
        r'제\s*14\s*조\s*(?:\([^)]*\))?\s*제?\s*(\d+)\s*항\s*((?:제\s*\d+\s*호(?:\s*(?:및|,|·)\s*제\s*\d+\s*호)*))',
        sec6 or text
    )
    if m_art:
        hos = re.findall(r'제\s*(\d+)\s*호', m_art.group(2))
        ho_str = ', '.join('제%s호' % h for h in hos)
        art = '조사규정 제14조 제%s항 %s' % (m_art.group(1), ho_str)
    elif re.search(r'제\s*14\s*조', sec6 or text):
        m14 = re.search(r'제\s*14\s*조\s*(?:\([^)]*\))?\s*(?:제\s*(\d+)\s*항)?', sec6 or text)
        art = '조사규정 제14조' + (' 제%s항' % m14.group(1) if m14 and m14.group(1) else '')
    elif re.search(r'제\s*15\s*조', sec6 or text):
        m15 = re.search(r'제\s*15\s*조\s*(?:\([^)]*\))?\s*(?:제\s*(\d+)\s*항)?', sec6 or text)
        art = '조사규정 제15조' + (' 제%s항' % m15.group(1) if m15 and m15.group(1) else '')

    if is_withdraw:
        return ('신고취하에 따른 종결' + (' (' + art + ')' if art else '')), '신고취하 종결'
    if re.search(r'각하', sec6 or text):
        return ('각하' + (' (' + art + ')' if art else '')), '각하'
    if re.search(r'이\s*송', sec6 or ''):
        m_tr = re.search(r'(?:사건\s*검토위원회\s*(?:운영규칙)?|검토위원회)[^\n]{0,30}(제\s*\d+\s*조[^\n.,]{0,30})', sec6 or text)
        tr_art = ''
        if m_tr:
            tr_art = '사건검토위원회 운영규칙 ' + re.sub(r'\s+', ' ', m_tr.group(1)).strip()
        return ('이송' + (' (' + tr_art + ')' if tr_art else '')), '이송'
    return '', ''


_OVERVIEW_LABEL_SET = {
    '사건번호', '접수번호', '사건명', '신고인', '피신고인', '피해자', '참고인', '신고일',
    '문서번호', '작성일자', '보존기간', '공개여부', '검토의견', '적용규정', '조사자',
}


def _next_table_val(cells, ci):
    """표 행에서 라벨 셀(ci) 오른쪽의 첫 유효 값 셀을 찾는다(병합 빈 칸은 건너뛰고 다음 라벨 셀에서 멈춘다)."""
    for nxt in cells[ci + 1:]:
        v = nxt.strip()
        if not v:
            continue
        k = re.sub(r'[\s:：]+', '', v)
        if k in _OVERVIEW_LABEL_SET or re.fullmatch(r'[:\-–—\s]+', v):
            return ''
        return v
    return ''


def _extract_overview_from_tables(sec1):
    """사전조사 결과보고서 양식의 Ⅰ. 사건 개요가 kordoc 마크다운 표(|) 또는 HTML 표로 추출된 경우 셀 단위로 복원한다."""
    rows = []
    for tb in _extract_md_tables(sec1):
        rows.extend(tb)
    # 앞 파이프(|) 없이 '신고인 | 사건명 | ...' 처럼 파이프로만 나뉜 줄도 함께 수집한다
    for raw in (sec1 or '').replace('\r', '').split('\n'):
        ln = raw.strip()
        if '|' not in ln or ln.startswith('|'):
            continue
        cells = _split_gfm_cells(ln)
        if all(re.fullmatch(r'[:\-\s]*', c) for c in cells):
            continue
        rows.append([_clean_md_cell(c) for c in cells])

    out = {'caseNo': '', 'reportDate': '', 'caseName': '', 'reporter': '', 'respondent': ''}
    for row in rows:
        cells = [c.strip() for c in row]
        for ci, c in enumerate(cells):
            if not c:
                continue
            key = re.sub(r'[\s:：]+', '', c)
            val = _next_table_val(cells, ci)
            if not val:
                # 같은 셀 안에 '사건명 : 내용' 형태로 붙어 있는 경우 보조 추출
                m_in = re.match(r'^(사\s*건\s*번\s*호|사\s*건\s*명|신\s*고\s*인|피\s*신\s*고\s*인|신\s*고\s*일)\s*[:：]\s*(.+)$', c, re.S)
                if m_in:
                    key = re.sub(r'\s+', '', m_in.group(1))
                    val = m_in.group(2).strip()
            if not val:
                continue
            if key == '사건번호' and not out['caseNo']:
                m_cn = re.search(r'(?<!\d)(\d{8})(?!\d)', val)
                if m_cn:
                    out['caseNo'] = m_cn.group(1)
            elif key == '신고일' and not out['reportDate']:
                dt = find_date(val)
                if dt:
                    out['reportDate'] = dt
            elif key == '사건명' and not out['caseName']:
                out['caseName'] = _join_wrapped_lines(val)
            elif key == '신고인' and not out['reporter']:
                out['reporter'] = _format_parties(val)
            elif key == '피신고인' and not out['respondent']:
                out['respondent'] = _format_parties(val)
    return out


def _parse_precheck_old_form(filename, cleaned, defaults):
    """변경 전 구양식([별지 제24호 서식], 표 기반 사전조사 결과보고서)에서 표지 필드를 추출한다."""
    tables = _extract_md_tables(cleaned)
    case_no = ''
    report_date = ''
    case_name = ''
    reporter = ''
    respondent = ''
    dept = ''
    manager = ''
    close_date = ''
    categories = []
    review_cell = ''
    rule_cell = ''
    record_report_date = ''

    # 모든 표의 라벨-값 쌍과 체크박스 스캔
    for tb in tables:
        for r_idx, row in enumerate(tb):
            cells = [c.strip() for c in row]
            joined_row = ' '.join(cells)
            # 유형 체크박스: "사전조사 결과보고서 □ 비리 ■ 인권"
            if '사전조사' in joined_row and ('비리' in joined_row or '인권' in joined_row):
                if re.search(r'[■▪●☑]\s*비\s*리', joined_row):
                    if '비리' not in categories:
                        categories.append('비리')
                if re.search(r'[■▪●☑]\s*인\s*권', joined_row):
                    if '인권' not in categories:
                        categories.append('인권')

            # 결재 표: 첫 행에 주임/조사관/팀장이 있고 다음 행에 기안자 성명
            if r_idx == 0 and any(re.search(r'주\s*임|조\s*사\s*관', c) for c in cells) and len(tb) >= 2:
                cand_row = tb[1]
                for ci, hc in enumerate(cells):
                    if re.search(r'주\s*임|조\s*사\s*관', hc) and ci < len(cand_row):
                        m_nm = re.search(r'([가-힣]{2,4})', cand_row[ci])
                        if m_nm and not manager:
                            manager = m_nm.group(1)
                # 결재일(전결 01/27 등)
                if not close_date:
                    cd, _ = _extract_approval('\n'.join(' '.join(x) for x in tb[:2]), report_date)
                    if cd:
                        close_date = cd

            # 라벨-값 쌍 (2열 또는 4열, 병합 빈 칸 건너뛰기 및 라벨 셀 오매칭 차단)
            for ci, c in enumerate(cells):
                key = re.sub(r'[\s:：]+', '', c)
                val = _next_table_val(cells, ci)
                if key == '문서번호' and val:
                    m_dp = re.match(r'([가-힣0-9]+(?:팀|지사|실))', re.sub(r'\s+', '', val))
                    if m_dp and not dept:
                        dept = m_dp.group(1)
                elif key == '작성일자' and val:
                    dt = find_date(val)
                    if dt:
                        close_date = dt
                elif ('사건번호' in key or '접수번호' in key) and not case_no:
                    m_cn = re.search(r'(?<!\d)(\d{8})(?!\d)', val or c)
                    if m_cn:
                        case_no = m_cn.group(1)
                elif key == '신고일' and not report_date:
                    dt = find_date(val)
                    if dt:
                        report_date = dt
                elif key == '사건명' and val and not case_name:
                    case_name = _join_wrapped_lines(val)
                elif key == '신고인' and val and not reporter:
                    reporter = _format_parties(val)
                elif key == '피신고인' and val and not respondent:
                    respondent = _format_parties(val)
                elif key == '검토의견' and val and not review_cell:
                    review_cell = val
                elif key.startswith('적용규정') and not rule_cell:
                    rule_cell = val or c
                elif key.startswith('조사자') and not manager:
                    txt_inv = (c + ' ' + val)
                    m_inv = re.search(r'조\s*사\s*관\s*([가-힣]{2,4})', txt_inv)
                    if m_inv:
                        manager = m_inv.group(1)
                    if not dept:
                        m_d2 = re.search(r'(조사\s*\d?\s*팀|특별조사팀|[가-힣]{2}지사)', txt_inv)
                        if m_d2:
                            dept = re.sub(r'\s+', '', m_d2.group(1))

            # 조사기록목록 표(1 | 신고서 | 신고인 | 2026. 1. 14. | 1)에서 신고일 폴백 추출
            if not record_report_date and len(cells) >= 4 and re.fullmatch(r'1', cells[0]):
                if '신고서' in cells[1] or '신고' in cells[1]:
                    dt = find_date(cells[3]) or find_date(cells[1])
                    if dt:
                        record_report_date = dt

    if not case_no:
        case_no = _extract_case_no(cleaned, filename)
    if not report_date:
        # 2쪽 사건 주요경과 '신고 접수' 날짜 → 기록목록 1번 신고서 작성일 순으로 폴백
        m_acc = re.search(r'([^\n]{0,30}신고\s*접수[^\n]{0,30})', cleaned)
        if m_acc:
            report_date = find_date(m_acc.group(1))
        if not report_date and record_report_date:
            report_date = record_report_date

    # 검토의견 체크박스(■ 각하 / ■ 취하종결 / ■ 조사계속) 우선 판별
    result, close_note = '', ''
    src_rule = rule_cell + '\n' + cleaned
    m_art14 = re.search(r'제\s*14\s*조\s*(?:\([^)]*\))?\s*제?\s*(\d+)\s*항\s*((?:제\s*\d+\s*호(?:\s*(?:및|,|·)\s*제\s*\d+\s*호)*))', src_rule)
    m_art15 = re.search(r'제\s*15\s*조\s*(?:\([^)]*\))?\s*(?:제\s*1\s*항\s*(?:및|,)\s*)?(?:제\s*(\d+)\s*항)?', src_rule)
    if review_cell and re.search(r'[■▪●☑]\s*취하', review_cell):
        art = '조사규정 제15조 제%s항' % (m_art15.group(1) if (m_art15 and m_art15.group(1)) else '3')
        result, close_note = f'신고취하에 따른 종결 ({art})', '신고취하 종결'
    elif review_cell and re.search(r'[■▪●☑]\s*각하', review_cell):
        if m_art14:
            hos = ', '.join('제%s호' % h for h in re.findall(r'제\s*(\d+)\s*호', m_art14.group(2)))
            art = '조사규정 제14조 제%s항 %s' % (m_art14.group(1), hos)
        else:
            art = '조사규정 제14조'
        result, close_note = f'각하 ({art})', '각하'
    elif review_cell and re.search(r'[■▪●☑]\s*(?:조사\s*계속|속행)', review_cell):
        result, close_note = '조사계속(속행)', ''
    else:
        result, close_note = _extract_result(cleaned)

    if not categories:
        categories = _guess_categories(case_name + '\n' + cleaned[:2500])
    receipt_type = '직권' if re.search(r'직권\s*조사|직권으로\s*조사', cleaned[:1500]) else '신고'
    note = '익명 신고' if reporter == '익명' else ''

    return {
        'file': filename,
        'caseNo': case_no,
        'receiptType': receipt_type,
        'categories': categories,
        'caseName': case_name,
        'reporter': reporter,
        'respondent': respondent,
        'result': result,
        'reportDate': report_date,
        'closeDate': close_date,
        'closeNote': close_note,
        'note': note,
        'dept': dept or (defaults.get('dept') or '').strip(),
        'manager': manager or (defaults.get('manager') or '').strip(),
    }


def _extract_dept_from_doc_no(text):
    """전자결재 상단 '문서번호 조사3팀-390' 등에서 담당부서를 추출한다."""
    head = (text or '')[:800]
    m = re.search(r'문\s*서\s*번\s*호[^\n]{0,10}?([가-힣0-9\s]{2,12}?(?:팀|지사|실))\s*[-–—]\s*\d+', head)
    if m:
        return re.sub(r'\s+', '', m.group(1))
    # OCR 줄바꿈: "문서번호\n주임\n팀장\n조사3팀-390"
    m2 = re.search(r'(?:^|\n)\s*([가-힣]{2,6}\d?\s*(?:팀|지사))\s*[-–—]\s*\d+', head)
    if m2:
        return re.sub(r'\s+', '', m2.group(1))
    return ''


def parse_precheck_report(filename, text, defaults=None):
    """사전조사 결과보고서 텍스트 → 사건기록 표지 서식 필드 dict (신·구 양식 모두 지원)."""
    defaults = defaults or {}
    # 쪽 번호([1쪽], - 1 -)와 kordoc 마크다운 제목 기호(#) 제거
    cleaned = re.sub(r'^\s*(?:\[\d+쪽\]|-\s*\d+\s*-)\s*$', '', (text or '').replace('\r', ''), flags=re.M)
    cleaned = re.sub(r'(?m)^\s*#{1,6}\s+', '', cleaned)

    # 구양식([별지 제24호 서식]) 표 기반 보고서 감지
    is_old_form = (
        ('<table' in cleaned.lower() or '| 문서번호 |' in cleaned)
        and ('Ⅰ. 사건 개요' not in cleaned and '사건 개요' not in cleaned[:800])
        and (
            '별지 제24호' in cleaned
            or '문서번호' in cleaned[:1000]
            or '신고개 요' in cleaned[:1800]
            or '신고개요' in cleaned[:1800]
            or '검토의견' in cleaned
        )
    )
    if is_old_form:
        old_item = _parse_precheck_old_form(filename, cleaned, defaults)
        if old_item.get('caseName') or old_item.get('reporter') or old_item.get('respondent'):
            return old_item

    case_no = _extract_case_no(cleaned, filename)

    # Ⅰ. 사건 개요 구간 (로마 숫자 탈락/OCR 오인도 허용)
    m1 = re.search(
        r'(?:[ⅠI1l]\s*\.\s*|\.\s*)?사\s*건\s*개\s*요(.*?)(?=(?:[ⅡI2]{1,2}\s*\.\s*|\.\s*)?조\s*사\s*진\s*행\s*경\s*과|$)',
        cleaned, re.S
    )
    sec1 = m1.group(1) if m1 else cleaned[:1500]
    # 윈도우 kordoc 이 Ⅰ. 사건 개요를 마크다운 표(|)로 뽑은 경우 셀 단위로 먼저 복원한다
    tbl_ov = _extract_overview_from_tables(sec1) if ('|' in sec1 or '<table' in sec1.lower()) else {}
    if not case_no and tbl_ov.get('caseNo'):
        case_no = tbl_ov['caseNo']

    # 신고일: Ⅰ. 사건 개요에서 먼저 찾고, 없으면 Ⅱ. 조사 진행 경과의 '신고 접수'에서
    report_date = tbl_ov.get('reportDate') or ''
    if not report_date:
        m_rd = re.search(r'신\s*고\s*일\s*[:：|]?\s*([^\n]+)', sec1)
        if m_rd:
            report_date = find_date(m_rd.group(1))
    if not report_date:
        m_acc = re.search(r'([^\n]{0,30}신고\s*접수[^\n]{0,30})', cleaned)
        if m_acc:
            report_date = find_date(m_acc.group(1))

    # 사건명·신고인·피신고인 (표 파싱 우선, 평문은 콜론 누락·파이프 경계 모두 허용)
    case_name = tbl_ov.get('caseName') or _between_labels(
        sec1, r'사\s*건\s*명', r'(?:\n|\|)\s*신\s*고\s*인\s*[:：|]?|신\s*고\s*인\s*[:：|]'
    ).strip(' |')
    reporter = tbl_ov.get('reporter') or _format_parties(_between_labels(
        sec1, r'신\s*고\s*인', r'(?:\n|\|)\s*피\s*신\s*고\s*인\s*[:：|]?|피\s*신\s*고\s*인\s*[:：|]', raw=True
    ).strip(' |'))
    respondent = tbl_ov.get('respondent') or _format_parties(_between_labels(
        sec1, r'피\s*신\s*고\s*인',
        r'(?:\n|\|)\s*피\s*해\s*자\s*[:：|]?|피\s*해\s*자\s*[:：|]|참\s*고\s*인\s*[:：|]?|(?:[ⅡI2]{1,2}\s*\.\s*)?조\s*사\s*진\s*행',
        raw=True,
    ).strip(' |'))

    close_date, manager = _extract_approval(cleaned, report_date)
    if not close_date:
        # 작성일자 또는 Ⅱ. 조사 진행 경과의 마지막 날짜 참고
        m_wd = re.search(r'작\s*성\s*일\s*자\s*[:：]?\s*([^\n]+)', cleaned[:1000])
        if m_wd:
            close_date = find_date(m_wd.group(1))
    if not close_date:
        m2 = re.search(
            r'(?:[ⅡI2]{1,2}\s*\.\s*|\.\s*)?조\s*사\s*진\s*행\s*경\s*과(.*?)(?=(?:[ⅢI3]{1,3}\s*\.\s*|\.\s*)?신\s*고\s*취\s*지|$)',
            cleaned, re.S
        )
        if m2:
            close_date = find_date(m2.group(1), prefer_last=True, ignore_revision=True)

    result, close_note = _extract_result(cleaned)
    receipt_type = '직권' if re.search(r'직권\s*조사|직권으로\s*조사', cleaned[:1500]) else '신고'
    categories = _guess_categories(case_name + '\n' + cleaned[:2500])
    note = '익명 신고' if reporter == '익명' else ''
    dept = _extract_dept_from_doc_no(cleaned) or (defaults.get('dept') or '').strip()

    return {
        'file': filename,
        'caseNo': case_no,
        'receiptType': receipt_type,
        'categories': categories,
        'caseName': case_name,
        'reporter': reporter,
        'respondent': respondent,
        'result': result,
        'reportDate': report_date,
        'closeDate': close_date,
        'closeNote': close_note,
        'note': note,
        'dept': dept,
        'manager': manager or (defaults.get('manager') or '').strip(),
    }


# ================= 기록목록 추출 =================

def pdf_page_count(data):
    """외부 라이브러리 없이 PDF 바이트에서 쪽 수를 빠르게 추정한다(표준 HWP 출력 PDF 기준 정확)."""
    if not data or not data.startswith(b'%PDF'):
        return 1
    # 1) /Type /Page 객체 수(/Pages 제외)
    pages = re.findall(rb'/Type\s*/Page(?![a-zA-Z])', data)
    if pages:
        return len(pages)
    # 2) /Pages 의 /Count 최대값(객체 스트림 압축 시 보조)
    counts = [int(m) for m in re.findall(rb'/Count\s+(\d+)', data)]
    return max(counts) if counts else 1


def clean_record_title(filename, text=''):
    """파일명에서 앞 번호·확장자를 떼어 기록명을 만들고, 무의미한 파일명이면 본문 제목으로 보완한다."""
    stem = os.path.splitext(os.path.basename(filename))[0]
    stem = re.sub(r'^\s*\d{1,3}\s*[._\-)\s]+\s*', '', stem)
    stem = re.sub(r'_+', ' ', stem).strip()
    # "scan001", "IMG_1234", "문서1" 처럼 파일명이 뜻이 없을 때 본문 상단에서 제목 추정
    if not stem or re.fullmatch(r'(?:scan|img|image|doc|file|pdf|문서|스캔|붙임)[_\-\s\d]*', stem, re.I):
        guessed = guess_doc_title(text)
        if guessed:
            return guessed
    return stem or '기록'


DOC_TITLE_PATTERNS = [
    (r'사전\s*조사\s*결과\s*보고서|별지\s*제\s*31\s*호', '사전조사 결과보고서'),
    (r'조사\s*결과\s*보고서|별지\s*제\s*32\s*호', '조사결과보고서'),
    (r'신고\s*취하서|사건\s*취하서', '신고취하서'),
    (r'신고인\s*문답\s*조서|별지\s*제\s*12\s*호', '신고인 문답조서'),
    (r'피신고인\s*문답\s*조서|별지\s*제\s*13\s*호', '피신고인 문답조서'),
    (r'서면\s*문답\s*조서|별지\s*제\s*14\s*호', '서면 문답조서'),
    (r'문답\s*조서|진술\s*조서', '문답조서'),
    (r'조사\s*기록\s*목록|별지\s*제\s*36\s*호', '조사기록목록'),
    (r'기\s*록\s*목\s*록|별지\s*제\s*35\s*호', '기록목록'),
    (r'비리.*신고서|인권\s*침해.*신고서|사건\s*신고서|신\s*고\s*서', '신고서'),
    (r'자필\s*확인서|사실\s*확인서|확\s*인\s*서', '확인서'),
    (r'진\s*술\s*서', '진술서'),
    (r'소\s*명\s*서', '소명서'),
    (r'신원\s*관리\s*카드', '신원관리카드'),
    (r'회\s*신|자료\s*제출|협조\s*요청', '관계기관 제출자료'),
]


def guess_doc_title(text):
    """문서 앞쪽 15줄에서 대표 문서명을 추정한다."""
    head = '\n'.join([l.strip() for l in (text or '').split('\n') if l.strip()][:15])
    for pat, label in DOC_TITLE_PATTERNS:
        if re.search(pat, head):
            return label
    return ''


def _make_snippet(text, head_len=450, tail_len=200):
    """AI 분석에 넘길 문서 앞·뒷부분 핵심 발췌(서식 개정일·쪽번호 노이즈 정리)."""
    s = re.sub(r'^\s*(?:\[\d+쪽\]|-\s*\d+\s*-)\s*$', '', (text or '').replace('\r', ''), flags=re.M).strip()
    s = re.sub(r'\n{3,}', '\n\n', s)
    if len(s) <= head_len + tail_len + 20:
        return s
    return s[:head_len].rstrip() + '\n…(중략)…\n' + s[-tail_len:].lstrip()


def _guess_author(title, text, manager=''):
    """규칙 기반으로 작성자(제출자) 기본값을 추정한다(AI가 실행되면 더 정확하게 보완)."""
    t = (title or '') + ' ' + (text or '')[:400]
    if re.search(r'사전\s*조사\s*결과\s*보고서|조사\s*결과\s*보고서|문답\s*조서|진술\s*조서|출석\s*요구|조사\s*기록\s*목록', t):
        return ('조사관 ' + manager) if manager else '담당 조사관'
    if re.search(r'신고서|신고\s*취하서|신고인\s*제출', t):
        return '신고인'
    if re.search(r'피신고인|소명서', t):
        return '피신고인'
    if re.search(r'참고인', t):
        return '참고인'
    if re.search(r'관계\s*기관|회신', t):
        return '관계기관'
    return ''


def parse_record_file(filename, text, page_count):
    """개별 파일 1건 → 조사기록목록 1행 메타 정보 + AI 분석용 발췌."""
    title = clean_record_title(filename, text)
    # 날짜: 본문 앞부분 → 끝부분(서명일) → 파일명(260917 / 20260917) 순으로 찾는다(서식 개정일 제외)
    date = find_date((text or '')[:1200], ignore_revision=True) or find_date((text or '')[-800:], prefer_last=True, ignore_revision=True)
    if not date:
        m = re.search(r'(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)', filename)
        if m and 1 <= int(m.group(2)) <= 12 and 1 <= int(m.group(3)) <= 31:
            date = _norm_date(m.group(1), m.group(2), m.group(3))
        else:
            m2 = re.search(r'(?<!\d)(2[4-9])(\d{2})(\d{2})(?!\d)', filename)
            if m2 and 1 <= int(m2.group(2)) <= 12 and 1 <= int(m2.group(3)) <= 31:
                date = _norm_date('20' + m2.group(1), m2.group(2), m2.group(3))
    case_no = _extract_case_no(text or '', filename)
    _, manager = _extract_approval(text or '', date)
    author = _guess_author(title, text, manager)
    return {
        'file': filename,
        'title': title,
        'author': author,
        'date': date,
        'pages': max(1, int(page_count or 1)),
        'caseNo': case_no,
        'manager': manager,
        'snippet': _make_snippet(text),
    }


def split_pages_text(text):
    """'[1쪽]\n...\n[2쪽]\n...' 형식의 텍스트를 쪽 문자열 목록으로 나눈다."""
    parts = re.split(r'(?m)^\[(\d+)쪽\]\s*\n?', text or '')
    if len(parts) <= 1:
        return [text] if (text or '').strip() else []
    pages = []
    for i in range(1, len(parts), 2):
        pages.append(parts[i + 1])
    return pages


def parse_merged_pdf(filename, pages):
    """하나로 합철된 사건기록 PDF 의 쪽별 텍스트 목록 → 문서 경계·기록명·작성자·작성일·쪽수 + AI용 쪽 발췌."""
    if not pages:
        return {'caseNo': _extract_case_no('', filename), 'manager': '', 'totalPages': 0, 'items': [], 'pageDigests': []}

    starts = [0]
    titles = [guess_doc_title(pages[0]) or clean_record_title(filename, pages[0])]
    for i in range(1, len(pages)):
        pg = pages[i] or ''
        lines = [l.strip() for l in pg.split('\n') if l.strip()]
        head = '\n'.join(lines[:10])
        tail = '\n'.join(lines[-3:])
        doc_title = guess_doc_title(head)
        page_one = bool(re.search(r'(?:^|\s)[-\-–]\s*1\s*[-\-–](?:\s|$)|(?:^|\s)1\s*/\s*\d+\s*$', tail))
        prev_title = titles[-1]
        is_new = False
        if doc_title and (doc_title != prev_title or page_one or re.search(r'별지\s*제\s*\d+\s*호|제\s*목\s*[:：]?|사건번호', head)):
            is_new = True
        elif page_one:
            is_new = True
        if is_new:
            starts.append(i)
            titles.append(doc_title or '제출자료')

    items = []
    case_no = ''
    manager = ''
    for idx, st in enumerate(starts):
        en = starts[idx + 1] if idx + 1 < len(starts) else len(pages)
        chunk = '\n'.join(pages[st:en])
        if not case_no:
            case_no = _extract_case_no(chunk, filename)
        if not manager:
            _, manager = _extract_approval(chunk)
        dt = find_date(chunk[:1200], ignore_revision=True) or find_date(chunk[-800:], prefer_last=True, ignore_revision=True)
        items.append({
            'title': titles[idx],
            'author': _guess_author(titles[idx], chunk, manager),
            'date': dt,
            'startPage': st + 1,
            'endPage': en,
            'pages': en - st,
        })
    # AI 문서 경계 분석용 쪽별 짧은 발췌(최대 160쪽까지 압축. 80쪽 초과는 발췌 길이를 줄여 토큰을 아낀다)
    max_ai_pages = 160
    if len(pages) <= 25:
        per_head, per_tail = 260, 100
    elif len(pages) <= 80:
        per_head, per_tail = 160, 70
    else:
        per_head, per_tail = 100, 40
    digests = [{'page': i + 1, 'snippet': _make_snippet(pg, per_head, per_tail)} for i, pg in enumerate(pages[:max_ai_pages])]
    return {
        'caseNo': case_no or _extract_case_no('', filename),
        'manager': manager,
        'totalPages': len(pages),
        'truncated': len(pages) > max_ai_pages,
        'items': items,
        'pageDigests': digests,
    }


# ================= AI 조사기록목록 분석 (Ollama 로컬 모델) =================

PREFERRED_MODELS = ['gemma4:26b-a4b-it-qat', 'gemma4:12b-it-qat', 'qwen3.5:9b', 'qwen3:14b', 'qwen3:8b']


def _pick_ollama_model(ollama_url, requested=None):
    if requested:
        return requested
    with urllib.request.urlopen(ollama_url.rstrip('/') + '/api/tags', timeout=4) as r:
        have = [m.get('name', '') for m in json.load(r).get('models', [])]
    if not have:
        return ''
    for cand in PREFERRED_MODELS:
        if cand in have:
            return cand
    return next((m for m in have if '-vl' not in m), have[0])


# Ollama Go 백엔드는 JSON 스키마 properties 를 map[string]any 알파벳순으로 재정렬하므로
# 번호 접두사(s1~s3, i1~i5)로 알파벳순 = 인과 순서(사건번호→조사관→목록, 쪽범위→제목→작성자→날짜)를 강제한다.
_FILES_SCHEMA = {
    'type': 'object',
    'properties': {
        's1_caseNo': {'type': 'string'},
        's2_investigator': {'type': 'string'},
        's3_items': {
            'type': 'array',
            'items': {
                'type': 'object',
                'properties': {
                    'i1_idx': {'type': 'integer'},
                    'i2_title': {'type': 'string'},
                    'i3_author': {'type': 'string'},
                    'i4_date': {'type': 'string'},
                },
                'required': ['i1_idx', 'i2_title', 'i3_author', 'i4_date'],
            },
        },
    },
    'required': ['s1_caseNo', 's2_investigator', 's3_items'],
}

_MERGED_SCHEMA = {
    'type': 'object',
    'properties': {
        's1_caseNo': {'type': 'string'},
        's2_investigator': {'type': 'string'},
        's3_items': {
            'type': 'array',
            'items': {
                'type': 'object',
                'properties': {
                    'i1_startPage': {'type': 'integer'},
                    'i2_endPage': {'type': 'integer'},
                    'i3_title': {'type': 'string'},
                    'i4_author': {'type': 'string'},
                    'i5_date': {'type': 'string'},
                },
                'required': ['i1_startPage', 'i2_endPage', 'i3_title', 'i4_author', 'i5_date'],
            },
        },
    },
    'required': ['s1_caseNo', 's2_investigator', 's3_items'],
}


def _env_pos_int(name):
    raw = (os.environ.get(name) or '').strip()
    try:
        v = int(raw)
        return v if v > 0 else None
    except ValueError:
        return None


def _pick_key(d, primary, legacy, default=None):
    """번호 키와 기존 키를 모두 호환해 꺼낸다(0 같은 거짓 값도 primary 우선으로 보존)."""
    if primary in d and d[primary] is not None:
        return d[primary]
    if legacy in d and d[legacy] is not None:
        return d[legacy]
    return default


def _call_ollama_json(ollama_url, model, system_prompt, user_prompt, timeout=900, schema=None):
    """CPU 전용 PC 에서도 긴 PDF 분석이 시간 초과로 끊기지 않도록 스트리밍으로 JSON 응답을 모은다."""
    options = {'temperature': 0, 'num_predict': 2048}
    # 대화창(web/index.html)과 같은 컨텍스트 길이·스레드 수를 보내야 이미 올라간 모델을 재로드(1~2분 멈춤)하지 않는다.
    ctx = _env_pos_int('OLLAMA_CONTEXT_LENGTH')
    if ctx:
        options['num_ctx'] = ctx
    threads = _env_pos_int('LOCAL_AI_THREADS')
    if threads:
        options['num_thread'] = threads
    body = {
        'model': model,
        'messages': [
            {'role': 'system', 'content': system_prompt},
            {'role': 'user', 'content': user_prompt},
        ],
        'stream': True,
        'think': False,
        'format': schema or 'json',
        'options': options,
    }
    req = urllib.request.Request(
        ollama_url.rstrip('/') + '/api/chat',
        json.dumps(body).encode('utf-8'),
        {'Content-Type': 'application/json'},
    )
    chunks = []
    with urllib.request.urlopen(req, timeout=timeout) as r:
        for raw_line in r:
            line = raw_line.decode('utf-8', errors='replace').strip()
            if not line:
                continue
            j = json.loads(line)
            if j.get('error'):
                raise RuntimeError(j['error'])
            piece = (j.get('message') or {}).get('content') or ''
            if piece:
                chunks.append(piece)
    raw = ''.join(chunks)
    # 혹시 코드펜스가 섞여 나와도 안전하게 JSON 객체만 꺼낸다
    m = re.search(r'\{.*\}', raw, re.S)
    return json.loads(m.group(0) if m else raw)


def _normalize_merged_ranges(items, total_pages):
    """AI 가 돌려준 문서 쪽 범위(startPage~endPage)의 겹침·누락·역전을 정리해 1..total_pages 로 빈틈없이 맞춘다."""
    if not items or total_pages <= 0:
        return []
    cleaned = []
    for x in items:
        try:
            st = max(1, min(total_pages, int(_pick_key(x, 'i1_startPage', 'startPage', 1) or 1)))
            en = max(st, min(total_pages, int(_pick_key(x, 'i2_endPage', 'endPage', st) or st)))
        except (TypeError, ValueError):
            st, en = 1, 1
        title = str(_pick_key(x, 'i3_title', 'title', '') or '').strip() or '제출자료'
        author = str(_pick_key(x, 'i4_author', 'author', '') or '').strip()
        date = _norm_ai_date(_pick_key(x, 'i5_date', 'date', ''))
        cleaned.append({
            'title': title,
            'author': author,
            'date': date,
            'startPage': st,
            'endPage': en,
        })
    cleaned.sort(key=lambda r: (r['startPage'], r['endPage']))
    out = []
    cursor = 1
    for r in cleaned:
        if cursor > total_pages:
            break
        st = r['startPage']
        en = r['endPage']
        if st > cursor:
            # 앞 문서와 사이에 빈 쪽이 생기면 앞 문서 끝을 늘리거나 미분류 구간으로 메운다
            if out:
                out[-1]['endPage'] = st - 1
                out[-1]['pages'] = out[-1]['endPage'] - out[-1]['startPage'] + 1
            else:
                out.append({'title': '제출자료', 'author': '', 'date': '', 'startPage': cursor, 'endPage': st - 1, 'pages': st - cursor})
        elif st < cursor:
            st = cursor
        if en < st:
            continue
        out.append({**r, 'startPage': st, 'endPage': en, 'pages': en - st + 1})
        cursor = en + 1
    if cursor <= total_pages:
        if out:
            out[-1]['endPage'] = total_pages
            out[-1]['pages'] = out[-1]['endPage'] - out[-1]['startPage'] + 1
        else:
            out.append({'title': '제출자료', 'author': '', 'date': '', 'startPage': 1, 'endPage': total_pages, 'pages': total_pages})
    return out


def _norm_ai_date(val):
    s = str(val or '').strip()
    if not s:
        return ''
    return find_date(s, ignore_revision=True) or s


def ai_analyze_records(mode, payload, ollama_url='http://127.0.0.1:11434', model=None):
    """로컬 Ollama 모델로 조사기록목록의 기록명·작성자(제출자)·작성일·문서 경계를 분석한다."""
    try:
        chosen = _pick_ollama_model(ollama_url, model)
        if not chosen:
            return {'ok': False, 'error': '설치된 로컬 AI 모델이 없습니다'}
    except Exception as e:
        return {'ok': False, 'error': '로컬 AI(Ollama)에 연결할 수 없습니다: %s' % e}

    if mode == 'files':
        items_in = payload.get('items') or []
        if not items_in:
            return {'ok': False, 'error': '분석할 파일이 없습니다'}
        sys_p = (
            '너는 조사·감사 사건의 조사기록목록 작성 도우미다. '
            '반드시 지정된 JSON 객체 하나만 출력하라. 설명·마크다운을 쓰지 마라.\n'
            '출력 형식: {"s1_caseNo":"8자리 사건번호 또는 빈문자","s2_investigator":"담당 조사관 성명 또는 빈문자",'
            '"s3_items":[{"i1_idx":0,"i2_title":"기록명","i3_author":"작성자(제출자)","i4_date":"YYYY. M. D."}]}\n'
            '규칙:\n'
            '1) i2_title: 공식 기록명(예: 신고서, 신고인 제출자료(녹취록), 신고인 문답조서, 관계기관 회신자료, 사전조사 결과보고서). 파일명 앞 번호·확장자는 뺀다.\n'
            '2) i3_author: 작성자 또는 제출자(예: 신고인 김가명, 신고인(익명), 피신고인 박가명, 가상기관, 조사관 이조사). 모르면 빈문자.\n'
            '3) i4_date: 작성일·제출일·신고일·결재일을 "YYYY. M. D." 형식으로. 서식 머리글의 <개정 2026. 4. 23.> 같은 개정일은 절대 쓰지 마라.\n'
            '4) 주어진 모든 i1_idx를 빠짐없이 순서대로 포함하라.'
        )
        chunks = []
        for i, it in enumerate(items_in):
            idx = int(it.get('idx', i))
            fname = str(it.get('file') or '')
            pgs = int(it.get('pages') or 1)
            snip = str(it.get('snippet') or '')[:700]
            chunks.append(f'[{idx}번 파일] 파일명: {fname} (총 {pgs}쪽)\n{snip}')
        user_p = '아래 사건기록 파일 목록을 분석해 조사기록목록 JSON을 만들어라.\n\n' + '\n\n---\n\n'.join(chunks)
        try:
            res = _call_ollama_json(ollama_url, chosen, sys_p, user_p, schema=_FILES_SCHEMA)
        except Exception as e:
            return {'ok': False, 'error': 'AI 분석 중 오류: %s' % e}
        out_items = []
        raw_list = _pick_key(res, 's3_items', 'items', []) or []
        for x in raw_list:
            if not isinstance(x, dict):
                continue
            try:
                item_idx = int(_pick_key(x, 'i1_idx', 'idx', len(out_items)))
            except (TypeError, ValueError):
                item_idx = len(out_items)
            out_items.append({
                'idx': item_idx,
                'title': str(_pick_key(x, 'i2_title', 'title', '') or '').strip(),
                'author': str(_pick_key(x, 'i3_author', 'author', '') or '').strip(),
                'date': _norm_ai_date(_pick_key(x, 'i4_date', 'date', '')),
            })
        case_no = res.get('s1_caseNo') or res.get('caseNo') or ''
        investigator = res.get('s2_investigator') or res.get('investigator') or ''
        return {
            'ok': True,
            'model': chosen,
            'caseNo': re.sub(r'\D', '', str(case_no))[:8],
            'investigator': str(investigator).strip(),
            'items': out_items,
        }

    if mode == 'merged':
        digests = payload.get('pageDigests') or []
        total_pages = int(payload.get('totalPages') or len(digests) or 0)
        if not digests or total_pages <= 0:
            return {'ok': False, 'error': '분석할 PDF 쪽 내용이 없습니다'}
        sys_p = (
            '너는 조사·감사 사건의 조사기록목록 작성 도우미다. '
            '하나로 합철된 사건기록 PDF의 쪽별 발췌를 보고 서로 다른 문서의 시작·끝 쪽을 나눠 JSON 객체 하나만 출력하라.\n'
            '출력 형식: {"s1_caseNo":"8자리 사건번호 또는 빈문자","s2_investigator":"담당 조사관 성명 또는 빈문자",'
            '"s3_items":[{"i1_startPage":1,"i2_endPage":2,"i3_title":"기록명","i4_author":"작성자(제출자)","i5_date":"YYYY. M. D."}]}\n'
            '규칙:\n'
            '1) 1쪽부터 마지막 쪽까지 각 문서의 i1_startPage~i2_endPage가 빠지거나 겹치지 않게 이어지도록 나눠라.\n'
            '2) i3_title: 공식 기록명(예: 신고서, 신고인 제출자료, 신고인 문답조서, 관계기관 회신자료, 사전조사 결과보고서).\n'
            '3) i4_author: 작성자 또는 제출자(예: 신고인 김가명, 신고인(익명), 가상기관, 조사관 이조사). 모르면 빈문자.\n'
            '4) i5_date: 문서 작성일·제출일·신고일을 "YYYY. M. D." 형식으로(서식 개정일 <개정 ...> 제외).'
        )
        lines = [f'파일명: {payload.get("filename") or "사건기록.pdf"} (전체 {total_pages}쪽)']
        for d in digests:
            lines.append(f'[{d.get("page")}쪽]\n{str(d.get("snippet") or "")[:360]}')
        user_p = '\n\n'.join(lines)
        try:
            res = _call_ollama_json(ollama_url, chosen, sys_p, user_p, schema=_MERGED_SCHEMA)
        except Exception as e:
            return {'ok': False, 'error': 'AI 분석 중 오류: %s' % e}
        raw_list = _pick_key(res, 's3_items', 'items', []) or []
        raw_items = [x for x in raw_list if isinstance(x, dict)]
        out_items = _normalize_merged_ranges(raw_items, total_pages)
        if not out_items:
            return {'ok': False, 'error': 'AI가 문서 목록을 추출하지 못했습니다'}
        case_no = res.get('s1_caseNo') or res.get('caseNo') or ''
        investigator = res.get('s2_investigator') or res.get('investigator') or ''
        return {
            'ok': True,
            'model': chosen,
            'caseNo': re.sub(r'\D', '', str(case_no))[:8],
            'investigator': str(investigator).strip(),
            'items': out_items,
        }

    return {'ok': False, 'error': '알 수 없는 분석 방식입니다'}


# ================= 사건 검토위원회 결과보고(붙임 1) 파싱 =================

class _SimpleTableParser(HTMLParser):
    """HTML <table> 에서 행·셀 텍스트를 줄바꿈 포함해 추출한다."""

    def __init__(self):
        super().__init__()
        self.tables = []
        self._depth = 0
        self._rows = None
        self._row = None
        self._cell = None

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t == 'table':
            self._depth += 1
            if self._depth == 1:
                self._rows = []
        elif self._depth == 1 and t == 'tr':
            self._row = []
        elif self._depth == 1 and t in ('td', 'th'):
            self._cell = []
        elif self._cell is not None and t in ('br', 'p', 'div', 'li'):
            self._cell.append('\n')

    def handle_endtag(self, tag):
        t = tag.lower()
        if t == 'table':
            if self._depth == 1 and self._rows is not None:
                self.tables.append(self._rows)
                self._rows = None
            self._depth = max(0, self._depth - 1)
        elif self._depth == 1 and t == 'tr':
            if self._row is not None and self._rows is not None:
                self._rows.append(self._row)
            self._row = None
        elif self._depth == 1 and t in ('td', 'th'):
            if self._cell is not None and self._row is not None:
                self._row.append(''.join(self._cell))
            self._cell = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)


def _clean_md_cell(cell):
    s = re.sub(r'<br\s*/?>', '\n', cell or '', flags=re.I)
    s = html.unescape(s)
    s = re.sub(r'\*\*(.+?)\*\*', r'\1', s)
    s = re.sub(r'\\([~*_\-\\|[\]()#+.!])', r'\1', s)
    lines = [ln.strip() for ln in s.replace('\r', '').split('\n')]
    return '\n'.join(lines).strip()


def _split_gfm_cells(line):
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|') and not s.endswith('\\|'):
        s = s[:-1]
    cells, buf, esc = [], [], False
    for ch in s:
        if esc:
            buf.append('\\' + ch)
            esc = False
        elif ch == '\\':
            esc = True
        elif ch == '|':
            cells.append(''.join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    if esc:
        buf.append('\\')
    cells.append(''.join(buf).strip())
    return cells


def _extract_md_tables(text):
    tables = []
    if '<table' in (text or '').lower():
        p = _SimpleTableParser()
        p.feed(text)
        for rows in p.tables:
            cleaned = [[_clean_md_cell(c) for c in r] for r in rows]
            if cleaned:
                tables.append(cleaned)
    cur = []
    for raw in (text or '').replace('\r', '').split('\n'):
        ln = raw.strip()
        if ln.startswith('|') and '|' in ln[1:]:
            cells = _split_gfm_cells(ln)
            if all(re.fullmatch(r':?-{2,}:?', c.strip()) or not c.strip() for c in cells):
                continue
            cur.append([_clean_md_cell(c) for c in cells])
        else:
            if cur:
                tables.append(cur)
                cur = []
    if cur:
        tables.append(cur)
    return tables

