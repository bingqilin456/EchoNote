# 知返 EchoNote

> 面向课程复习的 AI 学习复盘助手：把课程笔记转化为带出处的知识点，通过主动回忆自测、原文证据批注和薄弱点复盘，帮学习者发现“以为看懂了，其实理解偏了”的盲区。

## 快速体验产品原型（零构建）

本仓库内置高保真、可交互的纯前端产品演示原型，无需安装依赖或启动后端，直接用浏览器打开即可使用：

- 原型入口：[prototype/index.html](prototype/index.html)

**双视角切换说明：**
- **默认「极简学生视图」**：隐藏所有工程术语与测试编号，直接呈现清爽的 5 步学习体验（`开始自测 → 确认重点 → 我的笔记 → 薄弱复盘 → 历史记录`），右栏原笔记默认收起避免剧透，交卷后点“在原笔记中高亮原话”自动定位并划荧光笔。
- **一键「答辩 / 原理视图」**：点击右上角或左下角开关，即时展开四道批注校验闸门、L10 延迟下发契约、L06/L09 拒判演示、同名消歧、PART_OF 归属环路检测、断网降级（L13）、M3 消融实验模板与 L01–L15 快捷验证表。

## 图谱后端：材料 → 知识点 → 知识图谱

`server/` 是本地后端（Python 3.11+ 标准库 + SQLite）＝计划书里的 S0 清洗、S1 摄入、S2–S4 抽取、S6 程序校验与落库。**唯一第三方依赖是 PDF 解析**（`pymupdf==1.26.7`，见 `requirements.txt`），Markdown / TXT / DOCX / PPTX 全走标准库，不装也能跑。

```bash
pip install -r requirements.txt      # 运行时依赖（只在需要解析 PDF 时安装）
pip install -r requirements-dev.txt  # 开发依赖（ruff 门禁）

# 任意格式先转 Document IR（可选：顺手用清洗指令洗一遍）
python -m server.cli convert note.docx -o note.ir.json --instructions data/samples/dirty_lecture.clean.json

# 导入材料并建图（关系候选可来自模型或人工标注）
python -m server.cli --db .tmp/echonote.db build data/samples/os_ch3_ch4.md \
    --relations data/samples/os_ch3_ch4.relations.json

# 查看统计 / 看图形状 / 人工确认一条命题
python -m server.cli --db .tmp/echonote.db report
python -m server.cli --db .tmp/echonote.db graph
python -m server.cli --db .tmp/echonote.db confirm

# 跑约束测试
python -m unittest discover -s tests

# 正确性门禁（E9 语法错误 + F 未定义名/未使用导入，不做风格重排）
python -m ruff check server tests
```

上传文件先过守门（魔数 + 50MB/5000 条目/200MB 解压/250:1 压缩比/300 页），材料里的文字一律当数据不当指令——模型自报可疑内容时整份清洗结果作废、退回原文。

三条硬约束写在库里而不是应用层：`usable_proposition` / `usable_relation` 视图只放 `approved + explicit + 证据校验通过` 的行；`char_span` 一律是标准化文本上的 `[start, end)`；环检测只查 PART_OF 子图，CAUSES 成环不报错。

## 项目目录结构

```text
EchoNote/
├── README.md                                  # 项目总览与快速启动说明
├── DESIGN.md                                  # 前端视觉体系与交互规范
├── .gitignore                                 # Git 忽略规则（含本地索引、临时截图与 Python 缓存）
├── docs/
│   ├── proposal/
│   │   └── 知返EchoNote-项目计划书-v2.2.md     # 项目完整计划书与验收标准
│   ├── spec/
│   │   └── 图谱schema与数据规范.md             # schema 约定 + 洗数据五关卡 + 字段映射
│   └── previews/
│       ├── desktop.png                        # 桌面端（1440×900）原型预览
│       └── mobile.png                         # 移动端（390×844）原型预览
├── server/                                    # 图谱后端（S1 摄入 / S6 校验 / 建图落库）
│   ├── schema.sql                             # 图谱 12 表 + 3 个可用集合视图
│   ├── db.py                                  # 连接、建表、稳定 ID、FTS5 同步
│   ├── normalize.py                           # 文本标准化（规则带版本号）
│   ├── splitter.py                            # S1 Markdown 切分（长段落拆句保留父单元）
│   ├── extract.py                             # S2–S4 规则抽取占位（输出契约与模型一致）
│   ├── candidates.py                          # 候选关系导入：模型给 quote，偏移由程序算
│   ├── mapping.py                             # 字段映射：外部别名→规范候选→表字段/DTO
│   ├── document.py                            # Document IR（统一中间态）
│   ├── converters.py                          # md/txt/docx/pptx/pdf → IR
│   ├── clean.py                               # 规则修复 + 指令式清洗 + Provider
│   ├── prompts/clean_document.md              # 清洗提示词（clean-prompt-v1）
│   ├── validate.py                            # S6 四类校验 + 环检测 + 升格规则
│   ├── repo.py                                # 落库与版本快照
│   ├── pipeline.py                            # 链路编排与报告
│   └── cli.py                                 # build / report / graph / confirm
├── data/samples/
│   ├── os_ch3_ch4.md                          # 操作系统第 3-4 章样例材料
│   ├── os_ch3_ch4.relations.json              # 候选关系夹具（含 1 条故意放的反例）
│   ├── dirty_lecture.md                       # 含页眉/目录/页码的「脏材料」样例
│   └── dirty_lecture.clean.json               # 模拟模型输出的清洗指令
├── tests/
│   ├── test_graph_pipeline.py                 # span / 环检测 / 隔离 / 幂等 约束测试
│   └── test_converters_clean.py               # 五格式转换 / 清洗不篡改原文 / IR 校验
└── prototype/                                 # 纯前端高保真交互演示原型
    ├── index.html                             # 单页应用入口
    ├── css/
    │   └── styles.css                         # 普鲁士蓝学术案头视觉系统与响应式样式
    └── js/
        ├── data.js                            # 操作系统课程笔记样例、命题、关系与语义校验器
        ├── graph.js                           # 交互式 SVG 知识图谱与 PART_OF 无环校验
        └── app.js                             # 状态管理、跨页联动、四道批注校验与本地持久化回放
```

## 界面预览

| 桌面端首屏（专注自测） | 移动端（390px 零溢出适配） |
|---|---|
| ![桌面端预览](docs/previews/desktop.png) | ![移动端预览](docs/previews/mobile.png) |

## 文档与团队分工

- 完整规划与评测方案见 [docs/proposal/知返EchoNote-项目计划书-v2.2.md](docs/proposal/知返EchoNote-项目计划书-v2.2.md)
- 图谱 schema 与数据清洗规范见 [docs/spec/图谱schema与数据规范.md](docs/spec/图谱schema与数据规范.md)
- 前端设计规范见 [DESIGN.md](DESIGN.md)
- 小组分工（v2.1 课程项目版）：
  - **王亚鹏**：文档摄入、概念与命题抽取、图谱存储、证据定位及确认接口
  - **盛泽斌**：混合检索、练习生成、判答与证据复核、评测脚本
  - **郑佳宁**：前端交互、标注数据管理、薄弱点展示、系统集成与演示
