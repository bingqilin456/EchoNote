"""从人工确认的命题出题、判答，并用图谱原文校验每条批注。"""

from __future__ import annotations

import json
import re
import sqlite3
from uuid import uuid4

from . import course_samples, db, graph, repo, validate
from .clean import CleanError
from .learning_ai import PracticeAI
from .normalize import normalize_text


class PracticeError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def graph_version(con: sqlite3.Connection, doc_id: str) -> str:
    row = con.execute(
        'SELECT graph_version FROM graph_version WHERE doc_id = ?'
        ' ORDER BY CAST(SUBSTR(graph_version, 4) AS INTEGER) DESC LIMIT 1', (doc_id,),
    ).fetchone()
    if row is None:
        raise PracticeError('找不到已建图的材料，请重新导入。', 404)
    return row['graph_version']


def list_candidates(con: sqlite3.Connection, doc_id: str) -> list[dict]:
    version = graph_version(con, doc_id)
    rows = con.execute(
        'SELECT p.proposition_id, p.statement, p.kind, p.evidence_type, p.review_status,'
        ' e.*, u.source_locator, u.content, r.previous_id'
        ' FROM proposition p JOIN evidence e ON e.proposition_id = p.proposition_id'
        ' JOIN knowledge_unit u ON u.unit_id = e.unit_id AND u.doc_id = p.doc_id'
        ' JOIN source_doc d ON d.doc_id = p.doc_id AND d.doc_version = u.doc_version'
        ' LEFT JOIN proposition_revision r ON r.current_id = p.proposition_id'
        " WHERE p.doc_id = ? AND p.review_status IN ('validated', 'approved')"
        " AND u.quality <> 'unusable' AND NOT EXISTS"
        " (SELECT 1 FROM proposition_revision h WHERE h.previous_id = p.proposition_id)"
        " AND p.duplicate_of IS NULL AND p.evidence_type = 'explicit' AND e.check_status = 'ok'"
        ' ORDER BY u.order_index, e.span_start, p.proposition_id, e.evidence_id', (doc_id,),
    )
    candidates = {}
    for row in rows:
        objective_id = row['proposition_id']
        if objective_id in candidates or (not row['previous_id'] and row['statement'] not in row['quote']):
            continue
        if validate.check_evidence_row(con, row)[0] == 'ok':
            candidates[objective_id] = {
                'id': objective_id, 'label': row['statement'], 'kind': row['kind'],
                'graphVersion': version, 'edited': bool(row['previous_id']),
                'evidenceType': row['evidence_type'], 'reviewStatus': row['review_status'],
                'evidence': graph.citation(row),
            }
    return list(candidates.values())


