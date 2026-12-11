"""S6 程序校验。

只回答「结构是否合法、引文能否对应回材料」，**不判断语义是否正确**。
通过校验只代表可以进入人工确认队列，不代表内容可靠。

四条检查（计划书 §2.2 S6）：
1. 引用位置：content[start:end] 必须与 quote 完全一致（左闭右开）
2. 端点存在：关系两端的实体必须存在且未被否决
3. 类型与方向：只允许本期三类关系，端点类型必须匹配
4. 环约束：**仅对 PART_OF 归属子图**检查，CAUSES 成环合法，CONTRASTS_WITH 是对称关系
"""

from __future__ import annotations

import sqlite3

ALLOWED_REL_TYPES = {'PART_OF', 'CAUSES', 'CONTRASTS_WITH'}


def check_evidence_row(con: sqlite3.Connection, row: sqlite3.Row) -> tuple[str, str]:
    """返回 (check_status, 说明)。"""
    unit = con.execute(
        'SELECT content, doc_version FROM knowledge_unit WHERE unit_id = ?',
        (row['unit_id'],),
    ).fetchone()

    if unit is None:
        return 'unit_not_found', '引用的文本单元不存在'
    if unit['doc_version'] != row['doc_version']:
        return 'doc_version_mismatch', '单元版本与证据版本不一致'

    content = unit['content']
    start, end = row['span_start'], row['span_end']

    if start < 0 or end > len(content) or end <= start:
        return 'out_of_range', f'区间 [{start},{end}) 超出单元长度 {len(content)}'

    if content[start:end] != row['quote']:
        actual = content[start:end]
        return 'span_mismatch', f'区间实际文本为「{actual[:40]}」，与引用不一致'

    return 'ok', ''


def revalidate_evidence(con: sqlite3.Connection, doc_id: str) -> dict[str, int]:
    """对一份文档的全部证据与原文写法重新跑位置校验。"""
    counts: dict[str, int] = {}
    rows = con.execute(
        'SELECT e.* FROM evidence e JOIN knowledge_unit u ON u.unit_id = e.unit_id '
        'WHERE u.doc_id = ?',
        (doc_id,),
    ).fetchall()

    for row in rows:
        status, _ = check_evidence_row(con, row)
        con.execute('UPDATE evidence SET check_status = ? WHERE evidence_id = ?', (status, row['evidence_id']))
        counts[status] = counts.get(status, 0) + 1

    surfaces = con.execute(
        'SELECT s.* FROM concept_surface s JOIN knowledge_unit u ON u.unit_id = s.unit_id '
        'WHERE u.doc_id = ?',
        (doc_id,),
    ).fetchall()

    for row in surfaces:
        unit = con.execute(
            'SELECT content, doc_version FROM knowledge_unit WHERE unit_id = ?', (row['unit_id'],)
        ).fetchone()
        if unit is None:
            status = 'unit_not_found'
        elif unit['doc_version'] != row['doc_version']:
            status = 'span_mismatch'
        elif row['span_end'] > len(unit['content']) or row['span_start'] < 0:
            status = 'out_of_range'
        elif unit['content'][row['span_start']:row['span_end']] != row['surface']:
            status = 'span_mismatch'
        else:
            status = 'ok'
        con.execute('UPDATE concept_surface SET check_status = ? WHERE surface_id = ?', (status, row['surface_id']))
        counts[f'surface_{status}'] = counts.get(f'surface_{status}', 0) + 1

    con.commit()
    return counts


def find_part_of_cycles(con: sqlite3.Connection, doc_id: str) -> list[list[str]]:
    """只在 PART_OF 子图上找环。返回所有找到的环路径。"""
    rows = con.execute(
        "SELECT src_id, dst_id FROM relation "
        "WHERE doc_id = ? AND rel_type = 'PART_OF' AND review_status <> 'rejected'",
        (doc_id,),
    ).fetchall()

    adj: dict[str, list[str]] = {}
    for row in rows:
        adj.setdefault(row['src_id'], []).append(row['dst_id'])

    cycles: list[list[str]] = []
    color: dict[str, int] = {}
    path: list[str] = []

    def dfs(node: str) -> None:
        color[node] = 1
        path.append(node)
        for nxt in adj.get(node, []):
            if color.get(nxt, 0) == 1:
                idx = path.index(nxt)
                cycles.append(path[idx:] + [nxt])
            elif color.get(nxt, 0) == 0:
                dfs(nxt)
        path.pop()
        color[node] = 2

    for node in list(adj):
        if color.get(node, 0) == 0:
            dfs(node)
    return cycles


