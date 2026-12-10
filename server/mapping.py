"""字段映射层：外部输入 → 规范候选（IR）→ 表字段 / 对外 DTO。

为什么单独一层：
模型或人工送进来的东西字段名、枚举写法、结构层级都不统一（`type` / `relation_type` /
`rel_type`；`causal` / `cause` / `因果`；一个概念带 0 个或 3 个原文写法）。
直接拼 SQL 会把脏结构写进库，后面每一层都要带着错误位置跑。

所以所有外部输入先收敛到「规范候选」，再由规范候选展开成表的行：
    外部 JSON ──adapt──> IR ──validate──> 表字段
     表字段 ──to_dto──> 前端 DTO（字段名与 prototype/data.js 对齐，前端不用改）

原则：**宁拒收，不猜测。** 拒收必须带原因返回，由调用方写日志。
"""

from __future__ import annotations

import sqlite3

# ---- 枚举归一（同义词表，不做模糊匹配，认不出就拒收）

REL_TYPE_ALIASES = {
    'part_of': 'PART_OF', 'partof': 'PART_OF', '属于': 'PART_OF', '归属': 'PART_OF',
    'causes': 'CAUSES', 'cause': 'CAUSES', '导致': 'CAUSES', '因果': 'CAUSES',
    'contrasts_with': 'CONTRASTS_WITH', 'contrast': 'CONTRASTS_WITH',
    'compare': 'CONTRASTS_WITH', '对比': 'CONTRASTS_WITH',
}

EVIDENCE_TYPE_ALIASES = {
    'explicit': 'explicit', '明确': 'explicit', '原文': 'explicit',
    'inferred': 'inferred', '推断': 'inferred', '推测': 'inferred',
    'guessed': 'guessed', '猜测': 'guessed', '模型补充': 'guessed',
}

PROPOSITION_KIND_ALIASES = {
    'cause': 'cause', 'causal': 'cause', '因果': 'cause', 'reason': 'cause',
    'boundary': 'boundary', 'condition': 'boundary', '条件': 'boundary', '边界': 'boundary',
    'contrast': 'contrast', 'compare': 'contrast', '对比': 'contrast', '区分': 'contrast',
}

# 每条关系允许出现的外部字段（多余字段丢弃并回传，不报错）
RELATION_INPUT_FIELDS = (
    'rel_type', 'type', 'relation_type',
    'src', 'source', 'head', 'from',
    'dst', 'target', 'tail', 'to',
    'quote', 'evidence_quote', 'citation',
    'evidence_type', 'unit_hint', 'note',
)


def _norm_key(raw: object) -> str:
    return str(raw or '').strip().lower().replace(' ', '').replace('-', '_')


def normalize_rel_type(raw: object) -> str | None:
    return REL_TYPE_ALIASES.get(_norm_key(raw))


def normalize_kind(raw: object) -> str | None:
    return PROPOSITION_KIND_ALIASES.get(_norm_key(raw))


def normalize_evidence_type(raw: object, *, default: str = 'inferred') -> str:
    """**缺省一律按 inferred**——模型没说清证据性质时，不能默认成「原文明确支持」。"""
    if raw is None or str(raw).strip() == '':
        return default
    return EVIDENCE_TYPE_ALIASES.get(_norm_key(raw), default)


def _first(item: dict, *keys: str) -> object:
    for key in keys:
        if item.get(key) not in (None, ''):
            return item[key]
    return None


def adapt_relation(item: dict) -> tuple[dict | None, str]:
    """把任意写法的一条关系收敛成规范候选。返回 (候选, 拒收原因)。"""
    if not isinstance(item, dict):
        return None, '不是对象'

    rel_type = normalize_rel_type(_first(item, 'rel_type', 'type', 'relation_type'))
    if rel_type is None:
        return None, f'认不出的关系类型：{_first(item, "rel_type", "type", "relation_type")!r}'

    src = _first(item, 'src', 'source', 'head', 'from')
    dst = _first(item, 'dst', 'target', 'tail', 'to')
    if not src or not dst:
        return None, '缺少端点'
    if str(src) == str(dst):
        return None, '两端相同（自环）'

    quote = _first(item, 'quote', 'evidence_quote', 'citation')
    if isinstance(quote, dict):                      # 模型有时给结构化引文
        quote = quote.get('quote') or quote.get('text')
    if not quote:
        return None, '没有原文引文，不能落库'

    dropped = [key for key in item if key not in RELATION_INPUT_FIELDS]
    return {
        'rel_type': rel_type,
        'src': str(src).strip(),
        'dst': str(dst).strip(),
        'quote': str(quote).strip(),
        'evidence_type': normalize_evidence_type(item.get('evidence_type')),
        'unit_hint': item.get('unit_hint'),
        'dropped_fields': dropped,
    }, ''


# ---- 对外 DTO：字段名与 prototype/js/data.js 对齐，前端不用改结构

def to_dto_concept(row: sqlite3.Row) -> dict:
    return {
        'id': row['concept_id'],
        'name': row['canonical_name'],
        'review_status': row['review_status'],
    }


def to_dto_relation(row: sqlite3.Row) -> dict:
    """row 需带上 evidence 的 quote / span 与端点规范名（由查询 JOIN 提供）。"""
    return {
        'id': row['relation_id'],
        'source': row['src_id'],
        'target': row['dst_id'],
        'type': row['rel_type'],
        'review_status': row['review_status'],
        'evidence_type': row['evidence_type'],
        'citation': {
            'unit_id': row['unit_id'],
            'quote': row['quote'],
            'char_span': [row['span_start'], row['span_end']],
        },
    }


RELATION_DTO_SQL = """
SELECT r.relation_id, r.src_id, r.dst_id, r.rel_type, r.review_status, r.evidence_type,
       e.unit_id, e.quote, e.span_start, e.span_end,
       cs.canonical_name AS src_name, cd.canonical_name AS dst_name
FROM relation r
JOIN evidence e ON e.evidence_id = r.evidence_id
JOIN concept cs ON cs.concept_id = r.src_id
JOIN concept cd ON cd.concept_id = r.dst_id
WHERE r.doc_id = ?
ORDER BY r.rel_type, cs.canonical_name
"""