def edit_objective(con: sqlite3.Connection, doc_id: str, objective_id: str, *, version: str,
                   evidence_id: str, statement: str, quote: str, kind: str, ai: PracticeAI | None) -> dict:
    def current():
        if graph_version(con, doc_id) != version:
            raise PracticeError('图谱已更新，请重新打开材料后再编辑。', 409)
        items = list_candidates(con, doc_id)
        target = next((obj for obj in items if obj['id'] == objective_id), None)
        if not target or target['evidence']['evidenceId'] != evidence_id:
            raise PracticeError('重点或原文已更新，请重新打开材料。', 409)
        if any(obj['id'] != objective_id and obj['label'] == statement for obj in items):
            raise PracticeError('材料中已有相同重点，请直接选择该条。')
        return target

    statement, quote = statement.strip(), quote.strip()
    before = current()
    ev = before['evidence']
    context = ev['context']
    if not statement or not quote or not re.search(r'\w', statement):
        raise PracticeError('请填写重点和对应的原文。')
    if (statement, quote, kind) == (before['label'], ev['quote'], before['kind']):
        return before
    # 服务端根据原段落重新定位，不接受客户端指定的偏移或跨段引用。
    left, right = ev['charSpan']
    start = left if quote == ev['quote'] else context.find(quote)
    end = start + len(quote)
    if start < 0 or start >= right or end <= left or (quote != ev['quote'] and context.find(quote, start + 1) >= 0):
        raise PracticeError('引文须是原段落中可唯一定位的连续原话，并与当前引文重叠。')
    if ai:
        try:
            supported = ai.check_edit(statement, quote, context)
        except CleanError as exc:
            raise PracticeError('暂时无法核对修改，原重点未改变，请重试。', 503) from exc
        if not supported:
            raise PracticeError('引文不足以支持修改后的重点，请核对条件、否定词和因果方向。')
    elif statement != quote or (start and context[start - 1] not in '。！？；\n') or (
        end < len(context) and context[end - 1] not in '。！？；' and context[end] not in '。！？；\n'
    ):
        raise PracticeError('本地规则模式下请使用完整原句，并保持重点与引文一致。改写需启用 AI。')

    with con:
        con.execute('BEGIN IMMEDIATE')
        if current() != before:
            raise PracticeError('核对期间重点或原文发生了变化，请刷新重试。', 409)
        new_id = db.short_id('p', doc_id, objective_id, kind, statement, quote)
        new_ev = db.short_id('e', new_id, ev['unitId'], start, end, quote)
        con.execute(
            "INSERT INTO proposition (proposition_id,doc_id,statement,kind,review_status,created_at)"
            " VALUES (?,?,?,?,'candidate',?)", (new_id, doc_id, statement, kind, db.now()),
        )
        con.execute(
            "INSERT INTO evidence (evidence_id,unit_id,proposition_id,quote,span_start,span_end,doc_version,created_at)"
            " VALUES (?,?,?,?,?,?,?,?)", (new_ev, ev['unitId'], new_id, quote, start, end, ev['docVersion'], db.now()),
        )
        row = con.execute('SELECT * FROM evidence WHERE evidence_id=?', (new_ev,)).fetchone()
        if validate.check_evidence_row(con, row)[0] != 'ok':
            raise PracticeError('修改后的引文未通过原文核验。', 409)
        con.execute("UPDATE evidence SET check_status='ok' WHERE evidence_id=?", (new_ev,))
        con.execute("UPDATE proposition SET review_status='validated' WHERE proposition_id=?", (new_id,))
        con.execute('INSERT INTO proposition_revision (previous_id,current_id) VALUES (?,?)', (objective_id, new_id))
        con.execute(
            "INSERT INTO review_log (entity_kind,entity_id,action,before_json,after_json,operator,created_at)"
            " VALUES ('proposition',?,'edit',?,?,'web',?)",
            (objective_id, json.dumps({'id': objective_id, 'evidenceId': evidence_id}),
             json.dumps({'id': new_id, 'evidenceId': new_ev}), db.now()),
        )
        repo.create_graph_version(con, doc_id, commit=False)
        return next(o for o in list_candidates(con, doc_id) if o['id'] == new_id)


def lock_objectives(con: sqlite3.Connection, doc_id: str, objective_ids: list[str]) -> dict:
    if not objective_ids or len(set(objective_ids)) != len(objective_ids):
        raise PracticeError('请至少选择一个复习重点，同一条重点只能选择一次。')

    with con:
        con.execute('BEGIN IMMEDIATE')
        return _lock(con, doc_id, objective_ids)


def _lock(con: sqlite3.Connection, doc_id: str, objective_ids: list[str]) -> dict:
    version = graph_version(con, doc_id)
    available = {item['id']: item for item in list_candidates(con, doc_id)}
    if any(objective_id not in available for objective_id in objective_ids):
        raise PracticeError('所选重点不属于这份材料，或其原文证据已失效。')
    selected = [available[objective_id] for objective_id in objective_ids]
    contexts = graph.Graph(con, doc_id, selected).contexts()
    for objective in selected:
        if objective['id'] in contexts:
            objective['relations'] = contexts[objective['id']]
        repo.confirm_objective(con, objective['id'], 'web')
    session_id = uuid4().hex
    con.execute(
        'INSERT INTO practice_session (session_id, doc_id, graph_version, objectives_json, created_at)'
        ' VALUES (?,?,?,?,?)', (session_id, doc_id, version, json.dumps(selected, ensure_ascii=False), db.now()),
    )
    return {'sessionId': session_id, 'graphVersion': version, 'objectiveIds': objective_ids}


