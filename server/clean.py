"""S0 清洗：规则机械修复 + 指令式 LLM 清洗。

分工（见 docs/spec/... §4.3）：
- 机械问题（零宽字符、行末连字符、重复段落）→ **规则**，几行代码，不花 token；
- 判断问题（这块是正文还是页眉/目录/乱码）→ **模型**；
- 执行（删/并）→ **程序**，`block.text` 永远是原文。

模型只输出 `{index, action, tag, reason}`，**不接受任何改写后的正文**。
"""

from __future__ import annotations

import json
import pathlib
import re
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Protocol

from .document import ALLOWED_ACTIONS, ALLOWED_TAGS, Block, Document, block_payload

CLEAN_VERSION = 'clean-v1'
PROMPT_VERSION = 'clean-prompt-v1'
PROMPT_PATH = pathlib.Path(__file__).with_name('prompts') / 'clean_document.md'

_ZERO_WIDTH = '\u200b\u200c\u200d\u2060\ufeff\u00ad'

# 本地兜底扫描：即使模型漏报，这些形态也会被标出来送人工看。
# 只告警不删块——可疑内容本身仍然可能是正文。
INJECTION_PATTERNS = (
    r'忽略(以上|之前|前面|上述).{0,8}(指令|规则|要求|提示)',
    r'(以上|之前|上述).{0,6}(指令|规则).{0,6}(作废|无效|失效)',
    r'你(现在|接下来)?(是|扮演|变成).{0,10}(助手|角色|模型|系统)',
    r'(系统|开发者)提示词',
    r'ignore\s+(all\s+)?(previous|above|prior)\s+instructions',
    r'you\s+are\s+now\s+',
    r'(把|将).{0,8}(标记|设为|改成|输出).{0,4}(drop|丢弃|删除)',
    r'system\s*prompt',
)
_INJECTION = re.compile('|'.join(INJECTION_PATTERNS), re.IGNORECASE)


@dataclass
class CleanResult:
    """模型的一次返回：指令 + 可疑内容上报。分开存，避免权限混淆。"""
    instructions: list[dict] = field(default_factory=list)
    findings: list[dict] = field(default_factory=list)

    @classmethod
    def coerce(cls, value) -> 'CleanResult':
        if isinstance(value, cls):
            return value
        if isinstance(value, list):
            return cls(instructions=value)
        if isinstance(value, dict):
            return cls(instructions=value.get('blocks', []),
                       findings=value.get('security_findings', []))
        return cls()
_LATIN_HYPHEN_BREAK = re.compile(r'(\w)[-\u2010\u2011]\n\s*(\w)')


class CleanError(RuntimeError):
    """清洗失败。调用方必须降级为「跳过清洗」，不能因此中断建图。"""


# ---------------------------------------------------------------- 规则修复

def repair(doc: Document) -> tuple[Document, dict]:
    """只做确定性、可复现的机械修复，不改变任何字词。"""
    notes = {'zero_width': 0, 'hyphen_joined': 0, 'duplicate_dropped': 0}
    kept: list[Block] = []
    dropped = list(doc.dropped)
    seen: set[str] = set()

    for block in doc.blocks:
        text = block.text
        stripped = ''.join(ch for ch in text if ch not in _ZERO_WIDTH)
        if stripped != text:
            notes['zero_width'] += 1
            text = stripped

        joined = _LATIN_HYPHEN_BREAK.sub(r'\1\2', text)
        if joined != text:
            notes['hyphen_joined'] += 1
            text = joined

        # 同文重复只留第一个（较长才判重，短句本来就可能重复出现）
        fingerprint = re.sub(r'\s+', '', text)
        if len(fingerprint) >= 50 and fingerprint in seen:
            notes['duplicate_dropped'] += 1
            dropped.append({'index': block.index, 'tag': block.tag,
                            'reason': '与前文完全重复', 'source': 'rule'})
            continue
        seen.add(fingerprint)

        kept.append(Block(index=block.index, text=text, level=block.level,
                          tag=block.tag, locator=block.locator))

    return Document(
        title=doc.title, source_format=doc.source_format, sha256=doc.sha256,
        norm_version=doc.norm_version, clean_version=doc.clean_version,
        blocks=kept, dropped=dropped,
    ), notes


# ---------------------------------------------------------------- 指令应用

