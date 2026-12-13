"""图谱链接路的硬约束测试。

重点不是覆盖率，而是把计划书里最容易做错、做错了又最贵的几条钉死：
- char_span 必须与 content 严格对应，错位要能被抓出来
- 引文找不到就拒收，不猜位置
- PART_OF 环形属主要拦，CAUSES 成环不能误判
- inferred / guessed 即使被点成 approved 也进不了可用集合
- 同一份材料重复导入不产生重复数据，也不产生新版本
"""

from __future__ import annotations

import pathlib
import tempfile
import unittest

from server import candidates, db, extract, mapping, repo, splitter, validate
from server.pipeline import ingest_and_build

SAMPLE_MD = pathlib.Path(__file__).resolve().parent.parent / 'data' / 'samples' / 'os_ch3_ch4.md'
SAMPLE_REL = pathlib.Path(__file__).resolve().parent.parent / 'data' / 'samples' / 'os_ch3_ch4.relations.json'


class GraphTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = pathlib.Path(self.tmp.name) / 'test.db'
        self.con = db.connect(self.db_path)
        db.init_db(self.con)

    def tearDown(self) -> None:
        self.con.close()
        self.tmp.cleanup()

    def _make_unit(self, doc_id: str, content: str, order: float = 1.0) -> str:
        unit_id = db.short_id('u', doc_id, content)
        self.con.execute(
            'INSERT INTO knowledge_unit (unit_id, doc_id, parent_unit_id, is_split_parent,'
            ' order_index, heading_path, source_locator, content, char_len, doc_version, created_at)'
            " VALUES (?,?,NULL,0,?,'测试','{}',?,?,1,?)",
            (unit_id, doc_id, order, content, len(content), db.now()),
        )
        return unit_id

    def _make_doc(self) -> str:
        doc_id, _ = repo.get_or_create_doc(
            self.con, title='t.md', fmt='markdown', origin='', origin_path='t.md',
            sha256='deadbeef', byte_size=1, parser_version='p', norm_version='n',
        )
        return doc_id

    def _make_concept(self, doc_id: str, name: str) -> str:
        concept_id = db.short_id('c', doc_id, name)
        self.con.execute(
            "INSERT INTO concept (concept_id, doc_id, canonical_name, review_status, created_at)"
            " VALUES (?,?,?,'validated',?)",
            (concept_id, doc_id, name, db.now()),
        )
        return concept_id

    def _make_relation(self, doc_id: str, rel_type: str, src: str, dst: str, evidence_id=None) -> str:
        relation_id = db.short_id('r', doc_id, rel_type, src, dst)
        self.con.execute(
            'INSERT INTO relation (relation_id, doc_id, rel_type, src_kind, src_id, dst_kind, dst_id,'
            " evidence_id, evidence_type, review_status, created_at)"
            " VALUES (?,?,?,'concept',?,'concept',?,?,'explicit','candidate',?)",
            (relation_id, doc_id, rel_type, src, dst, evidence_id, db.now()),
        )
        self.con.commit()
        return relation_id


QUOTE = '互斥是产生死锁的必要条件之一。'


class TestCharSpan(GraphTestCase):
    def _insert_evidence(self, doc_id: str, start: int, end: int, quote: str = QUOTE) -> None:
        unit_id = self._make_unit(doc_id, QUOTE + '后续补充一句话。')
        self.con.execute(
            'INSERT INTO evidence (evidence_id, unit_id, proposition_id, quote, span_start, span_end,'
            " doc_version, check_status, created_at) VALUES ('e1',?,NULL,?,?,?,1,'pending',?)",
            (unit_id, quote, start, end, db.now()),
        )
        self.con.commit()

    def test_correct_span_passes(self) -> None:
        doc_id = self._make_doc()
        self._insert_evidence(doc_id, 0, len(QUOTE))
        counts = validate.revalidate_evidence(self.con, doc_id)
        self.assertEqual(counts.get('ok'), 1)

    def test_shifted_span_is_caught(self) -> None:
        doc_id = self._make_doc()
        self._insert_evidence(doc_id, 1, 1 + len(QUOTE))
        counts = validate.revalidate_evidence(self.con, doc_id)
        self.assertEqual(counts.get('span_mismatch'), 1)

    def test_out_of_range_is_caught(self) -> None:
        doc_id = self._make_doc()
        self._insert_evidence(doc_id, 3, 99)
        counts = validate.revalidate_evidence(self.con, doc_id)
        self.assertEqual(counts.get('out_of_range'), 1)

    def test_half_open_interval_is_off_by_one_safe(self) -> None:
        """[start, end) 左闭右开：end 若少 1，必须判为不一致。"""
        doc_id = self._make_doc()
        self._insert_evidence(doc_id, 0, len(QUOTE) - 1)
        counts = validate.revalidate_evidence(self.con, doc_id)
        self.assertEqual(counts.get('span_mismatch'), 1)