DEADLOCK_STATEMENT = '系统发生死锁必须同时满足四个必要条件：互斥、占有并等待、非抢占以及循环等待。'
DEADLOCK_TERMS = {
    '互斥': '互斥', '互斥条件': '互斥',
    '占有并等待': '占有并等待', '持有并等待': '占有并等待', '请求并保持': '占有并等待',
    '请求与保持': '占有并等待', '占有且等待': '占有并等待',
    '非抢占': '非抢占', '不可抢占': '非抢占', '不可剥夺': '非抢占', '不剥夺': '非抢占',
    '循环等待': '循环等待', '环路等待': '循环等待', '环形等待': '循环等待',
}
DEADLOCK_POINTS = tuple(dict.fromkeys(DEADLOCK_TERMS.values()))


def _make_prompt(objective: dict, position: int) -> dict:
    # 本地填空题使用可逐字定位的引文，避免将之前经 AI 复核的改写当成原话。
    statement = objective['evidence']['quote'] if objective.get('edited') else objective['label']
    if statement == DEADLOCK_STATEMENT:
        return {
            'stem': '系统发生死锁必须同时满足哪四个必要条件？请逐项列出。',
            'hint': '分别回想资源访问、持有资源时的请求、资源能否被抢占，以及等待关系。',
            'expected': '、'.join(DEADLOCK_POINTS), 'rule': 'deadlock_conditions',
        }

    sentence = statement.rstrip('。！？；.!?;')
    key = objective['evidence']['sourceLocator'].get('cloze')
    if key and key in sentence and not objective.get('edited'):
        stem = course_samples.term_pattern(key).sub('【　　】', sentence)
        return {'stem': f'请按原文填空：{stem}', 'hint': '回忆原笔记中的表达。',
                'expected': key, 'rule': 'cloze'}
    split = re.search(r'[：:，,；;](?=[^：:，,；;]{5,}$)', sentence)
    if split:
        offset = split.end()
        prefix, expected = sentence[:offset], sentence[offset:].strip()
        if expected not in prefix:
            return {
                'stem': f'请补全这条笔记：{prefix}【　　】',
                'hint': '回想原句中紧接上半句的内容。', 'expected': expected, 'rule': 'cloze',
            }
    headings = objective['evidence']['sourceLocator'].get('heading_path', [])
    topic = ' / '.join(headings[-2:]) or '本份材料'
    return {
        'stem': f'请回忆「{topic}」中你确认的第 {position} 条重点，写出完整陈述。',
        'hint': '回想命题中提到的条件、原因或区别。', 'expected': sentence, 'rule': 'cloze',
    }


def _session(con: sqlite3.Connection, session_id: str) -> sqlite3.Row:
    session = con.execute(
        'SELECT s.*, d.title, r.parent_id FROM practice_session s JOIN source_doc d USING(doc_id)'
        ' LEFT JOIN practice_retry r USING(session_id) WHERE s.session_id = ?', (session_id,)
    ).fetchone()
    if session is None:
        raise PracticeError('找不到练习会话。', 404)
    return session


def _questions(con: sqlite3.Connection, session_id: str) -> list[sqlite3.Row]:
    return con.execute(
        'SELECT * FROM practice_question WHERE session_id = ? ORDER BY position', (session_id,),
    ).fetchall()


def history(con: sqlite3.Connection) -> list[dict]:
    # 未生成题目的会话也允许继续，列表只返回进度。
    return [dict(row) for row in con.execute(
        """SELECT s.session_id AS sessionId, s.created_at AS createdAt, s.doc_id AS docId,
                  d.title AS docName, r.parent_id AS parentId, json_array_length(s.objectives_json) AS total,
                  COUNT(q.question_id) AS generated, COUNT(q.grade_json) AS answered
           FROM practice_session s JOIN source_doc d USING(doc_id)
           LEFT JOIN practice_retry r USING(session_id) LEFT JOIN practice_question q USING(session_id)
           GROUP BY s.session_id ORDER BY s.created_at DESC, s.rowid DESC"""
    )]