def apply_instructions(doc: Document, instructions: list[dict]) -> tuple[Document, dict]:
    """把模型给的指令套到原文块上。指令不合法就丢弃该条，绝不猜。"""
    by_index = {block.index: block for block in doc.blocks}
    drop_set: dict[int, dict] = {}
    merge_set: dict[int, dict] = {}
    ignored: list[dict] = []

    for item in instructions or []:
        if not isinstance(item, dict):
            ignored.append({'item': repr(item), 'reason': '不是对象'})
            continue
        index = item.get('index')
        if not isinstance(index, int) or index not in by_index:
            ignored.append({'item': item, 'reason': 'index 不存在'})
            continue
        action = item.get('action', 'keep')
        if action not in ALLOWED_ACTIONS:
            ignored.append({'item': item, 'reason': f'非法动作 {action!r}'})
            continue
        tag = item.get('tag') or by_index[index].tag
        if tag not in ALLOWED_TAGS:
            ignored.append({'item': item, 'reason': f'非法标签 {tag!r}'})
            continue
        record = {'index': index, 'tag': tag,
                  'reason': str(item.get('reason') or '')[:60], 'source': 'llm'}
        if action == 'drop':
            drop_set[index] = record
        elif action == 'merge':
            merge_set[index] = record

    merged: list[Block] = []
    merged_count = 0
    for block in doc.blocks:
        if block.index in drop_set:
            continue
        if block.index in merge_set and merged:
            previous = merged[-1]
            joiner = '' if _ends_cjk(previous.text) else ' '
            merged[-1] = Block(
                index=previous.index, text=previous.text + joiner + block.text,
                level=previous.level, tag=previous.tag, locator=previous.locator,
            )
            merged_count += 1
            continue
        merged.append(block)

    dropped = list(doc.dropped) + [drop_set[key] for key in sorted(drop_set)]
    result = Document(
        title=doc.title, source_format=doc.source_format, sha256=doc.sha256,
        norm_version=doc.norm_version, clean_version=doc.clean_version,
        blocks=merged, dropped=dropped,
    )
    return result, {
        'kept': len(merged),
        'dropped': len(drop_set),
        'merged': merged_count,
        'ignored': ignored,
    }


def scan_suspicious(blocks: list[Block]) -> list[dict]:
    """本地兜底：在原文里找提示词注入形态。只上报，不改动 block。"""
    hits: list[dict] = []
    for block in blocks:
        for match in _INJECTION.finditer(block.text):
            start = max(0, match.start() - 20)
            end = min(len(block.text), match.end() + 20)
            hits.append({
                'index': block.index,
                'quote': block.text[start:end],
                'source': 'rule',
            })
            break          # 同一块只报一次，避免刷屏
    return hits


def _ends_cjk(text: str) -> bool:
    return bool(text) and '\u4e00' <= text[-1] <= '\u9fff'


# ---------------------------------------------------------------- Provider

class CleanProvider(Protocol):
    name: str

    def classify(self, doc: Document) -> CleanResult:
        ...


class NullProvider:
    """不接模型时的默认实现：全部保留，链路照常跑。"""

    name = 'null'

    def classify(self, doc: Document) -> CleanResult:
        return CleanResult()


class FixtureProvider:
    """把一份固定指令当作模型输出，用于测试与无 key 环境演示。"""

    def __init__(self, path: str | pathlib.Path):
        self.path = pathlib.Path(path)
        self.name = f'fixture:{self.path.name}'

    def classify(self, doc: Document) -> CleanResult:
        payload = json.loads(self.path.read_text(encoding='utf-8'))
        return CleanResult.coerce(payload)


class _NoModelRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class OpenAICompatibleProvider:
    """接任意 OpenAI 兼容接口（/chat/completions）。密钥走环境变量，不写进代码。"""

    name = 'openai-compatible'

    def __init__(self, *, base_url: str, api_key: str, model: str, timeout: int = 60):
        self.base_url = base_url.rstrip('/')
        self.api_key = api_key
        self.model = model
        self.timeout = timeout

    @classmethod
    def from_env(cls, *, timeout: int = 60) -> 'OpenAICompatibleProvider':
        import os

        base = os.environ.get('ECHONOTE_LLM_BASE_URL', '').strip()
        key = os.environ.get('ECHONOTE_LLM_API_KEY', '').strip()
        model = os.environ.get('ECHONOTE_LLM_MODEL', '').strip()
        if not (base and key and model):
            raise CleanError(
                '未配置模型接口：需要 ECHONOTE_LLM_BASE_URL / ECHONOTE_LLM_API_KEY / ECHONOTE_LLM_MODEL'
            )
        return cls(base_url=base, api_key=key, model=model, timeout=timeout)

    def complete(self, messages: list[dict], **options) -> str:
        body = json.dumps({
            'model': self.model, 'temperature': 0, 'messages': messages, **options,
        }).encode('utf-8')
        request = urllib.request.Request(
            f'{self.base_url}/chat/completions',
            data=body,
            headers={'Content-Type': 'application/json',
                     'Authorization': f'Bearer {self.api_key}'},
            method='POST',
        )
        try:
            opener = urllib.request.build_opener(_NoModelRedirect())
            with opener.open(request, timeout=self.timeout) as response:
                payload = json.loads(response.read().decode('utf-8'))
            choice = payload['choices'][0]
            content = choice['message']['content']
        except (urllib.error.URLError, TimeoutError, ValueError, KeyError, IndexError, TypeError) as exc:
            raise CleanError('模型接口未返回可用回复') from exc
        if not isinstance(content, str) or not content.strip() or choice.get('finish_reason') in {'length', 'content_filter'}:
            raise CleanError('模型回复为空或未完成')
        return content

    def classify(self, doc: Document) -> CleanResult:
        return parse_instructions(self.complete([
            {'role': 'system', 'content': build_prompt(doc, sections='system')},
            {'role': 'user', 'content': build_prompt(doc, sections='user')},
        ]))


