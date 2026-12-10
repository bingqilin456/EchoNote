"""格式转换：任意上传文件 → Document IR。

| 格式 | 做法 | 依赖 |
|---|---|---|
| .md / .markdown | 自研：按 `#` 层级 + 空行分段 | 无 |
| .txt | 空行分段，全部当正文 | 无 |
| .docx | `zipfile` 读 `word/document.xml`，按 `w:pStyle` 判标题层级 | **无**（标准库） |
| .pptx | `zipfile` 读 `ppt/slides/slideN.xml`，按占位符判标题 | **无**（标准库） |
| .pdf 文本型 | `pymupdf` 按页取文本块 | pymupdf |

解析不出来就明确报错并提示换格式，**绝不返回一堆空模板**（计划书 §2.2 S1）。
"""

from __future__ import annotations

import pathlib
import re
import xml.etree.ElementTree as ET
import zipfile

from .document import Block, Document
from .normalize import NORM_VERSION, normalize_text, sha256_bytes

PARSER_VERSION = 'parser-v1.0'
IR_CLEAN_VERSION = 'clean-v0'          # 未清洗时的占位版本

SUPPORTED_SUFFIXES = ('.md', '.markdown', '.txt', '.docx', '.pptx', '.pdf')

# ---- 格式守门（不可信文件先量尺寸，再谈解析）
MAX_FILE_BYTES = 50 * 1024 * 1024          # 单文件 50 MB
MAX_ZIP_MEMBERS = 5000                      # docx/pptx 内部条目数
MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024  # 解压后总量 200 MB
MAX_COMPRESSION_RATIO = 250                 # 单条目压缩比上限，防 zip bomb
MAX_PDF_PAGES = 300

MAGIC = {'docx': b'PK\x03\x04', 'pptx': b'PK\x03\x04', 'pdf': b'%PDF-'}

FORMAT_BY_SUFFIX = {
    '.md': 'markdown', '.markdown': 'markdown', '.txt': 'text',
    '.docx': 'docx', '.pptx': 'pptx', '.pdf': 'pdf',
}

_W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
_A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
_P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'


class ConvertError(RuntimeError):
    """格式不支持 / 解析失败。调用方据此提示用户换格式，不要生成空图谱。"""


# ---------------------------------------------------------------- Markdown

_MD_HEADING = re.compile(r'^(#{1,6})\s+(.+?)\s*#*\s*$')


def _markdown_blocks(raw: str) -> list[tuple[int | None, str, dict]]:
    """返回 [(level, text, locator)]，标题也作为 block（tag=标题）。"""
    result: list[tuple[int | None, str, dict]] = []
    buf: list[str] = []
    para_index = 0

    def flush() -> None:
        nonlocal buf, para_index
        text = '\n'.join(buf).strip()
        if text:
            result.append((None, text, {'kind': 'markdown', 'para_index': para_index}))
            para_index += 1
        buf = []

    for line in raw.split('\n'):
        match = _MD_HEADING.match(line)
        if match:
            flush()
            level = len(match.group(1))
            result.append((level, match.group(2).strip(),
                           {'kind': 'markdown', 'para_index': para_index, 'heading_level': level}))
            para_index += 1
            continue
        if not line.strip():
            flush()
            continue
        buf.append(line)
    flush()
    return result


def _text_blocks(raw: str) -> list[tuple[int | None, str, dict]]:
    result: list[tuple[int | None, str, dict]] = []
    for position, chunk in enumerate(re.split(r'\n\s*\n', raw)):
        text = chunk.strip()
        if text:
            result.append((None, text, {'kind': 'text', 'para_index': position}))
    return result


# ---------------------------------------------------------------- DOCX

def _docx_heading_level(style_value: str | None) -> int | None:
    if not style_value:
        return None
    name = style_value.strip().lower().replace(' ', '')
    for pattern in (r'^heading(\d)$', r'^标题(\d)$'):
        match = re.match(pattern, name)
        if match:
            return max(1, min(6, int(match.group(1))))
    if name in ('title', '标题'):
        return 1
    if name in ('subtitle', '副标题'):
        return 2
    return None