def _weak(grade: dict) -> bool:
    return grade['skipped'] or grade['verdict'] in ('partially_correct', 'incorrect')


def retry(con: sqlite3.Connection, session_id: str) -> dict:
    """重新核验再练目标和当前关系，不复制历史评分。"""
    with con:
        con.execute('BEGIN IMMEDIATE')
        session = _session(con, session_id)
        weak = []
        for row in _questions(con, session_id):
            if not row['grade_json']:
                raise PracticeError('请先完成本轮已有的题目。', 409)
            if _weak(json.loads(row['grade_json'])):
                weak.append(json.loads(row['prompt_json'])['objective'])
        if not weak:
            raise PracticeError('这轮没有答错、部分正确或跳过的题目。', 409)
        if any(con.execute('SELECT 1 FROM proposition_revision WHERE previous_id=?', (obj['id'],)).fetchone()
               for obj in weak):
            raise PracticeError('本轮有重点已被修订，请从材料中重新勾选新版重点。旧记录可继续回看。', 409)
        if any(_verified_citation(con, session['doc_id'], obj) is None for obj in weak):
            raise PracticeError('重点的原文已变化，请重新确认重点。', 409)
        locked = _lock(con, session['doc_id'], [obj['id'] for obj in weak])
        con.execute('INSERT INTO practice_retry (session_id, parent_id) VALUES (?,?)',
                    (locked['sessionId'], session_id))
        return locked


def _previous(con: sqlite3.Connection, session: sqlite3.Row) -> dict:
    if not session['parent_id']:
        return {}
    previous = {}
    for row in _questions(con, session['parent_id']):
        prompt = json.loads(row['prompt_json'])
        previous[prompt['objective']['id']] = {
            'stem': prompt['stem'], 'answer': row['answer_text'], 'grade': json.loads(row['grade_json']),
        }
    return previous


def resume(con: sqlite3.Connection, session_id: str) -> dict:
    session = _session(con, session_id)
    questions = _questions(con, session_id)
    data = _public_questions(session, questions)
    previous = _previous(con, session)
    for public, row in zip(data['questions'], questions):
        if row['grade_json'] is not None:
            public['answer'] = row['answer_text']
            public['grade'] = json.loads(row['grade_json'])
            # 再练题提交前不返回上轮的答案和批注。
            if public['objectiveId'] in previous:
                public['previous'] = previous[public['objectiveId']]
    return {**data, 'docId': session['doc_id'], 'docName': session['title'],
            'createdAt': session['created_at'], 'parentId': session['parent_id']}


def generate(con: sqlite3.Connection, session_id: str, ai: PracticeAI | None = None, *, local_only: bool = False) -> dict:
    session = _session(con, session_id)
    objectives = json.loads(session['objectives_json'])
    questions = _questions(con, session_id)
    existing = {row['position'] for row in questions}
    missing = [obj for i, obj in enumerate(objectives, 1) if i not in existing]
    if missing and (ai or local_only or not questions):
        _check_objective_evidence(con, session['doc_id'], missing)
        if ai and not local_only:
            previous = _previous(con, session)
            drafts = ai.generate([
                {**obj, 'previousStem': previous[obj['id']]['stem']} if obj['id'] in previous else obj
                for obj in missing
            ])
        else:
            drafts = {obj['id']: _make_prompt(obj, i) for i, obj in enumerate(objectives, 1) if i not in existing}
            if local_only:
                for draft in drafts.values():
                    draft['localOnly'] = True
        with con:
            con.execute('BEGIN IMMEDIATE')
            # 模型调用期间可能有另一个请求已补齐部分题目，保留先写入的题和作答。
            existing = {row['position'] for row in _questions(con, session_id)}
            ready = [(i, obj) for i, obj in enumerate(objectives, 1)
                     if i not in existing and obj['id'] in drafts]
            _check_objective_evidence(con, session['doc_id'], [obj for _, obj in ready])
            for position, objective in ready:
                prompt = {**drafts[objective['id']], 'objective': objective}
                con.execute(
                    'INSERT INTO practice_question (question_id, session_id, position, prompt_json) VALUES (?,?,?,?)',
                    (uuid4().hex, session_id, position, json.dumps(prompt, ensure_ascii=False)),
                )
            questions = _questions(con, session_id)
    if not questions:
        raise PracticeError('AI 未能生成通过原文复核的题目，请重试。', 503)

    return _public_questions(session, questions)