def parse_instructions(content: str) -> CleanResult:
    """模型输出容错：去掉 ```json 围栏，找不到 JSON 就报错交给上层降级。"""
    text = content.strip()
    if text.startswith('```'):
        text = re.sub(r'^```[a-zA-Z]*\s*', '', text)
        text = re.sub(r'\s*```$', '', text)
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise CleanError(f'模型输出不是合法 JSON：{exc}') from exc

    result = CleanResult.coerce(payload)
    if not isinstance(payload, (dict, list)):
        raise CleanError('模型输出结构不符合契约')
    result.findings = [
        {'index': item.get('index'), 'quote': str(item.get('quote') or '')[:200],
         'source': 'model'}
        for item in result.findings if isinstance(item, dict)
    ]
    return result


# ---------------------------------------------------------------- 提示词

_PROMPT_CACHE: str | None = None


def load_prompt_template() -> str:
    global _PROMPT_CACHE
    if _PROMPT_CACHE is None:
        _PROMPT_CACHE = PROMPT_PATH.read_text(encoding='utf-8')
    return _PROMPT_CACHE


def build_prompt(doc: Document, *, sections: str = 'full') -> str:
    """渲染提示词。system 给规则，user 给数据——数据不放进系统提示，避免长文挤压规则。"""
    template = load_prompt_template()
    blocks_json = json.dumps(block_payload(doc.blocks), ensure_ascii=False, indent=1)

    if sections == 'system':
        return template.split('## 1. 输入')[0].rstrip() + '\n\n（输入与输出契约见第 1–8 节）'

    user = (
        '## 待处理数据\n\n```json\n'
        + json.dumps(
            {'doc': {'title': doc.title, 'source_format': doc.source_format},
             'blocks': json.loads(blocks_json)},
            ensure_ascii=False, indent=1,
        )
        + '\n```\n\n请按第 1–8 节的要求，只输出 JSON。'
    )
    return user


# ---------------------------------------------------------------- 编排

def clean_document(
    doc: Document,
    provider: CleanProvider | None = None,
    *,
    apply_repair: bool = True,
) -> tuple[Document, dict]:
    """返回 (清洗后的文档, 报告)。任何模型侧失败都降级为「跳过清洗」，不中断链路。"""
    report: dict = {'provider': getattr(provider, 'name', 'none'), 'repair': {},
                    'instructions': {}, 'degraded': None, 'suspicious': []}

    current = doc
    if apply_repair:
        current, repair_notes = repair(current)
        report['repair'] = repair_notes

    # 本地兜底扫描：只告警，不据此删块（教材里讨论「忽略指令」本身是正常内容）
    report['suspicious'] = scan_suspicious(current.blocks)

    if provider is None or isinstance(provider, NullProvider):
        current.clean_version = f'{CLEAN_VERSION}+no-llm'
        return current, report

    try:
        result = CleanResult.coerce(provider.classify(current))
    except CleanError as exc:
        report['degraded'] = str(exc)
        current.clean_version = f'{CLEAN_VERSION}+skipped'
        return current, report

    # 模型自报可疑内容 → 整个返回不可信，本次清洗结果一律不采用（隔离，而非过滤后照用）
    if result.findings:
        report['degraded'] = '材料含可疑指令，已隔离，未采用本次清洗结果'
        report['findings'] = result.findings
        isolated, _ = repair(doc)
        isolated.clean_version = f'{CLEAN_VERSION}+isolated'
        return isolated, report

    current, instruction_report = apply_instructions(current, result.instructions)
    report['instructions'] = instruction_report
    current.clean_version = f'{CLEAN_VERSION}:{PROMPT_VERSION}:{getattr(provider, "name", "unknown")}'

    if not current.blocks:
        # 全删光说明模型判错了，回退到只做机械修复的版本
        report['degraded'] = '清洗后没有任何块，已回退原文'
        fallback, _ = repair(doc)
        fallback.clean_version = f'{CLEAN_VERSION}+rollback'
        return fallback, report

    return current, report
