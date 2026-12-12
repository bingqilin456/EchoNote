"""按材料构建概念索引。审核界面可以看候选，检索和出题只沿已确认关系走一步。"""

from collections import defaultdict
import json
import re
import sqlite3

from . import db, mapping, repo, validate

USER_REJECTION = '用户在图谱中否决'


def citation(row: sqlite3.Row) -> dict:
    return {
        'evidenceId': row['evidence_id'], 'unitId': row['unit_id'], 'quote': row['quote'],
        'charSpan': [row['span_start'], row['span_end']], 'sourceLocator': json.loads(row['source_locator']),
        'docVersion': row['doc_version'], 'context': row['content'],
    }


class Graph:
    def __init__(self, con: sqlite3.Connection, doc_id: str, objectives: list[dict], *, source_node: str = ''):
        self.nodes = {}
        self.edges = {}
        self.sources = defaultdict(list)
        self.adj = defaultdict(list)
        self.objectives = {obj['id']: obj for obj in objectives}
        by_unit = defaultdict(list)
        for obj in objectives:
            by_unit[obj['evidence']['unitId']].append(obj)

        surfaces = con.execute(
            """SELECT c.*, s.surface_id AS evidence_id, s.surface AS quote, s.unit_id,
                      s.span_start, s.span_end, s.doc_version, u.source_locator, u.content
               FROM concept c JOIN concept_surface s USING(concept_id)
               JOIN knowledge_unit u ON u.unit_id=s.unit_id AND u.doc_id=c.doc_id
               JOIN source_doc d ON d.doc_id=c.doc_id AND d.doc_version=u.doc_version
               WHERE c.doc_id=? AND c.review_status IN ('validated','approved')
                 AND s.check_status='ok' AND s.doc_version=u.doc_version AND u.quality<>'unusable'
               ORDER BY u.order_index,s.span_start,s.span_end DESC,c.concept_id""", (doc_id,)
        )
        for row in surfaces:
            start, end = row['span_start'], row['span_end']
            if end > len(row['content']) or row['content'][start:end] != row['quote']:
                continue
            key = row['concept_id']
            if key not in self.nodes:
                self.nodes[key] = {**mapping.to_dto_concept(row), 'aliases': [], 'objectiveIds': []}
            node = self.nodes[key]
            if row['quote'] != node['name'] and row['quote'] not in node['aliases']:
                node['aliases'].append(row['quote'])
            if key == source_node and (not self.sources[key] or self.sources[key][-1]['unitId'] != row['unit_id']):
                self.sources[key].append(citation(row))
            for obj in by_unit[row['unit_id']]:
                left, right = obj['evidence']['charSpan']
                if left <= start and end <= right and obj['id'] not in node['objectiveIds']:
                    node['objectiveIds'].append(obj['id'])

        cycles = {n for cycle in validate.find_part_of_cycles(con, doc_id) for n in cycle}
        rows = con.execute(
            """SELECT r.*, e.unit_id, e.span_start, e.span_end, e.quote, e.doc_version,
                      u.source_locator, u.content, usable.relation_id AS approved_id
               FROM relation r JOIN evidence e USING(evidence_id)
               JOIN knowledge_unit u ON u.unit_id=e.unit_id AND u.doc_id=r.doc_id
               JOIN source_doc d ON d.doc_id=r.doc_id AND d.doc_version=u.doc_version
               LEFT JOIN usable_relation usable ON usable.relation_id=r.relation_id
               WHERE r.doc_id=? AND r.src_kind='concept' AND r.dst_kind='concept'
                 AND r.duplicate_of IS NULL AND r.evidence_type='explicit' AND e.check_status='ok'
                 AND (r.review_status IN ('validated','approved')
                      OR (r.review_status='rejected' AND r.reject_reason=?))
                 AND u.quality<>'unusable'
               ORDER BY CASE r.review_status WHEN 'rejected' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                        u.order_index, e.span_start, r.rel_type, r.relation_id""", (doc_id, USER_REJECTION)
        )
        contrasts = set()
        for row in rows:
            src, dst = row['src_id'], row['dst_id']
            if src not in self.nodes or dst not in self.nodes:
                continue
            if row['rel_type'] == 'PART_OF' and (src in cycles or dst in cycles):
                continue
            if not validate.check_relation_row(con, row)[0] or validate.check_evidence_row(con, row)[0] != 'ok':
                continue
            # 旧库中有些引文只提到其中一个端点，不能据此给概念连边。
            if not all(any(word in row['quote'] for word in [node['name'], *node['aliases']])
                       for node in (self.nodes[src], self.nodes[dst])):
                continue
            # 模型与人工样例可能从两端分别给出同一对比。优先沿用人工审核结果。
            if row['rel_type'] == 'CONTRASTS_WITH':
                pair = frozenset((src, dst))
                if pair in contrasts:
                    continue
                contrasts.add(pair)
            edge = mapping.to_dto_relation(row)
            edge['citation'] = citation(row)
            self.edges[edge['id']] = edge
            if row['approved_id']:
                self.adj[src].append((edge, dst))
                self.adj[dst].append((edge, src))

    def search(self, query: str, node_id: str, kind: str, direction: str) -> dict:
        needle = query.strip().casefold()
        exact, partial = [], []
        for node in self.nodes.values():
            if node_id and node['id'] != node_id:
                continue
            words = [word.casefold() for word in [node['name'], *node['aliases']]]
            if needle in words:
                exact.append(node['id'])
            elif not needle or any(needle in word for word in words):
                partial.append(node['id'])
        # 精确命中后只扩展该概念，避免把同前缀的其他术语也作为检索起点。
        matches = exact or partial
        seen = set()
        paths = []
        for key in matches:
            for edge, other in self.adj[key]:
                if edge['id'] in seen or (kind and edge['type'] != kind):
                    continue
                way = 'both' if edge['type'] == 'CONTRASTS_WITH' else ('out' if edge['source'] == key else 'in')
                if direction not in ('both', way) and way != 'both':
                    continue
                seen.add(edge['id'])
                paths.append({'from': key, 'to': other, 'direction': way, 'edge': edge})
        return {'matches': matches, 'paths': paths, 'sources': self.sources.get(node_id, [])}

    def contexts(self) -> dict:
        """只把已确认的一跳关系交给出题模型，保留出处，不扩展评分范围。"""
        result = defaultdict(list)
        for key, node in self.nodes.items():
            for ident in node['objectiveIds']:
                evidence = self.objectives[ident]['evidence']
                headings = evidence['sourceLocator'].get('heading_path', [])
                # 总标题常常列出整门课的主题，只看具体小节中独立出现的概念。
                local_titles = headings[1:] if len(headings) > 1 else headings
                topic = any(node['name'] in re.split(r'[\s、与及和的/：:]+', title) for title in local_titles)
                for edge, other in self.adj[key]:
                    # 同一段或两个端点同时出现时优先，避免正文偶然提及的概念挤掉直接相关的边。
                    same_unit = edge['citation']['unitId'] == evidence['unitId']
                    both = ident in self.nodes[other]['objectiveIds']
                    if not (same_unit or both or topic):
                        continue
                    context = {
                        'id': edge['id'], 'source': self.nodes[edge['source']]['name'],
                        'type': edge['type'], 'target': self.nodes[edge['target']]['name'],
                        'quote': edge['citation']['quote'],
                    }
                    if context not in result[ident]:
                        result[ident].append(context)
        for ident, items in result.items():
            unit = self.objectives[ident]['evidence']['unitId']
            items.sort(key=lambda item: self.edges[item['id']]['citation']['unitId'] != unit)
            del items[4:]
        return result

    def supplements(self, objective: dict) -> dict:
        """只采用锁定时已确认、现在仍有效、与主引文同段且有补充内容的关系引文。"""
        eligible = self.contexts()[objective['id']]
        primary = objective['evidence']
        citations = {}
        for item in objective.get('relations', []):
            if item not in eligible:
                continue
            ev = self.edges[item['id']]['citation']
            if ev['unitId'] == primary['unitId'] and ev['quote'] not in primary['quote']:
                citations[ev['evidenceId']] = ev
        return citations


def record_review(con: sqlite3.Connection, doc_id: str, edge: dict, status: str) -> str:
    """由调用方在同一写事务中完成版本检查、校验、审核和快照。"""
    reason = USER_REJECTION if status == 'rejected' else None
    con.execute('UPDATE relation SET review_status=?, reject_reason=? WHERE doc_id=? AND relation_id=?',
                (status, reason, doc_id, edge['id']))
    action = {'approved': 'confirm', 'rejected': 'reject', 'validated': 'edit'}[status]
    con.execute(
        """INSERT INTO review_log (entity_kind, entity_id, action, before_json, after_json, operator, created_at)
           VALUES ('relation',?,?,?,?, 'web',?)""",
        (edge['id'], action, json.dumps({'status': edge['review_status']}), json.dumps({'status': status}), db.now()),
    )
    return repo.create_graph_version(con, doc_id, commit=False)[0]