def _public_questions(session: sqlite3.Row, questions: list[sqlite3.Row]) -> dict:
    objectives = json.loads(session['objectives_json'])
    public = []
    for row in questions:
        prompt = json.loads(row['prompt_json'])
        objective = prompt['objective']
        question = {
            'questionId': row['question_id'], 'objectiveId': objective['id'],
            'type': objective['kind'], 'stem': prompt['stem'], 'hint': prompt['hint'],
            'origin': prompt.get('origin', 'rules'),
        }
        relation = objective['evidence'].get('sourceLocator', {}).get('relationType')
        if relation and not objective.get('edited'):
            question['relationType'] = relation
        if prompt.get('localOnly'):
            question['localOnly'] = True
        public.append(question)
    covered = {item['objectiveId'] for item in public}
    return {'sessionId': session['session_id'], 'graphVersion': session['graph_version'], 'questions': public,
            'objectiveIds': [obj['id'] for obj in objectives],
            'missingObjectiveIds': [obj['id'] for obj in objectives if obj['id'] not in covered]}


def _check_objective_evidence(con: sqlite3.Connection, doc_id: str, objectives: list[dict]) -> None:
    if any(_verified_citation(con, doc_id, objective) is None for objective in objectives):
        raise PracticeError('已确认重点的原文证据失效，请返回重新导入。', 409)
    if any(obj.get('relations') for obj in objectives):
        current = graph.Graph(con, doc_id, objectives).contexts()
        if any(rel not in current[obj['id']] for obj in objectives for rel in obj.get('relations', [])):
            raise PracticeError('关联原文或审核状态已变更，请重新确认重点。', 409)


def _verified_citation(con: sqlite3.Connection, doc_id: str, objective: dict) -> dict | None:
    snapshot = objective['evidence']
    row = con.execute(
        'SELECT e.*, u.source_locator, u.content FROM usable_proposition p'
        ' JOIN evidence e ON e.proposition_id = p.proposition_id'
        ' JOIN knowledge_unit u ON u.unit_id = e.unit_id AND u.doc_id = p.doc_id'
        " WHERE p.doc_id = ? AND p.proposition_id = ? AND p.statement = ?"
        " AND p.is_objective = 1 AND p.duplicate_of IS NULL AND e.evidence_id = ? AND e.check_status = 'ok'",
        (doc_id, objective['id'], objective['label'], snapshot['evidenceId']),
    ).fetchone()
    if row and validate.check_evidence_row(con, row)[0] == 'ok' and graph.citation(row) == snapshot:
        return snapshot
    return None


