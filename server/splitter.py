"""S1 单元切分：Document IR 的 block → 图谱文本单元。

规则（计划书 §2.2 S1）：
- 标题 block 不进单元，只决定 `heading_path`（标题本身就是层级信号）；
- 正文 block 一段一单元；
- 过长单元按句拆分，并保留父单元与相邻上下文（父单元 `is_split_parent=1`）；
- 每个单元记录 `heading_path` 与 `source_locator`，便于回原文。

入口两个：`split_blocks()` 吃任意格式的 IR，`split_markdown()` 保留给旧调用。
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

from .converters import markdown_to_blocks
from .db import short_id
from .document import Block
from .normalize import normalize_text

PARSER_VERSION = 'md-ast-v1.0'
MAX_UNIT_CHARS = 400

_SENTENCE = re.compile(r'[^。！？；\n]+[。！？；]?')


@dataclass
class SplitUnit:
    unit_id: str
    order_index: float
    heading_path: str
    heading_list: list[str] = field(default_factory=list)
    source_locator: str = ''
    content: str = ''
    parent_unit_id: str | None = None
    is_split_parent: int = 0


def _split_sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCE.findall(text) if s.strip()]


def split_blocks(doc_id: str, blocks: list[Block]) -> list[SplitUnit]:
    """按文档顺序返回单元列表：父单元紧跟其后是它的句子子单元。"""
    units: list[SplitUnit] = []
    stack: dict[int, str] = {}
    seq = 0

    for block in blocks:
        if block.level is not None:                       # 标题只更新路径
            stack[block.level] = normalize_text(block.text)
            for deeper in [level for level in stack if level > block.level]:
                del stack[deeper]
            continue

        content = normalize_text(block.text)
        if not content:
            continue

        heading_list = [stack[level] for level in sorted(stack)]
        heading_path = ' / '.join(heading_list)
        base_index = float(seq * 100)
        seq += 1

        def locator(extra: dict | None = None) -> str:
            payload = {'heading_path': heading_list, **block.locator}
            if extra:
                payload.update(extra)
            return json.dumps(payload, ensure_ascii=False)

        if len(content) <= MAX_UNIT_CHARS:
            units.append(SplitUnit(
                unit_id=short_id('u', doc_id, heading_path, block.index, content),
                order_index=base_index, heading_path=heading_path, heading_list=heading_list,
                source_locator=locator(), content=content,
            ))
            continue

        parent_id = short_id('u', doc_id, heading_path, block.index, 'parent', content)
        units.append(SplitUnit(
            unit_id=parent_id, order_index=base_index, heading_path=heading_path,
            heading_list=heading_list, source_locator=locator({'split': 'parent'}),
            content=content, is_split_parent=1,
        ))
        for k, sentence in enumerate(_split_sentences(content), start=1):
            sentence = normalize_text(sentence)
            if not sentence:
                continue
            units.append(SplitUnit(
                unit_id=short_id('u', doc_id, heading_path, block.index, k, sentence),
                order_index=base_index + k / 1000.0, heading_path=heading_path,
                heading_list=heading_list, source_locator=locator({'sent_index': k}),
                content=sentence, parent_unit_id=parent_id,
            ))

    return units


def split_markdown(doc_id: str, raw: str) -> list[SplitUnit]:
    """兼容入口：直接给 Markdown 原文（内部先转 IR 再切）。"""
    return split_blocks(doc_id, markdown_to_blocks(raw))