def check_relation_row(con: sqlite3.Connection, row: sqlite3.Row) -> tuple[bool, str]:
    """端点存在性 + 类型 + 证据可用性。返回 (是否通过, 原因)。"""
    if row['rel_type'] not in ALLOWED_REL_TYPES:
        return False, f'不支持的关系类型 {row["rel_type"]}'

    for kind_key, id_key in (('src_kind', 'src_id'), ('dst_kind', 'dst_id')):
        kind, ident = row[kind_key], row[id_key]
        if kind == 'concept':
            found = con.execute(
                "SELECT 1 FROM concept WHERE concept_id = ? AND review_status <> 'rejected'", (ident,)
            ).fetchone()
        elif kind == 'proposition':
            found = con.execute(
                "SELECT 1 FROM proposition WHERE proposition_id = ? AND review_status <> 'rejected'", (ident,)
            ).fetchone()
        else:
            return False, f'非法端点类型 {kind}'
        if found is None:
            return False, f'端点 {ident} 不存在或已被否决'

    if row['evidence_id'] is None:
        return False, '关系没有文本出处，只能留在构建日志'

    ev = con.execute(
        'SELECT check_status FROM evidence WHERE evidence_id = ?', (row['evidence_id'],)
    ).fetchone()
    if ev is None or ev['check_status'] != 'ok':
        return False, '关系引用的证据未通过位置校验'

    return True, ''


def promote_validated(con: sqlite3.Connection, doc_id: str) -> dict[str, object]:
    """把通过校验的候选从 candidate 升到 validated；未通过的原样留在候选，不伪装成已验证。"""
    evidence_ok_props = {
        row['proposition_id']
        for row in con.execute(
            "SELECT DISTINCT proposition_id FROM evidence "
            "WHERE proposition_id IS NOT NULL AND check_status = 'ok'"
        ).fetchall()
    }

    props = con.execute(
        "SELECT * FROM proposition WHERE doc_id = ? AND review_status = 'candidate'", (doc_id,)
    ).fetchall()
    promoted_props = 0
    blocked_props: list[str] = []
    for row in props:
        if row['proposition_id'] in evidence_ok_props:
            con.execute(
                "UPDATE proposition SET review_status = 'validated' WHERE proposition_id = ?",
                (row['proposition_id'],),
            )
            promoted_props += 1
        else:
            blocked_props.append(row['proposition_id'])

    cycles = find_part_of_cycles(con, doc_id)
    cycle_nodes = {node for cycle in cycles for node in cycle}

    rels = con.execute(
        "SELECT * FROM relation WHERE doc_id = ? AND review_status = 'candidate'", (doc_id,)
    ).fetchall()
    promoted_rels = 0
    blocked_rels: list[tuple[str, str]] = []
    for row in rels:
        ok, reason = check_relation_row(con, row)
        if ok and row['rel_type'] == 'PART_OF' and (row['src_id'] in cycle_nodes or row['dst_id'] in cycle_nodes):
            ok, reason = False, 'PART_OF 归属子图存在环，拒绝启用该边'
        if ok:
            con.execute(
                "UPDATE relation SET review_status = 'validated' WHERE relation_id = ?",
                (row['relation_id'],),
            )
            promoted_rels += 1
        else:
            con.execute(
                'UPDATE relation SET reject_reason = ? WHERE relation_id = ?', (reason, row['relation_id'])
            )
            blocked_rels.append((row['relation_id'], reason))

    concepts = con.execute(
        "SELECT c.* FROM concept c WHERE c.doc_id = ? AND c.review_status = 'candidate'", (doc_id,)
    ).fetchall()
    promoted_concepts = 0
    for row in concepts:
        has_surface = con.execute(
            "SELECT 1 FROM concept_surface WHERE concept_id = ? AND check_status = 'ok'",
            (row['concept_id'],),
        ).fetchone()
        if has_surface:
            con.execute(
                "UPDATE concept SET review_status = 'validated' WHERE concept_id = ?", (row['concept_id'],)
            )
            promoted_concepts += 1

    con.commit()
    return {
        'concept_validated': promoted_concepts,
        'proposition_validated': promoted_props,
        'proposition_blocked': blocked_props,
        'relation_validated': promoted_rels,
        'relation_blocked': blocked_rels,
        'part_of_cycles': cycles,
    }