class TestQuoteImport(GraphTestCase):
    def test_access_does_not_establish_membership(self):
        doc = self._make_doc()
        child = self._make_concept(doc, '临界区')
        parent = self._make_concept(doc, '临界资源')
        text = '进程中访问临界资源的那段代码称为临界区。'
        unit = splitter.SplitUnit(unit_id=self._make_unit(doc, text), order_index=1, heading_path='', content=text)
        result = candidates.import_relations(self.con, doc, [unit], [
            {'src': '临界区', 'dst': '临界资源', 'rel_type': 'PART_OF', 'quote': text},
        ])
        self.assertEqual(result['imported'], 0)
        self.assertIn('归属', result['skipped'][0]['reason'])
        self.con.execute(
            'INSERT INTO evidence (evidence_id,unit_id,quote,span_start,span_end,doc_version,check_status,created_at)'
            " VALUES ('e1',?,?,0,?,1,'ok',?)", (unit.unit_id, text, len(text), db.now()),
        )
        ident = self._make_relation(doc, 'PART_OF', child, parent, 'e1')
        row = self.con.execute('SELECT * FROM relation WHERE relation_id=?', (ident,)).fetchone()
        self.assertFalse(validate.check_relation_row(self.con, row)[0])
        db.init_db(self.con)
        self.assertEqual(self.con.execute('SELECT review_status FROM relation').fetchone()[0], 'rejected')
        self.con.execute("UPDATE relation SET review_status = 'approved' WHERE relation_id = ?", (ident,))
        db.init_db(self.con)
        self.assertEqual(self.con.execute('SELECT review_status FROM relation').fetchone()[0], 'approved')
        self.assertFalse(validate.part_of_evidence_error('模块属于系统，模块还会访问系统。', '模块', '系统'))

    def test_relation_with_missing_quote_is_rejected(self) -> None:
        doc_id = self._make_doc()
        units = [splitter.SplitUnit(
            unit_id=self._make_unit(doc_id, '互斥是产生死锁的必要条件之一。'),
            order_index=1.0, heading_path='测试', heading_list=['测试'],
            source_locator='{}', content='互斥是产生死锁的必要条件之一。',
        )]
        self._make_concept(doc_id, '互斥')
        self._make_concept(doc_id, '死锁')
        self.con.commit()

        result = candidates.import_relations(self.con, doc_id, units, [
            {'rel_type': 'CAUSES', 'src': '互斥', 'dst': '死锁',
             'quote': '这句话材料里根本没有写。'},
        ])
        self.assertEqual(result['imported'], 0)
        self.assertEqual(len(result['skipped']), 1)
        self.assertIn('找不到', result['skipped'][0]['reason'])
        self.assertEqual(
            self.con.execute('SELECT COUNT(*) FROM relation').fetchone()[0], 0
        )

    def test_relation_with_missing_concept_is_rejected(self) -> None:
        doc_id = self._make_doc()
        content = '互斥是产生死锁的必要条件之一。'
        units = [splitter.SplitUnit(
            unit_id=self._make_unit(doc_id, content), order_index=1.0,
            heading_path='测试', heading_list=['测试'], source_locator='{}', content=content,
        )]
        self._make_concept(doc_id, '互斥')
        self.con.commit()

        result = candidates.import_relations(self.con, doc_id, units, [
            {'rel_type': 'CAUSES', 'src': '互斥', 'dst': '死锁', 'quote': content},
        ])
        self.assertEqual(result['imported'], 0)
        self.assertIn('概念不存在', result['skipped'][0]['reason'])


