"""S2 / S3 / S4 规则抽取。

确定性规则为离线模式和 AI 抽取提供稳定的候选与输出契约。

输出契约（与模型 JSON 对齐）：
  概念   canonical_name + 若干个 (unit_index, surface, start, end)
  命题   statement + kind + evidence_type + 单条证据 (unit_index, quote, start, end)
  关系   rel_type + 两端引用 + 单条证据

纪律（计划书 §2.2 S5 / §2.3）：
- 抽不到原文位置的，一律不产出，不允许凭常识补概念；
- 所有产出都是 candidate，能不能用由 S6 校验和人工确认决定；
- 不为凑关系种类强行生成关系，抽不到就是 0 条。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from .validate import causal_evidence_error

# 操作系统领域的种子术语，AI 模式会在此基础上补充概念。
SEED_TERMS = [
    '进程', '线程', '临界资源', '临界区', '互斥', '信号量', 'P 操作', 'V 操作',
    '阻塞态', '就绪态', '运行态', '死锁', '饥饿', '循环等待', '占有并等待',
    '非抢占', '安全状态', '不安全状态', '银行家算法', '安全序列', '缓冲区',
    '页表', '调度', '空闲让进', '有限等待', '地址空间', '死锁预防', '死锁避免',
]

_ALIAS = re.compile(r'(?P<canon>[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z ]{1,10})（又称\s*(?P<alias>[^）]{2,20})）')
_CAUSE_WORDS = ('因为', '因此', '导致', '从而', '所以', '由于', '引起', '造成')
_BOUNDARY_WORDS = ('必要条件', '仅当', '只要', '才能', '不足以', '不一定', '必须', '无法', '不可能', '至少')
_CONTRAST_WORDS = ('区别', '差异', '不同于', '相比', '对比', '本质', '不同')

_CONTRAST_CUE = ('区别', '差异', '不同', '不同于', '相比', '对比', '本质')
# b 用非贪婪：只取最短片段，再由 _resolve_concept 落到已知概念，避免把整句话吞进来
_CONTRAST_PAIR = re.compile(r'(?P<a>[\u4e00-\u9fa5A-Za-z]{2,10})(?:与|和|跟)(?P<b>[\u4e00-\u9fa5A-Za-z]{2,10}?)')

# 归属只认「是一种/一类/组成部分/子集」这类真包含语义；
# 「X 是 Y 的基本单位」不是包含关系，故意排除，避免造出「线程 属于 调度」这种假边
_PART_OF = re.compile(
    r'(?P<child>[\u4e00-\u9fa5A-Za-z]{2,10})是(?P<parent>[\u4e00-\u9fa5A-Za-z]{2,14})'
    r'(?:的)?(?:一种|一类|组成部分|子集)'
)
# 因果要求两端概念紧贴连接词（各 0-4 字），宁缺勿错
_CAUSES = re.compile(
    r'(?P<src>[\u4e00-\u9fa5A-Za-z]{2,10})(?:[^，。；]{0,4})?'
    r'(?:导致|引起|造成|使得)(?:[^，。；]{0,4})?(?P<dst>[\u4e00-\u9fa5A-Za-z]{2,10})'
)
_PARALLEL = re.compile(
    r'(?:^|(?<=[。\n]))(?P<a>[\w]{2,12})是[^；。\n]{1,60}?的(?P<axis>基本单位|基本单元|最小单位|主要方式)'
    r'[^；。\n]*[；;](?P<b>[\w]{2,12})是[^；。\n]{1,60}?的(?P=axis)'
)
_RESULT_FIRST = re.compile(
    r'^(?P<effect>[\w]{2,14}?)(?:则)?是由于(?P<cause>[\w]{2,18})(?:（[^）]+）)?(?:导致|造成|引起)'
)
_EVENT_CHAIN = re.compile(
    r'当[^，。；]{1,32}?时[，,]?(?P<cause>[\w]{2,18}(?:阻塞|失败|耗尽|中断|超时|溢出))，'
    r'[^。；]{1,120}?[，,](?:从而|进而|最终)(?:导致|引起|造成)(?P<effect>[\w]{2,14})[。；]?$'
)
# “会”也能表示能力，只匹配明确的参数变化或操作失误与直接后果。
_CHANGE = r'(?:增大|减小|缩小|扩大|降低|提高|增加|减少|加快|减慢)'
_DIRECT_EFFECT = re.compile(
    rf'^(?P<cause>{_CHANGE}[\w ]{{0,15}}\w|[\w ]{{0,12}}(?:未|不|重复)\w{{2,6}})'
    rf'\s*会(?P<effect>{_CHANGE}[\w ]{{0,17}}\w|\w{{1,14}}(?:失败|错误|异常|超时|溢出))(?=[，。；！]|$)'
)
# 只取独立标识符或引号中的名称，不能把“X 使用 Y”当作 X 属于 Y。
_NAMED_MEMBER = re.compile(
    r'(?:(?<!\w)(?P<identifier>[A-Za-z_$][A-Za-z0-9_$]{1,48})|“(?P<quoted>[\w ]{2,20})”)'
    r'[，,]?属于(?P<category>[\w]{2,16})(?=[，。；]|$)'
)


@dataclass
class Surface:
    unit_index: int
    surface: str
    start: int
    end: int


@dataclass
class ConceptCandidate:
    canonical_name: str
    surfaces: list[Surface] = field(default_factory=list)


@dataclass
class PropositionCandidate:
    statement: str
    kind: str
    unit_index: int
    quote: str
    start: int
    end: int
    evidence_type: str = 'explicit'


@dataclass
class RelationCandidate:
    rel_type: str
    src_kind: str
    src_ref: str
    dst_kind: str
    dst_ref: str
    unit_index: int
    quote: str
    start: int
    end: int


@dataclass
class ExtractionResult:
    concepts: list[ConceptCandidate] = field(default_factory=list)
    propositions: list[PropositionCandidate] = field(default_factory=list)
    relations: list[RelationCandidate] = field(default_factory=list)


def _find_all(text: str, needle: str, limit: int = 3) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    start = 0
    while len(spans) < limit:
        idx = text.find(needle, start)
        if idx < 0:
            break
        spans.append((idx, idx + len(needle)))
        start = idx + len(needle)
    return spans


def _resolve_concept(raw: str, index: dict[str, ConceptCandidate]) -> str | None:
    """把一段文字落回已知概念：取其中最长的那一个，落不到就返回 None（不造概念）。"""
    best: str | None = None
    for term in index:
        if term in raw and (best is None or len(term) > len(best)):
            best = term
    return best


def _direct_effect(sentence: str) -> re.Match[str] | None:
    match = _DIRECT_EFFECT.match(sentence)
    if match and match['cause'].endswith(('不', '未', '可能', '也许', '未必', '不一定', '才', '有时')):
        return None
    return match


def _classify(sentence: str) -> str | None:
    """按 对比 > 条件 > 因果 的优先级归类，未命中的句子不产出命题。"""
    if any(word in sentence for word in _CONTRAST_WORDS):
        return 'contrast'
    if any(word in sentence for word in _BOUNDARY_WORDS):
        return 'boundary'
    if any(word in sentence for word in _CAUSE_WORDS):
        return 'cause'
    if _direct_effect(sentence) and not causal_evidence_error(sentence):
        return 'cause'
    if _NAMED_MEMBER.search(sentence):
        return 'boundary'
    return None


def extract(unit_texts: list[str]) -> ExtractionResult:
    """unit_texts 与 pipeline 里的单元顺序一致，unit_index 即该顺序。"""
    result = ExtractionResult()
    concept_index: dict[str, ConceptCandidate] = {}

    # ---- S2 概念：种子术语 + 明确别名（只认材料里真实出现的写法）
    for unit_index, text in enumerate(unit_texts):
        for term in SEED_TERMS:
            for start, end in _find_all(text, term):
                cand = concept_index.setdefault(term, ConceptCandidate(term))
                cand.surfaces.append(Surface(unit_index, text[start:end], start, end))

        for match in _ALIAS.finditer(text):
            # 别名句常写成「信号量 S 的 P 操作（又称 wait()）」，canon 会带上前缀，
            # 这里取其中真实存在的概念，取不到就丢弃，不凭猜测造新概念
            canon = _resolve_concept(match.group('canon'), concept_index)
            alias = match.group('alias').strip()
            if canon is None:
                continue
            # canon 是 group 的子串，区间要重新算，不能直接沿用整个 group 的位置
            offset = match.group('canon').find(canon)
            cand = concept_index.setdefault(canon, ConceptCandidate(canon))
            cand.surfaces.append(
                Surface(unit_index, canon, match.start('canon') + offset,
                        match.start('canon') + offset + len(canon))
            )
            if alias in text:
                for start, end in _find_all(text, alias, limit=1):
                    cand.surfaces.append(Surface(unit_index, text[start:end], start, end))

    # ---- S3 命题：按句归类，证据即原句本身（天然可定位）
    for unit_index, text in enumerate(unit_texts):
        for match in re.finditer(r'[^。！？；\n]+[。！？；]?', text):
            chunk = match.group(0)
            sentence = chunk.strip()
            if len(sentence) < 10:
                continue
            lead = len(chunk) - len(chunk.lstrip())
            start = match.start() + lead
            end = start + len(sentence)
            if text[start:end] != sentence:  # 自检：定位不上就不产出
                continue
            kind = _classify(sentence)
            if kind is None:
                continue
            result.propositions.append(
                PropositionCandidate(sentence, kind, unit_index, sentence, start, end)
            )

    # ---- S4 关系：只生成模式明确、两端都能落到已知概念的边
    # 纪律（计划书 §2.1）：抽不准就不抽，不为凑关系种类强行生成。
    # 因果链的判定通常需要模型参与，规则实现只覆盖「A 与 B」这类显式并列对比与严格定义式。
    seen_rel: set[tuple[str, str, str]] = set()

    def add(rel_type: str, src: str, dst: str, unit_index: int, quote: str, start: int, end: int) -> None:
        key = (rel_type, src, dst)
        if src == dst or key in seen_rel:
            return
        seen_rel.add(key)
        result.relations.append(
            RelationCandidate(rel_type, 'concept', src, 'concept', dst, unit_index, quote, start, end)
        )

    def mention(match: re.Match[str], role: str, unit_index: int, offset: int) -> str:
        name = match[role]
        term = concept_index.setdefault(name, ConceptCandidate(name))
        surface = Surface(unit_index, name, offset + match.start(role), offset + match.end(role))
        if surface not in term.surfaces:
            term.surfaces.append(surface)
        return name

    for unit_index, text in enumerate(unit_texts):
        # 分号两端可以分别陈述同一属性。保留横跨两个分句的引文。
        for pair in _PARALLEL.finditer(text):
            a, b = pair['a'], pair['b']
            if a in concept_index and b in concept_index:
                add('CONTRASTS_WITH', a, b, unit_index, pair[0], pair.start(), pair.end())
        for sentence_match in re.finditer(r'[^。！？；\n]+[。！？；]?', text):
            sentence = sentence_match.group(0).strip()
            if not sentence:
                continue
            lead = len(sentence_match.group(0)) - len(sentence_match.group(0).lstrip())
            s_start = sentence_match.start() + lead
            s_end = s_start + len(sentence)
            if text[s_start:s_end] != sentence:
                continue

            if any(cue in sentence for cue in _CONTRAST_CUE):
                for pair in _CONTRAST_PAIR.finditer(sentence):
                    a = _resolve_concept(pair.group('a'), concept_index)
                    b = _resolve_concept(pair.group('b'), concept_index)
                    if a and b:
                        add('CONTRASTS_WITH', a, b, unit_index, sentence, s_start, s_end)

            for match in _PART_OF.finditer(sentence):
                a = _resolve_concept(match.group('child'), concept_index)
                b = _resolve_concept(match.group('parent'), concept_index)
                if a and b:
                    add('PART_OF', a, b, unit_index, sentence, s_start, s_end)

            for member in _NAMED_MEMBER.finditer(sentence):
                role = 'identifier' if member['identifier'] else 'quoted'
                child = mention(member, role, unit_index, s_start)
                parent = mention(member, 'category', unit_index, s_start)
                add('PART_OF', child, parent, unit_index, sentence, s_start, s_end)

            if causal_evidence_error(sentence):
                continue
            chain = _RESULT_FIRST.search(sentence) or _EVENT_CHAIN.search(sentence) or _direct_effect(sentence)
            if chain:
                # 用引文中的事件作端点，不能把“某操作出错”简化为“某操作”。
                cause = mention(chain, 'cause', unit_index, s_start)
                effect = mention(chain, 'effect', unit_index, s_start)
                add('CAUSES', cause, effect, unit_index, sentence, s_start, s_end)
                continue
            for match in _CAUSES.finditer(sentence):
                a = _resolve_concept(match.group('src'), concept_index)
                b = _resolve_concept(match.group('dst'), concept_index)
                if a and b:
                    add('CAUSES', a, b, unit_index, sentence, s_start, s_end)

    result.concepts = list(concept_index.values())
    return result