def _compare(prompt: dict, answer: str) -> tuple[str, str]:
    answer = normalize_text(answer).rstrip('。！？；.!?;')
    if prompt['rule'] == 'deadlock_conditions':
        if re.fullmatch(r'(?:只要|只需|仅需)(?:满足)?互斥(?:就|便|即)(?:一定|必然)?(?:会)?(?:发生|产生)死锁', answer):
            return 'incorrect', '回答把互斥当成了足以产生死锁的条件。原文要求四个必要条件同时成立。'
        answer = re.sub(
            r'^(?:(?:系统)?发生死锁必须同时满足|死锁的)?(?:四个)?必要条件(?:是|为|包括|[：:])\s*[：:]?\s*',
            '', answer,
        )
        answer = re.sub(r'(?:^|\n)\s*[1-4][.、）)]\s*', '\n', answer).strip()
        parts = [part.strip() for part in re.split(r'\s*(?:[、，,；;及\n]|以及|和)\s*', answer)]
        if parts and all(part in DEADLOCK_TERMS for part in parts):
            stated = {DEADLOCK_TERMS[part] for part in parts}
            missing = [point for point in DEADLOCK_POINTS if point not in stated]
            if missing:
                return 'partially_correct', f'已写出 {len(stated)} 个条件，还缺少{"、".join(missing)}。'
            return 'correct', '回答列出了原文要求同时满足的四个必要条件。'
    elif answer in (prompt['expected'], prompt['objective']['label'].rstrip('。！？；.!?;')):
        return 'correct', '回答与已确认的原文一致。'
    return 'unanswerable', '当前规则无法可靠判断这段回答。请对照已校验的原文自行核对。'


def _question(con: sqlite3.Connection, question_id: str) -> sqlite3.Row:
    row = con.execute(
        'SELECT q.*, s.doc_id, s.graph_version FROM practice_question q'
        ' JOIN practice_session s ON s.session_id = q.session_id WHERE q.question_id = ?', (question_id,),
    ).fetchone()
    if row is None:
        raise PracticeError('找不到这道题。', 404)
    return row


def _invalid_citation(reason: str) -> dict:
    return {
        'verdict': 'unanswerable', 'supportStatus': 'uncertain', 'state': 'citation_invalid',
        'citations': [], 'reason': reason,
    }


def _feedback(prompt: dict, evidence: dict, text: str, ai: PracticeAI | None, supplements: dict, audit: dict) -> dict:
    points = prompt.get('referencePoints') or [prompt['expected']]
    citations = [evidence]
    if ai:
        try:
            assessment = ai.assess(prompt, points, evidence, text, supplements)
        except CleanError as exc:
            raise PracticeError('AI 判答暂时不可用，本次回答尚未提交，请重试。', 503) from exc
        verdict, reason = assessment.verdict, assessment.reason
        audit.update(verdict=verdict, reason=reason, sourceId=assessment.source_id,
                     supportIds=assessment.support_ids, checks=assessment.checks)
        if verdict == 'unanswerable':
            return {
                'verdict': verdict, 'supportStatus': 'uncertain', 'state': 'support_uncertain',
                'reason': '当前回答与原文不足以作出可靠判定，本题不计为答错。', 'citations': [evidence],
            }
        if assessment.source_id != evidence['evidenceId']:
            return _invalid_citation('模型批注未引用该题已确认的原文，本题无法判定。')
        if any(key not in supplements for key in assessment.support_ids):
            return _invalid_citation('模型批注使用了未经确认的关联引文，本题无法判定。')
        citations.extend(supplements[key] for key in assessment.support_ids)
        try:
            check = ai.review_support(prompt['stem'], text, assessment, citations)
        except CleanError as exc:
            raise PracticeError('证据复核暂时不可用，回答尚未提交，请重试。', 503) from exc
        audit.update(review=check.status, reviewReason=check.reason)
        if check.status != 'supported':
            return {
                'verdict': 'unanswerable', 'supportStatus': check.status, 'state': 'support_uncertain',
                'reason': '原文未能充分支持这次批注，已暂缓判定，不计为答错。请对照原文核对。',
                'citations': [evidence],
            }
    else:
        if prompt.get('origin') == 'ai':
            raise PracticeError('这道 AI 题需要模型判答。请恢复模型配置后重试。', 503)
        verdict, reason = _compare(prompt, text)
    states = {
        'correct': 'filled_correct', 'partially_correct': 'filled_partial',
        'incorrect': 'filled_incorrect', 'unanswerable': 'support_uncertain',
    }
    return {
        'verdict': verdict, 'reason': reason, 'state': states[verdict], 'citations': citations,
        'supportStatus': 'uncertain' if verdict == 'unanswerable' else 'supported',
        'referencePoints': points,
    }


