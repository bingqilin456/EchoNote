"""文本标准化（S1）。

要点：char_span 是 **标准化后 content** 上的 [start, end)。
标准化规则一旦变更，旧的 span 全部作废，因此规则必须带版本号并写进 source_doc。
"""

from __future__ import annotations

import hashlib
import re
import unicodedata

NORM_VERSION = 'norm-zh-v1.0'

_INLINE_WS = re.compile(r'[\t\u3000 ]+')
_BLANK_RUN = re.compile(r'\n{3,}')


def normalize_text(raw: str) -> str:
    """统一换行、NFC 归一、折叠行内空白、压缩连续空行、去首尾空白。"""
    text = raw.replace('\r\n', '\n').replace('\r', '\n')
    text = unicodedata.normalize('NFC', text)

    lines = [_INLINE_WS.sub(' ', line).strip() for line in text.split('\n')]
    text = '\n'.join(lines)
    text = _BLANK_RUN.sub('\n\n', text)
    return text.strip()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode('utf-8')).hexdigest()
