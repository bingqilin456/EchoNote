from contextlib import closing
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

from fastapi.testclient import TestClient

from server import db
from server.clean import CleanError
from server.learning_ai import PracticeAI, _criteria
from server.web import create_app

SAMPLE_QUOTE = '系统发生死锁必须同时满足四个必要条件：互斥、占有并等待、非抢占以及循环等待。'


class WebPracticeTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.database = Path(directory) / 'echo.db'
        self.client = self.enterContext(TestClient(create_app(self.database)))
        self.doc = self.post('/documents/import-sample')['docId']
        response = self.client.get(f'/documents/{self.doc}/candidates')
        self.assertEqual(response.status_code, 200)
        self.candidates = response.json()
        self.deadlock = next(item for item in self.candidates if item['label'] == SAMPLE_QUOTE)

    def post(self, url, payload=None):
        response = self.client.post(url, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def lock(self, *ids):
        return self.post('/objectives/lock', {'docId': self.doc, 'objectiveIds': list(ids)})['sessionId']

    def generate(self, session):
        return self.post('/practice/generate', {'sessionId': session})['questions']

    def graph(self, doc=None):
        response = self.client.get(f'/documents/{doc or self.doc}/graph')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def search(self, **params):
        response = self.client.get(f'/documents/{self.doc}/graph/search', params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def decide(self, edge, status='approved', version=None):
        return self.post(f"/documents/{self.doc}/relations/{edge['id']}/review", {
            'graphVersion': version or self.graph()['graphVersion'], 'status': status,
        })['graphVersion']

    def test_workspace_serves_live_app_and_only_exposes_ai_availability(self):
        page = self.client.get('/').text
        for asset in ('styles.css', 'workspace.css', 'workspace.js', 'graph.css', 'graph.js'):
            self.assertIn(f'"/{asset}"', page)
            self.assertEqual(self.client.get('/' + asset).status_code, 200)
        self.assertNotIn('prototype/js/', page)
        self.assertEqual(self.client.get('/runtime').json(), {'aiEnabled': False})
        provider = self.use_model()
        self.assertEqual(self.client.get('/runtime').json(), {'aiEnabled': True})
        self.assertFalse(provider.mock_calls)

    def test_course_samples_support_three_reviewable_relations_and_offline_practice(self):
        for course, chapters in [('java', 10), ('probability', 8)]:
            with self.subTest(course=course):
                url = '/documents/import-course/' + course
                doc = self.post(url)
                self.doc = doc['docId']
                self.assertEqual(doc['extractionMode'], 'annotated')
                graph = self.graph()
                candidates = self.client.get(f'/documents/{self.doc}/candidates').json()
                by_unit = {c['evidence']['unitId']: c for c in candidates}
                self.assertEqual(len(by_unit), doc['unitCount'])
                self.assertEqual(len(graph['edges']), doc['unitCount'])
                picks = {}
                paths = set()
                for edge in graph['edges']:
                    ev = edge['citation']
                    loc = ev['sourceLocator']
                    self.assertEqual(loc['course'], course)
                    self.assertRegex(loc['line'], r'^\d+(-\d+)?$')
                    chapter, filename = loc['heading_path']
                    self.assertTrue(filename.endswith('.md'))
                    paths.add(chapter)
                    self.assertEqual(edge['review_status'], 'validated')
                    self.assertEqual(ev['context'][slice(*ev['charSpan'])], ev['quote'])
                    candidate = by_unit[ev['unitId']]
                    self.assertEqual(candidate['label'], ev['quote'])
                    picks.setdefault(edge['type'], candidate)
                self.assertEqual(len(paths), chapters)
                self.assertEqual(set(picks), {'PART_OF', 'CAUSES', 'CONTRASTS_WITH'})
                first = graph['edges'][0]
                self.assertFalse(self.search(nodeId=first['source'])['paths'])
                version = self.decide(first)
                self.assertEqual(self.post(url)['graphVersion'], version)
                path, = self.search(nodeId=first['source'])['paths']
                self.assertEqual(path['to'], first['target'])
                session = self.lock(*(c['id'] for c in picks.values()))
                questions = self.generate(session)
                self.assertEqual({q['type'] for q in questions}, {'contrast', 'cause', 'boundary'})
                self.assertEqual({q['relationType'] for q in questions}, set(picks))
                for q, candidate in zip(questions, picks.values(), strict=True):
                    answer = candidate['evidence']['sourceLocator']['cloze']
                    self.assertNotIn(answer, q['stem'])
                    grade = self.post(f"/questions/{q['questionId']}/answer", {'text': answer})
                    self.assertEqual(grade['verdict'], 'correct')
                review = self.client.get(f'/sessions/{session}/review').json()
                self.assertEqual(review['coveredObjectives'], 3)

    def test_course_local_practice_remains_local_after_reopening_with_ai(self):
        provider = self.use_model()
        self.doc = self.post('/documents/import-course/java')['docId']
        candidates = self.client.get(f'/documents/{self.doc}/candidates').json()
        item = next(c for c in candidates if 'LinkedList' in c['label'])
        session = self.lock(item['id'])
        q, = self.post('/practice/generate', {'sessionId': session, 'localOnly': True})['questions']
        self.assertIn('ArrayList 和 LinkedList 都实现 【　　】', q['stem'])
        self.assertEqual(q['stem'].count('【　　】'), 1)
        self.assertEqual(self.generate(session), [q])
        self.assertTrue(q['localOnly'])
        grade = self.post(f"/questions/{q['questionId']}/answer", {'text': 'List'})
        self.assertEqual((grade['origin'], grade['verdict']), ('rules', 'correct'))
        sources = self.search(nodeId=self.search(q='List')['matches'][0])['sources']
        source = next(s for s in sources if 'LinkedList' in s['context'])
        self.assertEqual(source['charSpan'][0], source['context'].index('List，'))
        provider.complete.assert_not_called()

    def test_course_ai_trial_is_separate_and_reuses_only_model_extraction(self):
        url = '/documents/import-course/java'
        self.assertEqual(self.client.post(url + '?mode=ai').status_code, 409)
        self.assertEqual(self.client.post('/documents/import-course/unknown').status_code, 422)
        provider = self.use_model()
        annotated = self.post(url)
        provider.complete.assert_not_called()

        def extract_graph(messages, **options):
            units = json.loads(messages[1]['content'])['单元']
            return json.dumps({'units': [
                {'id': u['id'], 'concepts': [], 'propositions': [], 'relations': []} for u in units
            ]})

        provider.complete.side_effect = extract_graph
        trial = self.post(url + '?mode=ai')
        self.assertNotEqual(annotated['docId'], trial['docId'])
        self.assertFalse(trial['extractionReused'])
        self.assertEqual(trial['unitCount'], 3)
        self.assertEqual(trial['extractionMode'], 'ai')
        # 模型没有补充关系时，只保留通用规则能从这三段文字直接识别的边。
        types = {edge['type'] for edge in self.graph(trial['docId'])['edges']}
        self.assertEqual(types, {'PART_OF', 'CAUSES'})
        sent = [item for call in provider.complete.call_args_list
                for item in json.loads(call.args[0][1]['content'])['单元']]
        self.assertEqual(len(sent), 3)
        self.assertTrue(all(item['标题'] and 'cloze' not in item for item in sent))
        self.assertFalse(next(item['已有关系'] for item in sent if '运行时异常' in item['原文']))
        self.assertTrue(self.post(url + '?mode=ai')['extractionReused'])
        self.assertEqual(provider.complete.call_count, 2)
        self.assertEqual(self.post(url), annotated)

    def test_source_drawer_preserves_citation_offsets_and_document_scope(self):
        doc, = self.client.get('/documents?details=true').json()
        self.assertEqual(doc['docId'], self.doc)
        self.assertNotIn('origin_path', doc)
        data = self.client.get(f'/documents/{self.doc}/units').json()
        self.assertEqual(data['graphVersion'], self.graph()['graphVersion'])
        self.assertEqual(len(data['units']), doc['unitCount'])
        ev = self.deadlock['evidence']
        unit, = [u for u in data['units'] if u['unitId'] == ev['unitId']]
        self.assertEqual(unit['sourceLocator'], ev['sourceLocator'])
        self.assertEqual(unit['docVersion'], ev['docVersion'])
        start, end = ev['charSpan']
        self.assertEqual(unit['content'][start:end], SAMPLE_QUOTE)
        other = self.client.post('/documents/import', files={
            'file': ('notes.md', '## 调度\n\n进程必须遵守调度规则。'.encode(), 'text/markdown')
        }).json()['docId']
        units = self.client.get(f'/documents/{other}/units').json()['units']
        self.assertTrue(units)
        self.assertFalse(any(u['unitId'] == ev['unitId'] for u in units))
        self.assertEqual(self.client.get('/documents/missing/units').status_code, 404)

    def test_graph_uses_document_surfaces_and_scope(self):
        graph = self.graph()
        nodes = {n['name']: n for n in graph['nodes']}
        self.assertIn(self.deadlock['id'], nodes['死锁']['objectiveIds'])
        self.assertEqual(self.search(q='WAIT()')['matches'], [nodes['P 操作']['id']])
        source, = self.search(nodeId=nodes['P 操作']['id'])['sources']
        start, end = source['charSpan']
        self.assertEqual(source['context'][start:end], 'P 操作')
        self.assertEqual(self.search(q='线程')['matches'], [nodes['线程']['id']])
        self.assertEqual(self.search(q=' 死锁 ')['matches'], [nodes['死锁']['id']])
        self.assertIn(nodes['死锁预防']['id'], self.search(q='预防')['matches'])
        self.assertEqual(self.search(q='%_')['matches'], [])
        for edge in graph['edges']:
            self.assertEqual(edge['evidence_type'], 'explicit')
            ev = edge['citation']
            start, end = ev['charSpan']
            self.assertEqual(ev['context'][start:end], ev['quote'])
            self.assertEqual(edge['review_status'], 'validated')
        self.assertFalse(self.search(q='线程')['paths'])
        other = self.client.post('/documents/import', files={
            'file': ('another.md', '## 测试\n\n任意进程必须遵守调度规则。'.encode(), 'text/markdown')
        }).json()['docId']
        self.assertEqual(self.graph(other)['edges'], [])
        documents = self.client.get('/documents').json()
        self.assertEqual({d['docId'] for d in documents}, {self.doc, other})
        self.assertEqual(set(documents[0]), {'docId', 'docName', 'createdAt'})
        self.assertEqual(self.client.get(f"/documents/{other}/graph/search",
                         params={'nodeId': nodes['线程']['id']}).status_code, 404)
        response = self.client.post(f"/documents/{other}/relations/{graph['edges'][0]['id']}/review", json={
            'graphVersion': self.graph(other)['graphVersion'], 'status': 'approved',
        })
        self.assertEqual(response.status_code, 404)

    def test_one_hop_direction_review_and_withdrawal(self):
        graph = self.graph()
        edges = graph['edges']
        cause = next(e for e in edges if e['type'] == 'CAUSES')
        contrast = next(e for e in edges if e['type'] == 'CONTRASTS_WITH' and e['source'] == cause['target'])
        v = self.decide(cause)
        self.assertNotEqual(v, graph['graphVersion'])
        response = self.client.post(f"/documents/{self.doc}/relations/{contrast['id']}/review", json={
            'graphVersion': graph['graphVersion'], 'status': 'approved',
        })
        self.assertEqual(response.status_code, 409)
        v = self.decide(contrast, version=v)
        seed = cause['source']
        path, = self.search(nodeId=seed)['paths']
        self.assertEqual((path['to'], path['direction']), (cause['target'], 'out'))
        self.assertFalse(self.search(nodeId=seed, direction='in')['paths'])
        self.assertEqual(len(self.search(nodeId=cause['target'])['paths']), 2)
        path, = self.search(nodeId=cause['target'], relationType='CAUSES')['paths']
        self.assertEqual(path['direction'], 'in')
        reverse, = self.search(nodeId=contrast['target'], direction='out')['paths']
        self.assertEqual((reverse['direction'], reverse['to']), ('both', cause['target']))
        self.assertEqual(self.post('/documents/import-sample')['graphVersion'], v)
        self.assertEqual(self.decide(contrast), v)
        v = self.decide(contrast, 'rejected')
        self.assertFalse(self.search(nodeId=contrast['target'])['paths'])
        self.decide(contrast, 'validated', v)
        self.assertFalse(self.search(nodeId=contrast['target'])['paths'])
        with closing(db.connect(self.database)) as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM review_log WHERE entity_kind='relation'").fetchone()[0], 4)

    def test_graph_rechecks_live_evidence_and_excludes_untrusted_edges(self):
        graph = self.graph()
        edge = graph['edges'][0]
        self.decide(edge)
        with closing(db.connect(self.database)) as con, con:
            con.execute('UPDATE evidence SET quote=? WHERE evidence_id=?', ('错误的定位', edge['citation']['evidenceId']))
            con.execute("UPDATE relation SET review_status='approved' WHERE evidence_type='inferred'")
        self.assertNotIn(edge['id'], [e['id'] for e in self.graph()['edges']])
        self.assertFalse(self.search()['paths'])

    def test_reverse_contrast_is_one_link_and_part_of_cycle_is_not_retrieved(self):
        edges = self.graph()['edges']
        part = next(e for e in edges if e['type'] == 'PART_OF')
        contrast = next(e for e in edges if e['type'] == 'CONTRASTS_WITH')
        self.decide(part)
        self.decide(contrast)
        with closing(db.connect(self.database)) as con, con:
            for edge in [part, contrast]:
                con.execute(
                    """INSERT INTO relation (relation_id, doc_id, rel_type, src_kind, src_id, dst_kind,
                                             dst_id, evidence_id, review_status, created_at)
                       SELECT 'reverse_' || relation_id, doc_id, rel_type, dst_kind, dst_id, src_kind,
                              src_id, evidence_id, 'approved', created_at FROM relation WHERE relation_id=?""",
                    (edge['id'],),
                )
        self.assertFalse(self.search(relationType='PART_OF')['paths'])
        self.assertEqual(len(self.search(relationType='CONTRASTS_WITH')['paths']), 1)
        self.decide(contrast, 'rejected')
        self.assertFalse(self.search()['paths'])

    def test_only_confirmed_neighbors_reach_generation_and_stale_context_is_blocked(self):
        provider = self.use_model()
        provider.complete.side_effect = [self.model_question('互斥', '非抢占'), self.accept_model_question()]
        graph = self.graph()
        node = next(n for n in graph['nodes'] if n['name'] == '死锁')
        edge = next(e for e in graph['edges'] if e['source'] == node['id'] and e['type'] == 'CONTRASTS_WITH')
        self.decide(edge)
        session = self.lock(self.deadlock['id'])
        q, = self.generate(session)
        self.assertNotIn('relations', q)
        self.assertNotIn('referencePoints', q)
        data = json.loads(provider.complete.call_args_list[0].args[0][1]['content'])
        context, = data['重点'][0]['已确认关系']
        self.assertEqual((context['id'], context['target'], context['quote']), (edge['id'], '饥饿', edge['citation']['quote']))
        ungenerated = self.lock(self.deadlock['id'])
        self.decide(edge, 'validated')
        stale = self.client.post('/practice/generate', json={'sessionId': ungenerated})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(provider.complete.call_count, 2)

    def test_sample_to_review_with_exact_evidence_and_idempotent_retries(self):
        second = self.candidates[0]
        session = self.lock(self.deadlock['id'], second['id'])
        questions = self.generate(session)
        self.assertEqual(self.generate(session), questions)
        self.assertEqual([q['objectiveId'] for q in questions], [self.deadlock['id'], second['id']])
        self.assertNotIn('非抢占', str(questions[0]))
        self.assertNotIn('referencePoints', questions[0])
        self.assertNotIn('citations', questions[0])
        url = f"/questions/{questions[0]['questionId']}/answer"
        grade = self.post(url, {'text': '不可剥夺、互斥、环路等待、占有并等待', 'usedHint': True})
        self.assertEqual(grade['verdict'], 'correct')
        self.assertTrue(grade['usedHint'])
        cite, = grade['citations']
        start, end = cite['charSpan']
        self.assertEqual(cite['context'][start:end], SAMPLE_QUOTE)
        self.assertEqual(cite, self.deadlock['evidence'])
        self.assertEqual(self.post(url, {'text': '互斥'}), grade)
        self.post(f"/questions/{questions[1]['questionId']}/answer", {'skipped': True})
        review = self.client.get(f'/sessions/{session}/review').json()
        self.assertEqual(review['coveredObjectives'], 2)
        self.assertEqual(review['counts'], {
            'correct': 1, 'partially_correct': 0, 'incorrect': 0, 'unanswerable': 0, 'skipped': 1,
        })
        with closing(db.connect(self.database)) as con:
            approved = con.execute('SELECT proposition_id FROM usable_proposition').fetchall()
            self.assertEqual({row[0] for row in approved}, {self.deadlock['id'], second['id']})

    def test_history_survives_restart_and_never_grades_on_read(self):
        other = self.candidates[0]['id']
        session = self.lock(self.deadlock['id'], other)
        url = f'/sessions/{session}'
        self.assertEqual(self.client.get(url).json()['questions'], [])
        first, pending = self.generate(session)
        answer = '互斥、循环等待'
        grade = self.post(f"/questions/{first['questionId']}/answer", {'text': answer, 'usedHint': True})
        # 在本测试独占的临时库中模拟功能上线前的表结构，再重新启动。
        with closing(db.connect(self.database)) as con, con:
            con.execute('DROP TABLE practice_retry')
        provider = self.use_model()
        row, = self.client.get('/sessions').json()
        self.assertEqual((row['sessionId'], row['docId'], row['total'], row['generated'], row['answered']),
                         (session, self.doc, 2, 2, 1))
        self.assertNotIn(answer, str(row))
        completed, remaining = self.client.get(url).json()['questions']
        self.assertEqual(completed, {**first, 'grade': grade, 'answer': answer})
        self.assertEqual(remaining, pending)
        self.assertEqual(self.client.post(url + '/retry').status_code, 409)
        self.assertEqual(self.client.get('/sessions/missing').status_code, 404)
        self.assertEqual(self.client.post('/sessions/missing/retry').status_code, 404)
        provider.complete.assert_not_called()

    def test_retry_filters_grades_and_compares_by_objective_after_submission(self):
        good, skipped, uncertain = self.candidates[:3]
        session = self.lock(good['id'], self.deadlock['id'], skipped['id'], uncertain['id'])
        url = f'/sessions/{session}'
        a, b, c, d = self.generate(session)
        self.post(f"/questions/{a['questionId']}/answer", {'text': good['label']})
        answer = '只要互斥就一定会发生死锁'
        grade = self.post(f"/questions/{b['questionId']}/answer", {'text': answer})
        self.post(f"/questions/{c['questionId']}/answer", {'skipped': True})
        self.post(f"/questions/{d['questionId']}/answer", {'text': '不确定'})
        original = self.client.get(url).json()
        expected = [self.deadlock['id'], skipped['id']]
        self.assertEqual(self.client.get(url + '/review').json()['retryObjectiveIds'], expected)
        child = self.post(url + '/retry')
        self.assertEqual(child['objectiveIds'], expected)
        child_url = '/sessions/' + child['sessionId']
        first, second = self.generate(child['sessionId'])
        self.assertNotEqual(first['questionId'], b['questionId'])
        data = self.client.get(child_url).json()
        self.assertEqual(data['parentId'], session)
        self.assertEqual(data['questions'], [first, second])
        self.assertNotIn(answer, str(data))
        self.assertNotIn(SAMPLE_QUOTE, self.client.get(child_url + '/review').text)
        self.post(f"/questions/{first['questionId']}/answer", {'text': SAMPLE_QUOTE})
        new, pending = self.client.get(child_url).json()['questions']
        self.assertEqual(new['grade']['verdict'], 'correct')
        self.assertEqual(new['previous'], {'stem': b['stem'], 'answer': answer, 'grade': grade})
        self.assertNotIn('previous', pending)
        self.post(f"/questions/{second['questionId']}/answer", {'text': skipped['label']})
        self.assertEqual(self.client.post(child_url + '/retry').status_code, 409)
        self.assertEqual(self.client.get(url).json(), original)
        self.assertEqual([s['sessionId'] for s in self.client.get('/sessions').json()], [child['sessionId'], session])

    def test_retry_refuses_stale_evidence_without_damaging_replay(self):
        session = self.lock(self.deadlock['id'])
        q, = self.generate(session)
        self.post(f"/questions/{q['questionId']}/answer", {'text': '互斥'})
        url = f'/sessions/{session}'
        saved = self.client.get(url).json()
        with closing(db.connect(self.database)) as con, con:
            con.execute("UPDATE evidence SET quote = '失效' WHERE evidence_id = ?",
                        (self.deadlock['evidence']['evidenceId'],))
        self.assertEqual(self.client.post(url + '/retry').status_code, 409)
        self.assertEqual(len(self.client.get('/sessions').json()), 1)
        self.assertEqual(self.client.get(url).json(), saved)

    def test_ai_retry_requires_a_new_stem_and_sends_no_previous_answer(self):
        session = self.lock(self.deadlock['id'])
        q, = self.generate(session)
        self.post(f"/questions/{q['questionId']}/answer", {'text': '占有并等待，互斥'})
        child = self.post(f'/sessions/{session}/retry')['sessionId']
        provider = self.use_model()
        draft = json.loads(self.model_question('互斥', '占有并等待', '非抢占', '循环等待'))
        draft['questions'][0]['stem'] = q['stem']
        provider.complete.side_effect = [json.dumps(draft), json.dumps(draft)]
        self.assertEqual(self.client.post('/practice/generate', json={'sessionId': child}).status_code, 503)
        self.assertEqual(self.client.get(f'/sessions/{child}').json()['missingObjectiveIds'], [q['objectiveId']])
        provider.complete.side_effect = [self.model_question('互斥', '占有并等待', '非抢占', '循环等待'),
                                         self.accept_model_question()]
        new, = self.generate(child)
        self.assertNotEqual(new['stem'], q['stem'])
        data = json.loads(provider.complete.call_args_list[0].args[0][1]['content'])
        self.assertEqual(data['重点'][0]['上轮题干'], q['stem'])
        self.assertNotIn('占有并等待，互斥', str(data))

    def test_edit_is_versioned_and_needs_fresh_confirmation(self):
        old = self.deadlock
        session = self.lock(old['id'])
        q, = self.generate(session)
        url = f"/documents/{self.doc}/candidates/{old['id']}/edit"
        payload = dict(graphVersion=old['graphVersion'], statement=SAMPLE_QUOTE, quote=SAMPLE_QUOTE,
                       evidenceId=old['evidence']['evidenceId'], kind='cause')
        self.assertEqual(self.client.post(url, json={**payload, 'quote':'不存在的原话'}).status_code, 422)
        self.assertEqual(self.client.post(url, json={**payload, 'evidenceId':'foreign'}).status_code, 409)
        revised = self.post(url, payload)
        self.assertNotEqual(old['id'], revised['id'])
        self.assertNotEqual(old['graphVersion'], revised['graphVersion'])
        self.assertEqual(revised['reviewStatus'], 'validated')
        self.assertEqual(self.client.post(url, json=payload).status_code, 409)
        self.assertEqual(self.client.post('/objectives/lock', json={
            'docId':self.doc, 'objectiveIds':[old['id']]}).status_code, 422)
        with closing(db.connect(self.database)) as con:
            self.assertFalse(con.execute('SELECT 1 FROM usable_proposition WHERE proposition_id=?',
                                         (revised['id'],)).fetchone())
            self.assertEqual(con.execute("SELECT COUNT(*) FROM review_log WHERE action='edit'").fetchone()[0], 1)
        grade = self.post(f"/questions/{q['questionId']}/answer", {'text': SAMPLE_QUOTE})
        self.assertEqual(grade['citations'], [old['evidence']])
        self.assertEqual(self.generate(self.lock(revised['id']))[0]['type'], 'cause')

    def test_edit_relocates_quote_and_rechecks_evidence_after_model_call(self):
        old = self.deadlock
        url = f"/documents/{self.doc}/candidates/{old['id']}/edit"
        quote = '互斥是产生死锁的必要条件之一。' + SAMPLE_QUOTE
        payload = dict(graphVersion=old['graphVersion'], statement=quote, quote=quote,
                       evidenceId=old['evidence']['evidenceId'], kind='boundary')
        self.assertEqual(self.client.post(url, json={**payload, 'statement':'截断原句'}).status_code, 422)
        new = self.post(url, payload)
        ev = new['evidence']
        self.assertEqual(ev['context'][slice(*ev['charSpan'])], quote)
        self.assertNotEqual(ev['charSpan'], old['evidence']['charSpan'])
        provider = self.use_model()

        def change_source(*args, **kwargs):
            with closing(db.connect(self.database)) as con, con:
                con.execute("UPDATE evidence SET quote='已改变' WHERE evidence_id=?", (ev['evidenceId'],))
            return '{"supported":true}'

        provider.complete.side_effect = change_source
        payload.update(graphVersion=new['graphVersion'], evidenceId=ev['evidenceId'], kind='cause')
        response = self.client.post(f"/documents/{self.doc}/candidates/{new['id']}/edit", json=payload)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.graph()['graphVersion'], new['graphVersion'])

    def test_edit_rejects_misleading_paraphrase_and_uses_checked_text(self):
        provider = self.use_model()
        old = self.deadlock
        url = f"/documents/{self.doc}/candidates/{old['id']}/edit"
        payload = dict(graphVersion=old['graphVersion'], statement='只要互斥就会死锁', quote=SAMPLE_QUOTE,
                       evidenceId=old['evidence']['evidenceId'], kind='boundary')
        provider.complete.side_effect = ['{"supported":false}', CleanError('timeout'), '{"supported":true}']
        self.assertEqual(self.client.post(url, json=payload).status_code, 422)
        self.assertEqual(self.client.post(url, json=payload).status_code, 503)
        self.assertEqual(self.graph()['graphVersion'], old['graphVersion'])
        payload['statement'] = '死锁要求互斥、占有并等待、非抢占和循环等待同时成立。'
        new = self.post(url, payload)
        self.assertEqual(new['label'], payload['statement'])
        self.assertEqual(new['evidence']['quote'], SAMPLE_QUOTE)
        provider.complete.side_effect = [
            self.model_question(SAMPLE_QUOTE).replace(old['id'],new['id']),
            self.accept_model_question().replace(old['id'],new['id']),
        ]
        self.generate(self.lock(new['id']))
        data = json.loads(provider.complete.call_args_list[-2].args[0][1]['content'])['重点'][0]
        self.assertEqual((data['人工重点'],data['引文']), (new['label'], SAMPLE_QUOTE))

    def test_partial_wrong_and_ambiguous_answers(self):
        for answer, verdict in [
            (SAMPLE_QUOTE, 'correct'),
            ('1. 互斥\n2. 请求与保持\n3. 不可剥夺\n4. 环路等待', 'correct'),
            ('互斥、循环等待', 'partially_correct'),
            ('只要互斥就一定会发生死锁', 'incorrect'),
            ('不需要非抢占，另外三个条件成立即可', 'unanswerable'),
        ]:
            with self.subTest(answer=answer):
                question, = self.generate(self.lock(self.deadlock['id']))
                grade = self.post(f"/questions/{question['questionId']}/answer", {'text': answer})
                self.assertEqual(grade['verdict'], verdict)
                self.assertEqual(grade['citations'][0]['quote'], SAMPLE_QUOTE)

    def test_invalid_evidence_is_blocked_even_if_cached_status_is_ok(self):
        session = self.lock(self.deadlock['id'])
        question, = self.generate(session)
        ungenerated = self.lock(self.deadlock['id'])
        with closing(db.connect(self.database)) as con, con:
            con.execute('UPDATE evidence SET quote = ? WHERE evidence_id = ?',
                        ('篡改后的引文', self.deadlock['evidence']['evidenceId']))
        response = self.client.post('/practice/generate', json={'sessionId': ungenerated})
        self.assertEqual(response.status_code, 409)
        grade = self.post(f"/questions/{question['questionId']}/answer", {'text': '互斥'})
        self.assertEqual(grade['state'], 'citation_invalid')
        self.assertEqual(grade['citations'], [])
        self.assertNotIn('referencePoints', grade)

    def test_upload_coexists_with_sample_and_cross_document_lock_is_atomic(self):
        response = self.client.post(
            '/documents/import', files={'file': ('第二份.md', '## 补充材料\n\n只有获得许可，才能访问临界区。'.encode(), 'text/markdown')},
        )
        self.assertEqual(response.status_code, 200, response.text)
        other = response.json()
        self.assertEqual(other['graphVersion'], 'g-v2')
        other_candidate, = self.client.get(f"/documents/{other['docId']}/candidates").json()
        response = self.client.post('/objectives/lock', json={
            'docId': self.doc, 'objectiveIds': [self.deadlock['id'], other_candidate['id']],
        })
        self.assertEqual(response.status_code, 422)
        with closing(db.connect(self.database)) as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM usable_proposition').fetchone()[0], 0)

    def use_model(self):
        provider = Mock(base_url='https://example.invalid')
        self.client = self.enterContext(TestClient(create_app(self.database, ai=PracticeAI(provider))))
        return provider

    def model_question(self, *points):
        return json.dumps({'questions': [{
            'objectiveId': self.deadlock['id'],
            'stem': '列出产生死锁的四个必要条件。',
            'hint': '从分配资源与进程等待两个角度回想。',
            'referencePoints': list(points),
        }]}, ensure_ascii=False)

    def accept_model_question(self):
        return json.dumps({'acceptedObjectiveIds': [self.deadlock['id']]})

    def support_check(self, status='supported', source=None):
        return json.dumps({'sourceId': source or self.deadlock['evidence']['evidenceId'],
                           'status': status, 'reason': '复核了原文和学生陈述。'})

    def test_ai_uses_confirmed_graph_and_publishes_verdict_with_exact_quote(self):
        provider = self.use_model()
        points = ['互斥', '占有并等待', '非抢占', '循环等待']
        provider.complete.side_effect = [
            self.model_question(*points),
            self.accept_model_question(),
            json.dumps({
                'checks': [{'status': 'miss'}] * len(points), 'contradiction': True,
                'reason': '回答把互斥当成充分条件。', 'sourceId': self.deadlock['evidence']['evidenceId'],
            }, ensure_ascii=False),
            self.support_check(),
        ]
        session = self.lock(self.deadlock['id'])
        question, = self.generate(session)
        self.assertEqual(question['origin'], 'ai')
        self.assertNotIn('referencePoints', question)
        self.assertNotIn('checks', question)
        source_input = json.loads(provider.complete.call_args_list[0].args[0][1]['content'])['重点']
        self.assertEqual([(item['id'], item['引文']) for item in source_input], [(self.deadlock['id'], SAMPLE_QUOTE)])
        self.assertEqual(self.generate(session), [question])
        url = f"/questions/{question['questionId']}/answer"
        grade = self.post(url, {'text': '列得出四条，但只要互斥就会死锁。'})
        self.assertEqual((grade['verdict'], grade['origin']), ('incorrect', 'ai'))
        self.assertEqual(grade['referencePoints'], points)
        self.assertEqual(grade['checks'], [{'point': point, 'status': 'miss', 'quote': ''} for point in points])
        replay = self.client.get(f'/sessions/{session}').json()['questions'][0]['grade']
        self.assertEqual(replay['checks'], grade['checks'])
        cite, = grade['citations']
        start, end = cite['charSpan']
        self.assertEqual(cite['context'][start:end], SAMPLE_QUOTE)
        self.assertEqual(self.post(url, {'text': '新答案'}), grade)
        self.assertEqual(provider.complete.call_count, 4)
        self.assertTrue(grade['evidenceReviewed'])
        check = json.loads(provider.complete.call_args.args[0][1]['content'])
        self.assertEqual(check['主原文']['text'], SAMPLE_QUOTE)
        self.assertEqual(check['学生原答'], '列得出四条，但只要互斥就会死锁。')
        self.assertEqual(check['待审判定'], 'incorrect')

    def test_review_blocks_unjustified_grades_and_keeps_diagnostics_private(self):
        provider = self.use_model()
        initial = json.dumps({
            'checks':[{'status':'hit','quote':'互斥'}], 'contradiction':False,
            'reason':'只要互斥就必然死锁，完全正确。', 'sourceId':self.deadlock['evidence']['evidenceId'],
        })
        for reply, status in [(self.support_check('unsupported'), 'unsupported'),
                              (self.support_check('uncertain'), 'uncertain'),
                              (self.support_check(source='wrong'), 'uncertain'), ('{}', 'uncertain')]:
            provider.complete.side_effect = [self.model_question(SAMPLE_QUOTE), self.accept_model_question(),
                                             initial, reply, reply]
            sid = self.lock(self.deadlock['id'])
            question, = self.generate(sid)
            qid = question['questionId']
            grade = self.post(f'/questions/{qid}/answer', {'text':'只需要互斥'})
            self.assertEqual((grade['verdict'], grade['supportStatus']), ('unanswerable',status))
            self.assertNotIn('referencePoints', grade)
            self.assertNotIn('checks', grade)
            self.assertNotIn('完全正确', self.client.get(f'/sessions/{sid}').text)
            self.assertEqual(self.client.get(f'/sessions/{sid}/review').json()['retryObjectiveIds'], [])
            with closing(db.connect(self.database)) as con:
                check = json.loads(con.execute('SELECT check_json FROM practice_check WHERE question_id=?',
                                               (qid,)).fetchone()[0])
                self.assertEqual((check['verdict'],check['review']), ('correct',status))

    def test_missing_review_source_is_retried_once_before_acceptance(self):
        provider = self.use_model()
        first = json.dumps({'checks':[{'status':'partial','quote':'互斥'}], 'contradiction':False,
                            'sourceId':self.deadlock['evidence']['evidenceId'], 'reason':'仅写了互斥，缺三项。'})
        provider.complete.side_effect = [self.model_question(SAMPLE_QUOTE), self.accept_model_question(),
                                         first, '{"status":"supported","reason":"少三个条件"}', self.support_check()]
        q, = self.generate(self.lock(self.deadlock['id']))
        grade = self.post(f"/questions/{q['questionId']}/answer", {'text':'互斥'})
        self.assertEqual((grade['verdict'], grade['evidenceReviewed']), ('partially_correct', True))
        self.assertEqual(provider.complete.call_count, 5)

    def test_failed_review_is_retryable_and_does_not_publish_first_verdict(self):
        provider = self.use_model()
        first = json.dumps({'checks':[{'status':'hit','quote':SAMPLE_QUOTE}], 'contradiction':False,
                            'sourceId':self.deadlock['evidence']['evidenceId'], 'reason':'答全四项。'})
        provider.complete.side_effect = [self.model_question(SAMPLE_QUOTE), self.accept_model_question(),
                                         first, CleanError('timeout'), first, self.support_check()]
        sid = self.lock(self.deadlock['id'])
        q, = self.generate(sid)
        url = f"/questions/{q['questionId']}/answer"
        self.assertEqual(self.client.post(url, json={'text':SAMPLE_QUOTE}).status_code, 503)
        self.assertEqual(self.client.get(f'/sessions/{sid}').json()['questions'], [q])
        self.assertTrue(self.post(url, {'text':SAMPLE_QUOTE})['evidenceReviewed'])

    def test_only_verified_same_paragraph_support_can_be_cited(self):
        objective = next(o for o in self.candidates if o['label'].startswith('因此线程切换'))
        contrast = next(e for e in self.graph()['edges']
                        if e['type'] == 'CONTRASTS_WITH' and '线程' in e['citation']['quote'])
        self.decide(contrast)
        provider = self.use_model()
        primary, extra = objective['evidence'], contrast['citation']
        for support, expected in [(extra['evidenceId'], [primary, extra]), ('foreign', [])]:
            provider.complete.side_effect = [
                json.dumps({'questions': [{'objectiveId': objective['id'], 'stem': '线程切换不需要切换什么？',
                                           'referencePoints': ['页表']}]}),
                json.dumps({'acceptedObjectiveIds': [objective['id']]}),
                json.dumps({'checks': [{'status': 'hit', 'quote': '页表'}], 'sourceId': primary['evidenceId'],
                            'supportIds': [support], 'contradiction': False, 'reason': '同一进程的线程共享地址空间。'}),
                self.support_check(source=primary['evidenceId']),
            ]
            question, = self.generate(self.lock(objective['id']))
            grade = self.post(f"/questions/{question['questionId']}/answer", {'text': '页表'})
            self.assertEqual(grade['citations'], expected)
            if not expected:
                self.assertEqual(grade['state'], 'citation_invalid')

    def test_ai_questions_and_feedback_with_unverifiable_evidence_are_blocked(self):
        provider = self.use_model()
        session = self.lock(self.deadlock['id'])
        provider.complete.return_value = self.model_question('只有互斥会造成死锁')
        response = self.client.post('/practice/generate', json={'sessionId': session})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.client.get(f'/sessions/{session}/review').json()['coveredObjectives'], 0)

        provider.complete.side_effect = [
            self.model_question(SAMPLE_QUOTE), json.dumps({'acceptedObjectiveIds': []}),
            self.model_question(SAMPLE_QUOTE), self.accept_model_question(),
        ]
        question, = self.generate(session)
        provider.complete.side_effect = None
        provider.complete.return_value = json.dumps({
            'checks': [{'status': 'hit', 'quote': SAMPLE_QUOTE}], 'contradiction': False,
            'reason': '答案正确。', 'sourceId': 'wrong-source-id',
        })
        grade = self.post(f"/questions/{question['questionId']}/answer", {'text': SAMPLE_QUOTE})
        self.assertEqual((grade['verdict'], grade['state']), ('unanswerable', 'citation_invalid'))
        self.assertEqual(grade['citations'], [])
        self.assertNotIn('referencePoints', grade)

    def test_model_failure_leaves_the_answer_retryable(self):
        provider = self.use_model()
        provider.complete.side_effect = [self.model_question(SAMPLE_QUOTE), self.accept_model_question()]
        question, = self.generate(self.lock(self.deadlock['id']))
        url = f"/questions/{question['questionId']}/answer"
        provider.complete.side_effect = CleanError('test timeout')
        response = self.client.post(url, json={'text': SAMPLE_QUOTE})
        self.assertEqual(response.status_code, 503)
        with closing(db.connect(self.database)) as con:
            row = con.execute('SELECT answer_text, grade_json FROM practice_question').fetchone()
            self.assertEqual(tuple(row), (None, None))

        provider.complete.side_effect = [json.dumps({
            'checks': [{'status': 'hit', 'quote': SAMPLE_QUOTE}], 'contradiction': False,
            'reason': '回答完整。', 'sourceId': self.deadlock['evidence']['evidenceId'],
        }), self.support_check()]
        self.assertEqual(self.post(url, {'text': SAMPLE_QUOTE})['verdict'], 'correct')

    def test_generation_gap_retries_only_missing_and_preserves_answer(self):
        provider = self.use_model()
        first = next(c for c in self.candidates if c['label'].startswith('因此线程切换'))
        key = first['id']
        session = self.lock(key, self.deadlock['id'])
        item = {'objectiveId': key, 'stem': '线程切换不需要切换什么？',
                'hint': '直接回答页表。', 'referencePoints': ['页表']}
        draft = json.dumps({'questions': [item]})
        provider.complete.side_effect = [
            self.model_question('互斥', '非抢占'), self.accept_model_question(),
            CleanError('test timeout'),
        ]
        partial = self.post('/practice/generate', {'sessionId': session})
        self.assertEqual(partial['missingObjectiveIds'], [key])
        original, = partial['questions']
        self.assertEqual(original['objectiveId'], self.deadlock['id'])
        url = f"/questions/{original['questionId']}/answer"
        saved = self.post(url, {'skipped': True})
        review = self.client.get(f'/sessions/{session}/review').json()
        self.assertEqual((review['coveredObjectives'], review['totalObjectives']), (1, 2))
        self.assertEqual(review['items'][0]['state'], 'objective_not_generated')
        self.assertEqual(review['retryObjectiveIds'], [self.deadlock['id']])
        history, = self.client.get('/sessions').json()
        self.assertEqual((history['total'], history['generated'], history['answered']), (2, 1, 1))
        replay = self.client.get(f'/sessions/{session}').json()
        self.assertEqual(replay['missingObjectiveIds'], [key])
        self.assertEqual(replay['questions'][0]['grade'], saved)
        provider.complete.side_effect = [draft, json.dumps({'acceptedObjectiveIds': [key]})]
        new, old = self.generate(session)
        self.assertNotIn('页表', str(new))
        self.assertEqual(old, original)
        self.assertEqual(self.post(url, {'text': '覆盖'}), saved)
        retry = json.loads(provider.complete.call_args_list[-2].args[0][1]['content'])
        self.assertEqual([q['id'] for q in retry['重点']], [key])
        self.assertEqual(self.generate(session), [new, old])
        replay = self.client.get(f'/sessions/{session}').json()
        self.assertEqual(replay['questions'], [new, {**old, 'answer': '', 'grade': saved}])

    def test_condition_prompt_does_not_require_repeating_result(self):
        self.assertEqual(_criteria('任务在什么情况下会主动放弃处理器并进入阻塞态？',
                                   ['若等待设备响应', '会主动放弃处理器进入阻塞态']),
                         ['若等待设备响应'])
        self.assertEqual(_criteria('这种做法有什么局限？', ['只能覆盖本地', '无法处理远程请求']),
                         ['无法处理远程请求'])

    def test_ai_includes_the_first_correct_step_in_partial_credit(self):
        provider = self.use_model()
        provider.complete.side_effect = [
            self.model_question(SAMPLE_QUOTE), self.accept_model_question(),
            json.dumps({
                'checks': [{'status': 'partial', 'quote': '互斥'}], 'contradiction': False,
                'reason': '答出一个必要条件，另外三项遗漏。', 'sourceId': self.deadlock['evidence']['evidenceId'],
            }),
            self.support_check(),
        ]
        question, = self.generate(self.lock(self.deadlock['id']))
        grade = self.post(f"/questions/{question['questionId']}/answer", {'text': '互斥'})
        self.assertEqual(grade['verdict'], 'partially_correct')
        self.assertEqual(grade['citations'][0]['quote'], SAMPLE_QUOTE)

    def test_legacy_causal_question_grades_each_reason_and_checks_the_student_quote(self):
        provider = self.use_model()
        ai = PracticeAI(provider)
        evidence = {'evidenceId': 'e1', 'quote': '任务进入队列，因为设备可能占用中，必须重新申请。'}
        prompt = {'stem': '任务为什么进入队列？'}
        response = {
            'checks': [{'status': 'miss'}, {'status': 'hit', 'quote': '重新申请'}],
            'contradiction': False, 'sourceId': 'e1', 'reason': '尚未说明设备可能占用。',
        }
        provider.complete.return_value = json.dumps(response)
        grade = ai.assess(prompt, [evidence['quote']], evidence, '需要重新申请')
        self.assertEqual(grade.verdict, 'partially_correct')
        data = json.loads(provider.complete.call_args.args[0][1]['content'])
        self.assertEqual(data['评分项'], ['因为设备可能占用中', '必须重新申请。'])
        with self.assertRaises(CleanError):
            ai.assess(prompt, [evidence['quote']], evidence, '不知道')
        response['checks'].pop()
        provider.complete.return_value = json.dumps(response)
        with self.assertRaises(CleanError):
            ai.assess(prompt, [evidence['quote']], evidence, '需要重新申请')

    def test_criteria_follow_question_scope(self):
        point = '该机制只能限制本地请求，无法处理外部请求。'
        self.assertEqual(_criteria('该机制有什么局限？', [point]), ['无法处理外部请求。'])
        self.assertEqual(_criteria('该机制能限制什么？有什么局限？', [point]), [point])
        point = '服务在启动前运行配置检查（例如格式校验）'
        self.assertEqual(_criteria('服务在启动前会做什么检查？以格式校验为例，何时通过？', [point]), ['运行配置检查'])
        self.assertEqual(_criteria('服务何时运行配置检查？举例说明。', [point]), [point])

    def test_check_process_and_acceptance_can_share_student_evidence(self):
        provider = self.use_model()
        reply = '先试运行，结果正常才启用'
        provider.complete.return_value = json.dumps({
            'checks': [{'status': 'hit', 'quote': reply}] * 2,
            'contradiction': False, 'sourceId': 'e1', 'reason': '答出了验证过程与通过条件。',
        })
        points = ['执行运行检查', '仅在试运行正常时启用']
        result = PracticeAI(provider).assess(
            {'stem': '启用前做什么检查？满足什么条件才启用？'}, points,
            {'evidenceId': 'e1', 'quote': '，'.join(points)}, reply,
        )
        self.assertEqual(result.verdict, 'correct')
        messages = provider.complete.call_args.args[0]
        self.assertIn('检查过程与通过条件', messages[0]['content'])
        self.assertEqual(json.loads(messages[1]['content'])['评分项'], points)

    def test_ai_retries_malformed_grading_once_and_preserves_step_order(self):
        provider = self.use_model()
        source = '先执行 P(a) 再执行 P(b)'
        provider.complete.side_effect = ['{}', json.dumps({
            'checks': [{'status': 'hit', 'quote': '先申请 a'}, {'status': 'miss'}],
            'contradiction': False, 'sourceId': 'e1', 'reason': '还需要申请 b。',
        })]
        grade = PracticeAI(provider).assess(
            {'stem': '应按什么顺序执行？'}, [source], {'evidenceId': 'e1', 'quote': source}, '先申请 a',
        )
        self.assertEqual(grade.verdict, 'partially_correct')
        self.assertEqual(provider.complete.call_count, 2)
        data = json.loads(provider.complete.call_args.args[0][1]['content'])
        self.assertEqual(data['评分项'], ['先执行 P(a)', '再执行 P(b)'])

    def test_ai_graph_rejects_access_as_part_of_and_preserves_the_definition(self):
        provider = self.use_model()
        source = '一次仅允许一个进程访问的共享资源称为临界资源，而进程中访问临界资源的那段代码称为临界区。'

        def respond(messages, **options):
            unit, = json.loads(messages[1]['content'])['单元']
            return json.dumps({'units': [{
                'id': unit['id'], 'concepts': ['临界区', '临界资源'],
                'propositions': [{'kind': 'boundary', 'quote': source}],
                'relations': [{'type': 'PART_OF', 'src': '临界区', 'dst': '临界资源', 'quote': source}],
            }]})

        provider.complete.side_effect = respond
        uploaded = self.client.post('/documents/import', files={'file': ('note.txt', source.encode())}).json()
        candidates = self.client.get(f"/documents/{uploaded['docId']}/candidates").json()
        self.assertEqual([item['label'] for item in candidates], [source])
        with closing(db.connect(self.database)) as con:
            count = con.execute('SELECT COUNT(*) FROM relation WHERE doc_id=?', (uploaded['docId'],)).fetchone()[0]
            self.assertEqual(count, 0)

    def test_ai_import_adds_definitions_and_operations_and_reuses_the_graph(self):
        previous = self.client.get(f'/documents/{self.doc}/candidates').json()
        provider = self.use_model()
        pv = 'V 操作（又称 signal()）将 S 加 1，若加 1 后 S 仍小于等于 0，则从等待队列中唤醒一个阻塞进程。'
        definition = '一次仅允许一个进程访问的共享资源称为临界资源'

        def extract_graph(messages, **options):
            records = []
            for item in json.loads(messages[1]['content'])['单元']:
                source = item['原文']
                records.append({
                    'id': item['id'], 'concepts': [term for term in ('临界资源', 'signal()') if term in source],
                    'propositions': [
                        {'kind': 'boundary', 'quote': quote}
                        for quote in (pv, definition, '材料从未说过的命题') if quote in source or quote.startswith('材料')
                    ],
                    'relations': [{'type': 'CAUSES', 'src': '互斥', 'dst': '死锁', 'quote': SAMPLE_QUOTE}]
                    if SAMPLE_QUOTE in source else [],
                })
            return json.dumps({'units': records}, ensure_ascii=False)

        provider.complete.side_effect = extract_graph
        first = self.post('/documents/import-sample')
        self.assertEqual(first['docId'], self.doc)
        self.assertEqual(first['extractionMode'], 'ai')
        self.assertEqual(first['graphVersion'], 'g-v2')
        enrichment = self.client.get(f'/documents/{self.doc}/candidates').json()
        self.assertEqual({item['label'] for item in enrichment} - {item['label'] for item in previous}, {pv, definition})
        call_count = provider.complete.call_count
        self.assertGreater(call_count, 0)
        self.assertEqual(self.post('/documents/import-sample'), first)
        self.assertEqual(provider.complete.call_count, call_count)
        with closing(db.connect(self.database)) as con:
            unsafe = con.execute(
                "SELECT COUNT(*) FROM relation r JOIN evidence e ON e.evidence_id = r.evidence_id"
                " WHERE r.rel_type = 'CAUSES' AND e.quote LIKE '%必要条件%'"
            ).fetchone()[0]
            self.assertEqual(unsafe, 0)