def submit(
    con: sqlite3.Connection, question_id: str, text: str, skipped: bool, used_hint: bool,
    ai: PracticeAI | None = None,
) -> dict:
    if not skipped and not text.strip():
        raise PracticeError('请先输入回答，或选择跳过。')
    row = _question(con, question_id)
    if row['grade_json'] is not None:
        return json.loads(row['grade_json'])
    prompt = json.loads(row['prompt_json'])
    objective = prompt['objective']
    if prompt.get('localOnly'):
        ai = None
    result = {
        'questionId': question_id, 'propositionId': objective['id'], 'graphVersion': row['graph_version'],
        'skipped': skipped, 'usedHint': used_hint, 'verdict': 'unanswerable', 'supportStatus': 'uncertain',
        'citations': [], 'reason': '本题已跳过，留待复习。', 'state': 'objective_unfilled',
    }
    evidence = None
    audit = {}
    if not skipped:
        evidence = _verified_citation(con, row['doc_id'], objective)
        result['origin'] = 'ai' if ai else 'rules'
        if evidence is None:
            result.update(_invalid_citation('原文证据已失效，本题无法判定。'))
        else:
            supplements = {}
            if ai and objective.get('relations'):
                supplements = graph.Graph(con, row['doc_id'], [objective]).supplements(objective)
            result.update(_feedback(prompt, evidence, text, ai, supplements, audit))

    with con:
        con.execute('BEGIN IMMEDIATE')
        row = _question(con, question_id)
        if row['grade_json'] is not None:
            return json.loads(row['grade_json'])
        invalid = evidence is not None and _verified_citation(con, row['doc_id'], objective) is None
        if len(result['citations']) > 1:
            current = graph.Graph(con, row['doc_id'], [objective]).supplements(objective)
            invalid |= any(current.get(ev['evidenceId']) != ev for ev in result['citations'][1:])
        if invalid:
            result.pop('referencePoints', None)
            result.update(_invalid_citation('原文证据已失效，本题无法判定。'))
        if audit:
            audit['finalState'] = result['state']
            con.execute('INSERT INTO practice_check (question_id, check_json, created_at) VALUES (?,?,?)',
                        (question_id, json.dumps(audit, ensure_ascii=False), db.now()))
            if audit.get('review') == 'supported' and not invalid:
                result['evidenceReviewed'] = True
                result['checks'] = audit['checks']
        if prompt.get('origin') == 'ai' and not invalid and result.get('citations'):
            result['questionRelations'] = prompt['objective'].get('relations', [])
        con.execute(
            'UPDATE practice_question SET answer_text = ?, grade_json = ? WHERE question_id = ?',
            ('' if skipped else text, json.dumps(result, ensure_ascii=False), question_id),
        )
    return result


def review(con: sqlite3.Connection, session_id: str) -> dict:
    session = _session(con, session_id)
    objectives = json.loads(session['objectives_json'])
    questions = _questions(con, session_id)
    counts = dict.fromkeys(('correct', 'partially_correct', 'incorrect', 'unanswerable', 'skipped'), 0)
    states = {}
    weak = set()
    for question in questions:
        objective_id = json.loads(question['prompt_json'])['objective']['id']
        grade = json.loads(question['grade_json']) if question['grade_json'] else None
        states[objective_id] = grade['state'] if grade else 'objective_unfilled'
        if grade:
            if _weak(grade):
                weak.add(objective_id)
            counts['skipped' if grade['skipped'] else grade['verdict']] += 1
    # 重点文本可能就是答案，未交卷时仅提供进度。
    finished = bool(questions) and sum(counts.values()) == len(questions)
    return {
        'sessionId': session_id, 'graphVersion': session['graph_version'], 'counts': counts,
        'coveredObjectives': len(questions), 'totalObjectives': len(objectives),
        'retryObjectiveIds': [obj['id'] for obj in objectives if obj['id'] in weak],
        'items': [
            {'objectiveId': obj['id'],
             'label': obj['label'] if finished else '',
             'state': states.get(obj['id'], 'objective_not_generated')}
            for obj in objectives
        ],
    }
