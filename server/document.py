"""Document IR：所有上传格式的统一中间态。

链路：任意格式 ──converter──> Document IR ──规则修复 + LLM 清洗──> splitter(S1) ──> 图谱

纪律（见 docs/spec/图谱schema与数据规范.md §4）：
- `block.text` 必须来自原文，**任何环节都不允许模型改写**；
- `block.index` 一经产生就不再变，清洗只减少 block（留空洞），不重新编号；
- `norm_version` / `clean_version` 任一变化，已有的 char_span 全部作废。
"""

from __future__ import annotations

import json
import pathlib
from dataclasses import dataclass, field

IR_VERSION = 'ir-v1'

# 清洗打标允许的取值（提示词与校验共用同一份清单，避免两边漂移）
ALLOWED_TAGS = (
    '正文', '标题', '目录', '页眉页脚', '参考文献', '附录',
    '习题答案', '代码', '表格残片', '乱码',
)

ALLOWED_ACTIONS = ('keep', 'drop', 'merge')


@dataclass
class Block:
    index: int
    text: str
    level: int | None = None          # 1-6 标题层级；None = 正文段
    tag: str = '正文'
    locator: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            'index': self.index,
            'text': self.text,
            'level': self.level,
            'tag': self.tag,
            'locator': self.locator,
        }

    @classmethod
    def from_dict(cls, obj: dict) -> 'Block':
        level = obj.get('level')
        return cls(
            index=int(obj['index']),
            text=str(obj['text']),
            level=int(level) if level is not None else None,
            tag=str(obj.get('tag') or '正文'),
            locator=dict(obj.get('locator') or {}),
        )


@dataclass
class Document:
    title: str
    source_format: str
    sha256: str
    norm_version: str
    clean_version: str
    blocks: list[Block] = field(default_factory=list)
    dropped: list[dict] = field(default_factory=list)
    ir_version: str = IR_VERSION

    # ---- 序列化
    def to_dict(self) -> dict:
        return {
            'ir_version': self.ir_version,
            'doc': {
                'title': self.title,
                'source_format': self.source_format,
                'sha256': self.sha256,
                'norm_version': self.norm_version,
                'clean_version': self.clean_version,
            },
            'blocks': [block.to_dict() for block in self.blocks],
            'dropped': list(self.dropped),
        }

    @classmethod
    def from_dict(cls, obj: dict) -> 'Document':
        errors = validate_dict(obj)
        if errors:
            raise ValueError('IR 不合法：' + '；'.join(errors))
        meta = obj['doc']
        return cls(
            title=meta.get('title', ''),
            source_format=meta.get('source_format', 'unknown'),
            sha256=meta.get('sha256', ''),
            norm_version=meta.get('norm_version', ''),
            clean_version=meta.get('clean_version', ''),
            blocks=[Block.from_dict(item) for item in obj['blocks']],
            dropped=list(obj.get('dropped') or []),
            ir_version=obj.get('ir_version', IR_VERSION),
        )

    def dumps(self, *, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent)

    def save(self, path: str | pathlib.Path) -> None:
        pathlib.Path(path).write_text(self.dumps(), encoding='utf-8')

    @classmethod
    def load(cls, path: str | pathlib.Path) -> 'Document':
        return cls.from_dict(json.loads(pathlib.Path(path).read_text(encoding='utf-8')))

    # ---- 便捷
    @property
    def body_blocks(self) -> list[Block]:
        return [block for block in self.blocks if block.level is None]


def validate_dict(obj: dict) -> list[str]:
    """结构校验：宁可整份拒收，也不放一份半坏的 IR 进建图链路。"""
    errors: list[str] = []
    if not isinstance(obj, dict):
        return ['顶层不是对象']
    if not isinstance(obj.get('doc'), dict):
        errors.append('缺少 doc 元信息')
    blocks = obj.get('blocks')
    if not isinstance(blocks, list) or not blocks:
        errors.append('blocks 为空')

    seen: set[int] = set()
    for position, item in enumerate(blocks or []):
        if not isinstance(item, dict):
            errors.append(f'blocks[{position}] 不是对象')
            continue
        if 'index' not in item:
            errors.append(f'blocks[{position}] 缺少 index')
            continue
        index = item['index']
        if not isinstance(index, int):
            errors.append(f'blocks[{position}] 的 index 不是整数')
        elif index in seen:
            errors.append(f'index {index} 重复')
        else:
            seen.add(index)

        text = item.get('text')
        if not isinstance(text, str) or not text.strip():
            errors.append(f'blocks[{position}] 的 text 为空')

        level = item.get('level')
        if level is not None and (not isinstance(level, int) or not 1 <= level <= 6):
            errors.append(f'blocks[{position}] 的 level 非法：{level!r}')

        tag = item.get('tag', '正文')
        if tag not in ALLOWED_TAGS:
            errors.append(f'blocks[{position}] 的 tag 不在允许清单：{tag!r}')

    for position, item in enumerate(obj.get('dropped') or []):
        if not isinstance(item, dict) or 'index' not in item:
            errors.append(f'dropped[{position}] 缺少 index')
        elif item.get('tag') and item['tag'] not in ALLOWED_TAGS:
            errors.append(f'dropped[{position}] 的 tag 不在允许清单：{item["tag"]!r}')

    return errors


def block_payload(blocks: list[Block], *, with_locator: bool = False) -> list[dict]:
    """喂给模型的最小载荷：只给 index / level / text（可选 locator），不给任何可改写字段。"""
    payload = []
    for block in blocks:
        item = {'index': block.index, 'level': block.level, 'text': block.text}
        if with_locator:
            item['locator'] = block.locator
        payload.append(item)
    return payload