def _docx_blocks(path: pathlib.Path) -> list[tuple[int | None, str, dict]]:
    try:
        with zipfile.ZipFile(path) as archive:
            payload = archive.read('word/document.xml')
    except (zipfile.BadZipFile, KeyError) as exc:
        raise ConvertError(f'不是有效的 docx：{exc}') from exc

    root = ET.fromstring(payload)
    result: list[tuple[int | None, str, dict]] = []
    for position, para in enumerate(root.iter(f'{{{_W_NS}}}p')):
        style = para.find(f'{{{_W_NS}}}pPr/{{{_W_NS}}}pStyle')
        level = _docx_heading_level(style.get(f'{{{_W_NS}}}val') if style is not None else None)
        text = ''.join(node.text or '' for node in para.iter(f'{{{_W_NS}}}t')).strip()
        if text:
            result.append((level, text, {'kind': 'docx', 'para_index': position}))
    return result


# ---------------------------------------------------------------- PPTX

def _pptx_slide_order(names: list[str]) -> list[str]:
    def number(name: str) -> int:
        match = re.search(r'slide(\d+)\.xml$', name)
        return int(match.group(1)) if match else 0

    return sorted([name for name in names if re.match(r'ppt/slides/slide\d+\.xml$', name)], key=number)


def _pptx_blocks(path: pathlib.Path) -> list[tuple[int | None, str, dict]]:
    try:
        with zipfile.ZipFile(path) as archive:
            slides = _pptx_slide_order(archive.namelist())
            if not slides:
                raise ConvertError('pptx 里没有找到幻灯片')
            payloads = [(name, archive.read(name)) for name in slides]
    except (zipfile.BadZipFile, KeyError) as exc:
        raise ConvertError(f'不是有效的 pptx：{exc}') from exc

    result: list[tuple[int | None, str, dict]] = []
    for slide_no, (_, payload) in enumerate(payloads, start=1):
        root = ET.fromstring(payload)
        para_index = 0
        for shape in root.iter(f'{{{_P_NS}}}sp'):
            placeholder = shape.find(
                f'{{{_P_NS}}}nvSpPr/{{{_P_NS}}}nvPr/{{{_P_NS}}}ph'
            )
            is_title = placeholder is not None and placeholder.get('type') in ('title', 'ctrTitle')

            paragraphs = [
                ''.join(run.text or '' for run in para.iter(f'{{{_A_NS}}}t')).strip()
                for para in shape.iter(f'{{{_A_NS}}}p')
            ]
            for text in paragraphs:
                if not text:
                    continue
                level = 2 if is_title else None
                tag_locator = {'kind': 'pptx', 'slide': slide_no, 'para_index': para_index}
                result.append((level, text, tag_locator))
                para_index += 1
                is_title = False   # 一页一个标题，后续段落都是正文
    return result


# ---------------------------------------------------------------- PDF

def _pdf_blocks(path: pathlib.Path) -> list[tuple[int | None, str, dict]]:
    try:
        import pymupdf
    except ImportError as exc:
        raise ConvertError(
            '解析 PDF 需要 pymupdf（pip install pymupdf）；暂时可改用 Markdown 上传'
        ) from exc

    document = pymupdf.open(str(path))
    try:
        if document.page_count > MAX_PDF_PAGES:
            raise ConvertError(
                f'PDF 页数过多（{document.page_count} > {MAX_PDF_PAGES}），请拆分后上传'
            )
        result: list[tuple[int | None, str, dict]] = []
        total_chars = 0
        for page_no, page in enumerate(document, start=1):
            for block in page.get_text('blocks'):
                if len(block) >= 7 and block[6] != 0:      # 非文本块（图片等）
                    continue
                text = (block[4] if len(block) > 4 else '').strip()
                if not text:
                    continue
                total_chars += len(text)
                result.append((None, text, {'kind': 'pdf', 'page': page_no}))
    finally:
        document.close()

    if total_chars < 20:
        raise ConvertError(
            '这份 PDF 几乎抽不出文字，可能是扫描件。本项目不做 OCR，请换文本型 PDF 或 Markdown'
        )
    return result


# ---------------------------------------------------------------- 统一入口

_BUILDERS = {
    'markdown': _markdown_blocks,
    'text': _text_blocks,
    'docx': _docx_blocks,
    'pptx': _pptx_blocks,
    'pdf': _pdf_blocks,
}