class TestCycleConstraint(GraphTestCase):
    def test_part_of_cycle_is_detected(self) -> None:
        doc_id = self._make_doc()
        a = self._make_concept(doc_id, '甲')
        b = self._make_concept(doc_id, '乙')
        c = self._make_concept(doc_id, '丙')
        self._make_relation(doc_id, 'PART_OF', a, b)
        self._make_relation(doc_id, 'PART_OF', b, c)
        self._make_relation(doc_id, 'PART_OF', c, a)

        cycles = validate.find_part_of_cycles(self.con, doc_id)
        self.assertEqual(len(cycles), 1)
        self.assertEqual(len(cycles[0]), 4)  # 甲→乙→丙→甲

    def test_causes_cycle_is_not_flagged(self) -> None:
        doc_id = self._make_doc()
        a = self._make_concept(doc_id, '甲')
        b = self._make_concept(doc_id, '乙')
        self._make_relation(doc_id, 'CAUSES', a, b)
        self._make_relation(doc_id, 'CAUSES', b, a)

        # 因果互指在材料里是可能出现的，不能当成归属环报错
        self.assertEqual(validate.find_part_of_cycles(self.con, doc_id), [])

    def test_relation_without_evidence_cannot_validate(self) -> None:
        doc_id = self._make_doc()
        a = self._make_concept(doc_id, '甲')
        b = self._make_concept(doc_id, '乙')
        self._make_relation(doc_id, 'PART_OF', a, b, evidence_id=None)

        promoted = validate.promote_validated(self.con, doc_id)
        self.assertEqual(promoted['relation_validated'], 0)
        self.assertEqual(len(promoted['relation_blocked']), 1)


class TestUsableIsolation(GraphTestCase):
    def test_inferred_never_reaches_usable(self) -> None:
        doc_id = self._make_doc()
        unit_id = self._make_unit(doc_id, '推断内容。')
        self.con.execute(
            'INSERT INTO proposition (proposition_id, doc_id, statement, kind, evidence_type,'
            " is_objective, review_status, created_at)"
            " VALUES ('p_inf',?,'推断的命题','cause','inferred',1,'approved',?)",
            (doc_id, db.now()),
        )
        self.con.execute(
            'INSERT INTO evidence (evidence_id, unit_id, proposition_id, quote, span_start, span_end,'
            " doc_version, check_status, created_at) VALUES ('e_inf',?,'p_inf','推断内容。',0,5,1,'ok',?)",
            (unit_id, db.now()),
        )
        self.con.commit()

        usable = self.con.execute(
            'SELECT COUNT(*) FROM usable_proposition WHERE proposition_id = %s' % "'p_inf'"
        ).fetchone()[0]
        self.assertEqual(usable, 0, 'inferred 即使 approved 也不能进入可用集合')

    def test_explicit_approved_with_ok_evidence_is_usable(self) -> None:
        doc_id = self._make_doc()
        unit_id = self._make_unit(doc_id, '互斥是必要条件。')
        self.con.execute(
            'INSERT INTO proposition (proposition_id, doc_id, statement, kind, evidence_type,'
            " is_objective, review_status, created_at)"
            " VALUES ('p_ok',?,'互斥是必要条件','boundary','explicit',1,'approved',?)",
            (doc_id, db.now()),
        )
        self.con.execute(
            'INSERT INTO evidence (evidence_id, unit_id, proposition_id, quote, span_start, span_end,'
            " doc_version, check_status, created_at) VALUES ('e_ok',?,'p_ok','互斥是必要条件',0,7,1,'ok',?)",
            (unit_id, db.now()),
        )
        self.con.commit()

        usable = self.con.execute("SELECT COUNT(*) FROM usable_proposition WHERE proposition_id = 'p_ok'").fetchone()[0]
        self.assertEqual(usable, 1)


