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
        ]
        session = self.lock(self.deadlock['id'])
        question, = self.generate(session)
        self.assertEqual(question['origin'], 'ai')
        self.assertNotIn('referencePoints', question)
        source_input = json.loads(provider.complete.call_args_list[0].args[0][1]['content'])['重点']
        self.assertEqual([(item['id'], item['引文']) for item in source_input], [(self.deadlock['id'], SAMPLE_QUOTE)])
        self.assertEqual(self.generate(session), [question])
        url = f"/questions/{question['questionId']}/answer"
        grade = self.post(url, {'text': '列得出四条，但只要互斥就会死锁。'})
        self.assertEqual((grade['verdict'], grade['origin']), ('incorrect', 'ai'))
        self.assertEqual(grade['referencePoints'], points)
        cite, = grade['citations']
        start, end = cite['charSpan']
        self.assertEqual(cite['context'][start:end], SAMPLE_QUOTE)
        self.assertEqual(self.post(url, {'text': '新答案'}), grade)
        self.assertEqual(provider.complete.call_count, 3)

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

        provider.complete.side_effect = None
        provider.complete.return_value = json.dumps({
            'checks': [{'status': 'hit', 'quote': SAMPLE_QUOTE}], 'contradiction': False,
            'reason': '回答完整。', 'sourceId': self.deadlock['evidence']['evidenceId'],
        })
        self.assertEqual(self.post(url, {'text': SAMPLE_QUOTE})['verdict'], 'correct')

    def test_ai_includes_the_first_correct_step_in_partial_credit(self):
        provider = self.use_model()
        provider.complete.side_effect = [
            self.model_question(SAMPLE_QUOTE), self.accept_model_question(),
            json.dumps({
                'checks': [{'status': 'partial', 'quote': '互斥'}], 'contradiction': False,
                'reason': '答出一个必要条件，另外三项遗漏。', 'sourceId': self.deadlock['evidence']['evidenceId'],
            }),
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