def _guard_magic(fmt: str, raw: bytes) -> None:
    """只改扩展名绕不过这一步：内容必须像它声称的格式。"""
    expected = MAGIC.get(fmt)
    if expected and not raw.startswith(expected):
        raise ConvertError(f'文件内容不是 {fmt} 格式（扩展名与实际不符），已拒绝')


def _guard_zip(path: pathlib.Path, fmt: str) -> None:
    """解压前先量体积：条目数、解压总量、单条目压缩比，三道上限防 zip bomb。"""
    try:
        with zipfile.ZipFile(path) as archive:
            infos = archive.infolist()
    except zipfile.BadZipFile as exc:
        raise ConvertError(f'不是有效的 {fmt} 容器：{exc}') from exc

    if len(infos) > MAX_ZIP_MEMBERS:
        raise ConvertError(f'{fmt} 内部条目过多（{len(infos)} > {MAX_ZIP_MEMBERS}），已拒绝')

    total = sum(info.file_size for info in infos)
    if total > MAX_UNCOMPRESSED_BYTES:
        raise ConvertError(
            f'{fmt} 解压后体积过大（{total // (1024 * 1024)} MB），已拒绝'
        )

    for info in infos:
        if info.file_size > 1024 * 1024 and info.file_size > max(1, info.compress_size) * MAX_COMPRESSION_RATIO:
            raise ConvertError(
                f'{fmt} 内存在异常高压缩比条目（{info.filename}），疑似压缩炸弹，已拒绝'
            )


def _blocks_from_raw(raw_blocks: list[tuple[int | None, str, dict]]) -> list[Block]:
    """统一做标准化与编号：index 一经产生不再变，清洗只减不重排。"""
    blocks: list[Block] = []
    for index, (level, text, locator) in enumerate(raw_blocks):
        cleaned = normalize_text(text)
        if not cleaned:
            continue
        blocks.append(
            Block(index=index, text=cleaned, level=level,
                  tag='标题' if level is not None else '正文', locator=locator)
        )
    return blocks


def markdown_to_blocks(raw: str) -> list[Block]:
    """公开入口：Markdown 原文 → IR blocks（splitter 的兼容路径用它）。"""
    return _blocks_from_raw(_markdown_blocks(raw))


def convert(path: str | pathlib.Path, *, title: str | None = None) -> Document:
    source = pathlib.Path(path)
    if not source.exists():
        raise ConvertError(f'文件不存在：{source}')

    suffix = source.suffix.lower()
    if suffix not in FORMAT_BY_SUFFIX:
        raise ConvertError(
            f'暂不支持 {suffix or "无扩展名"}；可上传 {", ".join(SUPPORTED_SUFFIXES)}'
        )

    fmt = FORMAT_BY_SUFFIX[suffix]

    size = source.stat().st_size
    if size > MAX_FILE_BYTES:
        raise ConvertError(
            f'文件过大（{size // (1024 * 1024)} MB），单文件上限 {MAX_FILE_BYTES // (1024 * 1024)} MB'
        )
    if size == 0:
        raise ConvertError('文件是空的')

    raw_bytes = source.read_bytes()
    _guard_magic(fmt, raw_bytes)
    if fmt in ('docx', 'pptx'):
        _guard_zip(source, fmt)

    if fmt in ('markdown', 'text'):
        try:
            raw_text = raw_bytes.decode('utf-8')
        except UnicodeDecodeError as exc:
            raise ConvertError(f'文件不是 UTF-8 编码，请另存为 UTF-8 后重试：{exc}') from exc
        raw_blocks = _BUILDERS[fmt](raw_text)
    else:
        raw_blocks = _BUILDERS[fmt](source)

    blocks = _blocks_from_raw(raw_blocks)

    if not blocks:
        raise ConvertError('这份文件没有抽出任何文本，请检查内容或换用 Markdown')

    return Document(
        title=title or source.stem,
        source_format=fmt,
        sha256=sha256_bytes(raw_bytes),
        norm_version=NORM_VERSION,
        clean_version=IR_CLEAN_VERSION,
        blocks=blocks,
    )