class TestPipelineEndToEnd(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.con = db.connect(pathlib.Path(self.tmp.name) / 'e2e.db')
        db.init_db(self.con)

    def tearDown(self) -> None:
        self.con.close()
        self.tmp.cleanup()

    def test_parallel_definitions_and_causal_events_have_exact_spans(self):
        texts = [
            '缓存失效是由于索引冲突导致查询失败。',
            '当请求过多时服务超时，任务无法完成，最终导致处理失败。',
            '阻塞态不会导致死锁。',
            '增大窗口会减少请求次数，也可能增大内存占用。',
            '增大 k 会提高计算成本。',
            '重复提交会校验失败。',
            '减少资源不会增加吞吐量。',
            '增大窗口可能会减少请求次数。',
            '学生会处理错误。',
            '蓝色表示“可回收物”，属于生活垃圾。',
            '程序抛出 IOError，属于受检错误。',
            '“输入错误”不属于系统异常。',
            '进程是资源保护的基本单位；线程是调度的基本单位。',
        ]
        result = extract.extract(texts)
        self.assertEqual({(r.src_ref, r.rel_type, r.dst_ref) for r in result.relations}, {
            ('索引冲突', 'CAUSES', '缓存失效'), ('服务超时', 'CAUSES', '处理失败'),
            ('进程', 'CONTRASTS_WITH', '线程'),
            ('增大窗口', 'CAUSES', '减少请求次数'), ('重复提交', 'CAUSES', '校验失败'),
            ('增大 k', 'CAUSES', '提高计算成本'),
            ('可回收物', 'PART_OF', '生活垃圾'), ('IOError', 'PART_OF', '受检错误'),
        })
        for rel in result.relations:
            self.assertEqual(texts[rel.unit_index][rel.start:rel.end], rel.quote)
        for concept in result.concepts:
            for surface in concept.surfaces:
                self.assertEqual(texts[surface.unit_index][surface.start:surface.end], surface.surface)

    def test_build_produces_located_evidence_and_blocks_bad_quote(self) -> None:
        report = ingest_and_build(
            self.con, SAMPLE_MD, relations_path=str(SAMPLE_REL)
        )
        stats = report['stats']
        self.assertGreater(stats['unit'], 8)
        self.assertGreater(stats['concept'], 10)
        self.assertGreater(stats['proposition'], 10)
        self.assertEqual(stats['evidence'], stats['evidence_ok'], '所有证据都应定位成功')
        self.assertEqual(stats['surface'], stats['surface_ok'], '所有原文写法都应定位成功')
        self.assertEqual(report['promoted']['part_of_cycles'], [])
        skipped = report['relation_import']['skipped']
        self.assertEqual(len(skipped), 2)
        self.assertTrue(any('必要条件' in row['reason'] for row in skipped))
        self.assertTrue(any('引文在材料里找不到' in row['reason'] for row in skipped))
        self.assertEqual(stats['usable_proposition'], 0, '未人工确认前不应有可用命题')

    def test_rebuild_is_idempotent(self) -> None:
        first = ingest_and_build(self.con, SAMPLE_MD, relations_path=str(SAMPLE_REL))
        counts_first = dict(first['stats'])

        second = ingest_and_build(self.con, SAMPLE_MD, relations_path=str(SAMPLE_REL))
        self.assertTrue(second['doc_reused'])
        self.assertFalse(second['version_created'])
        self.assertEqual(second['units_added'], 0)
        for key, value in counts_first.items():
            self.assertEqual(second['stats'][key], value, f'{key} 在重复导入后发生了变化')


class TestFieldMapping(unittest.TestCase):
    """外部输入字段名千奇百怪，必须先收敛成规范候选再落库。"""

    QUOTE = '互斥是产生死锁的必要条件之一。'

    def test_field_aliases_are_normalized(self) -> None:
        adapted, reason = mapping.adapt_relation({
            'type': 'part_of', 'source': '线程', 'target': '进程', 'quote': self.QUOTE,
        })
        self.assertEqual(reason, '')
        self.assertEqual(adapted['rel_type'], 'PART_OF')
        self.assertEqual(adapted['src'], '线程')
        self.assertEqual(adapted['dst'], '进程')

    def test_chinese_enum_is_normalized(self) -> None:
        adapted, _ = mapping.adapt_relation({
            'relation_type': '因果', 'head': '互斥', 'tail': '死锁', 'evidence_quote': self.QUOTE,
        })
        self.assertEqual(adapted['rel_type'], 'CAUSES')

    def test_unknown_enum_is_rejected_not_guessed(self) -> None:
        adapted, reason = mapping.adapt_relation({
            'type': 'related_to', 'src': '甲', 'dst': '乙', 'quote': self.QUOTE,
        })
        self.assertIsNone(adapted)
        self.assertIn('认不出', reason)

    def test_missing_evidence_type_defaults_to_inferred(self) -> None:
        """模型没说证据性质时，不能默认成「原文明确支持」。"""
        adapted, _ = mapping.adapt_relation({
            'rel_type': 'CAUSES', 'src': '互斥', 'dst': '死锁', 'quote': self.QUOTE,
        })
        self.assertEqual(adapted['evidence_type'], 'inferred')

    def test_structured_citation_is_unwrapped(self) -> None:
        adapted, _ = mapping.adapt_relation({
            'rel_type': 'CAUSES', 'src': '互斥', 'dst': '死锁',
            'citation': {'quote': self.QUOTE, 'char_span': [0, 15]},
        })
        self.assertEqual(adapted['quote'], self.QUOTE)
        # 模型自报的 char_span 一律忽略，由程序反算
        self.assertNotIn('char_span', adapted)

    def test_extra_fields_are_dropped_not_fatal(self) -> None:
        adapted, _ = mapping.adapt_relation({
            'rel_type': 'CAUSES', 'src': '互斥', 'dst': '死锁', 'quote': self.QUOTE,
            'confidence': 0.9, '模型版本': 'v2',
        })
        self.assertEqual(sorted(adapted['dropped_fields']), sorted(['confidence', '模型版本']))

    def test_self_loop_and_missing_quote_are_rejected(self) -> None:
        self.assertIsNone(mapping.adapt_relation(
            {'rel_type': 'CAUSES', 'src': '死锁', 'dst': '死锁', 'quote': self.QUOTE})[0])
        self.assertIsNone(mapping.adapt_relation(
            {'rel_type': 'CAUSES', 'src': '互斥', 'dst': '死锁'})[0])

    def test_dto_matches_frontend_field_names(self) -> None:
        """前端 prototype 用的是 id/name 与 source/target/type，DTO 必须对齐。"""
        row = {'concept_id': 'c_1', 'canonical_name': '死锁', 'review_status': 'approved'}
        self.assertEqual(mapping.to_dto_concept(row), {
            'id': 'c_1', 'name': '死锁', 'review_status': 'approved',
        })

        rel_row = {
            'relation_id': 'r_1', 'src_id': 'c_1', 'dst_id': 'c_2', 'rel_type': 'CAUSES',
            'review_status': 'approved', 'evidence_type': 'explicit',
            'unit_id': 'u_1', 'quote': self.QUOTE, 'span_start': 0, 'span_end': 15,
        }
        dto = mapping.to_dto_relation(rel_row)
        self.assertEqual(set(dto), {'id', 'source', 'target', 'type', 'review_status',
                                    'evidence_type', 'citation'})
        self.assertEqual(dto['citation']['char_span'], [0, 15])


class TestLongUnitSplit(unittest.TestCase):
    def test_long_paragraph_keeps_parent_and_children(self) -> None:
        long_text = '这是一个用于测试的较长句子，它需要被拆分。' * 20
        raw = f'# 标题\n\n## 小节\n\n{long_text}\n'
        units = splitter.split_markdown('doc_test', raw)

        parents = [unit for unit in units if unit.is_split_parent == 1]
        children = [unit for unit in units if unit.parent_unit_id]
        self.assertEqual(len(parents), 1)
        self.assertGreater(len(children), 1)
        self.assertTrue(all(child.parent_unit_id == parents[0].unit_id for child in children))


if __name__ == '__main__':
    unittest.main()
