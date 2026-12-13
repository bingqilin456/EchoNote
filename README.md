# 知返 EchoNote

> 面向课程复习的 AI 学习复盘助手：把课程笔记转化为带出处的知识点，通过主动回忆自测、原文证据批注和薄弱点复盘，帮学习者发现“以为看懂了，其实理解偏了”的盲区。

## 启动本地复习网页

人工智能课程答辩：[现场流程与实测结果](docs/答辩实测.md) · [备用录屏](docs/EchoNote演示.mp4)。正式网页首页提供「面向对象程序设计（Java）」和「概率论与数理统计」两份课程节选；也可上传自己的文件。

在仓库根目录用 Python 3.11+ 启动本地服务。

```bash
python -m pip install -r requirements.txt
python -m uvicorn server.web:app --host 127.0.0.1 --port 8000
```

打开 [本地复习网页](http://127.0.0.1:8000)。正式页面的五个入口共用本地数据库，手机上点左上角菜单切换。

1. 在「开始自测」导入操作系统样例。已有笔记时，可从「我的笔记」点「导入笔记」，也可直接选择已入库的材料。
2. 在「确认重点」的清单中勾选死锁的四个必要条件，点「确认重点并生成练习」。
3. 回答「互斥、占有并等待、非抢占、循环等待」，或只写其中两项。点「交卷看批注」，再点「在原笔记中高亮」查看引文和上下文。原笔记按解析后的段落显示，可搜索标题和正文。
4. 进入「薄弱复盘」核对本轮表现，或从「历史记录」恢复练习。右上角的「答辩视角」可查看材料摘要、图谱版本和证据区间。

### 继续学习与再练薄弱点

「历史记录」按时间倒序排列，可按材料筛选。点击「继续练习」回到第一道未提交的题。已提交的回答、提示使用情况和批注保存在本地数据库，未提交的草稿和已点开的提示仅暂存在当前浏览器标签页。若出题中断，可以从原记录继续出题。

完成练习后，点击「查看复盘」，在「全部记录」中展开题目、作答、批注和原文。回看直接读取已保存的内容，无需调用模型。点击「再练薄弱点」会为错误、部分正确和主动跳过的题新建一轮练习，缺题和无法判定的题不计入。启用 AI 时会要求换一种问法，本地规则模式可能重复题干。提交后可对比上轮回答及批注，原记录保持不变。

### 查看图谱与检索关系

在「确认重点」切换到「知识关系图」，或在「我的笔记」点「打开图谱」。点击概念即可查看出处和复习重点。图谱和重点清单共用勾选结果，未关联到概念的命题仍可从清单中选择。

1. 在操作系统样例里点击「进程」和「线程」之间的「对比」，核对原文后点「确认关系」。虚线表示待确认，实线表示已确认。可在「关系审核」中撤回确认、否决或恢复待确认。
2. 搜索「线程」或点「聚焦关联」。检索优先精确匹配概念名和原文别名（如 `wait()`），只沿已确认且通过引文校验的关系扩展一步。对比可双向查看，归属和因果保留方向。
3. 从当前概念或关联概念下勾选重点，点击「确认重点并生成练习」。启用 AI 时，每个重点最多附带四条已确认关系作出题背景。批注可以引用同段的关联原文来解释条件，评分范围仍限于该重点。部分题目未通过复核时，可先作答，再点击「仅补出缺失题目」，保留原题及已有作答。
4. 完成练习后，点击「在图谱中查看本次表现」。同一概念涉及多道题时优先显示错误和部分正确，点击概念可逐条核对。

### 编辑复习重点

在主网页的图谱侧栏或「全部重点」中点击「编辑重点」，可以修改表述、调整同段连续引文和练习类型。新引文须与原引文重叠，并能在原段落中唯一定位。启用 AI 后可用自己的话改写，模型会对照引文和完整段落核对语义。使用本地规则时请用完整原句作为重点。

点击「校验并保存」后，新版重点需要重新勾选确认。已锁定的练习保留原题和原证据。旧记录中涉及被修订重点的薄弱题，请从材料中选择新版重点重新练习。

### 启用 AI 建图、出题和判答

正式网页优先使用进程环境中的 `ECHONOTE_LLM_BASE_URL`、`ECHONOTE_LLM_API_KEY`、`ECHONOTE_LLM_MODEL`（请整组配置）。未设置时读取项目根目录 `.env` 中的同名三项，也兼容文件中的 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`。接口需兼容 Chat Completions JSON 输出。没有完整文件配置且未设置进程模型变量时使用本地规则；可设置进程变量 `ECHONOTE_OFFLINE=1` 强制关闭模型。修改配置后重启服务。

导入时，后端将切分后的正文和标题发送给模型，补充定义、操作规则、概念和关系候选。程序核对引文位置，筛除把必要条件当成直接因果、把访问对象当成所属整体的关系。只有勾选并确认的命题才会用于出题。

确认重点后，模型为每个重点生成一道题，并复核每一问能否用引文作答。提交回答后，后端把题目、评分项、原文引文和学生作答发送给模型。模型逐项摘录学生原话，后端核对摘录并汇总判定。回答有核心矛盾时判为「错误」，只答到部分要点且无矛盾时判为「部分正确」。

对有明确初判且引用合法的回答，后端用同一模型另发一次请求，复核原文和作答是否支持判定与批注。只有通过复核的批注才显示「已复核证据」。引用无效、证据不足或复核不通过时显示「无法判定」，不计入错题。复核响应格式不完整时最多重试一次。模型服务不可用时保留题目，允许再次提交。初判及复核记录保存在本地数据库的 `practice_check` 表中，历史回放只展示当时的最终结果。

学习会话、回答和批注写入 `.tmp/echonote-web.db`，可通过 `ECHONOTE_DB` 指定其他 SQLite 路径。

已有的 Streamlit 页面也可连接同一服务。保持服务运行，在另一个终端执行 `python -m pip install streamlit requests`，再执行 `python -m streamlit run web_sreamlit/web_streamlit.py`。后端地址默认为 `http://127.0.0.1:8000`，可用 `ECHONOTE_API_URL` 修改。

## 快速体验产品原型（零构建）

独立原型使用演示数据，直接用浏览器打开即可体验。正式页面复用原型的基础样式，题目、批注和统计均由后端提供。要保存学习记录，请使用上面的本地服务。

- 原型入口：[prototype/index.html](prototype/index.html)
- 知识图谱实验室：[prototype/kg-lab.html](prototype/kg-lab.html) —— 借鉴 TaxPearls 的「证据关系网络 + 节点详情」双栏实现样式：可切换「概念关系 / 含原文证据 / 含考点命题」，点击节点、连线或原文条目即看到类型徽章、审核状态、定义与原文引用（含字符定位），支持力导向布局、拖拽、缩放、聚焦/展开与搜索。

**双视角切换说明：**
- **默认「极简学生视图」**：隐藏所有工程术语与测试编号，直接呈现清爽的 5 步学习体验（`开始自测 → 确认重点 → 我的笔记 → 薄弱复盘 → 历史记录`），右栏原笔记默认收起避免剧透，交卷后点“在原笔记中高亮原话”自动定位并划荧光笔。
- **一键「答辩 / 原理视图」**：点击右上角或左下角开关，即时展开四道批注校验闸门、L10 延迟下发契约、L06/L09 拒判演示、同名消歧、PART_OF 归属环路检测、断网降级（L13）、M3 消融实验模板与 L01–L15 快捷验证表。

## 图谱后端：材料 → 知识点 → 知识图谱

`server/` 的建图命令行涵盖 S0 清洗、S1 摄入、S2–S4 抽取、S6 程序校验与 SQLite 落库。Markdown / TXT / DOCX / PPTX 转换用 Python 标准库，解析文本型 PDF 需要 PyMuPDF。

```bash
pip install -r requirements.txt      # 本地 Web 和 PDF 解析依赖
pip install -r requirements-dev.txt  # 测试与 Ruff 门禁

# 任意格式先转 Document IR（可选：顺手用清洗指令洗一遍）
python -m server.cli convert note.docx -o note.ir.json --instructions data/samples/dirty_lecture.clean.json

# 导入材料并建图（关系候选可来自模型或人工标注）
python -m server.cli --db .tmp/echonote.db build data/samples/os_ch3_ch4.md \
    --relations data/samples/os_ch3_ch4.relations.json

# 已配置模型时，导入时补充图谱候选
python -m server.cli --db .tmp/echonote.db build data/samples/os_ch3_ch4.md --ai-graph

# 查看统计 / 看图形状 / 人工确认一条命题
python -m server.cli --db .tmp/echonote.db report
python -m server.cli --db .tmp/echonote.db graph
python -m server.cli --db .tmp/echonote.db confirm

# 跑约束测试
python -m unittest discover -s tests

# 正确性门禁（E9 语法错误 + F 未定义名/未使用导入，不做风格重排）
python -m ruff check server tests web_sreamlit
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
├── server/                                    # 建图与复习服务
│   ├── schema.sql                             # 图谱、可用集合视图、复习会话与作答记录
│   ├── db.py                                  # 连接、建表、稳定 ID、FTS5 同步
│   ├── normalize.py                           # 文本标准化（规则带版本号）
│   ├── splitter.py                            # S1 Markdown 切分（长段落拆句保留父单元）
│   ├── extract.py                             # S2–S4 规则抽取
│   ├── graph_ai.py                            # 模型补充概念、命题和关系候选
│   ├── graph.py                               # 材料图谱、关系审核与一跳检索
│   ├── candidates.py                          # 候选关系导入：模型给 quote，偏移由程序算
│   ├── mapping.py                             # 字段映射：外部别名→规范候选→表字段/DTO
│   ├── document.py                            # Document IR（统一中间态）
│   ├── converters.py                          # md/txt/docx/pptx/pdf → IR
│   ├── clean.py                               # 规则修复 + 指令式清洗 + Provider
│   ├── prompts/clean_document.md              # 清洗提示词（clean-prompt-v1）
│   ├── validate.py                            # S6 四类校验 + 环检测 + 升格规则
│   ├── repo.py                                # 落库与版本快照
│   ├── pipeline.py                            # 链路编排与报告
│   ├── practice.py                            # 确认重点、出题、判答与证据校验
│   ├── learning_ai.py                         # 模型出题与判答
│   ├── web.py                                 # 本地 HTTP 服务与网页入口
│   └── cli.py                                 # build / report / graph / confirm
├── web.html                                   # 接入后端的复习网页
├── workspace.js / workspace.css               # 学习流程、原笔记抽屉与移动端适配
├── graph.js / graph.css                       # 交互图谱、原文定位和选题
├── web_sreamlit/web_streamlit.py               # 可选的 Streamlit 界面
├── data/samples/
│   ├── os_ch3_ch4.md                          # 操作系统第 3-4 章样例材料
│   ├── os_ch3_ch4.relations.json              # 候选关系夹具（含 2 条拒收用例）
│   ├── dirty_lecture.md                       # 含页眉/目录/页码的「脏材料」样例
│   └── dirty_lecture.clean.json               # 模拟模型输出的清洗指令
├── tests/
│   ├── test_graph_pipeline.py                 # span / 环检测 / 隔离 / 幂等 约束测试
│   ├── test_web_practice.py                   # 导入、确认、出题、判答、引用校验与复盘
│   └── test_converters_clean.py               # 五格式转换 / 清洗不篡改原文 / IR 校验
└── prototype/                                 # 静态演示，不接后端或正式数据库
    ├── index.html                             # 单页应用入口
    ├── kg-lab.html                            # 知识图谱实验室（全屏双栏图谱，借鉴 TaxPearls 实现样式）
    ├── css/
    │   ├── styles.css                         # 普鲁士蓝学术案头视觉系统与响应式样式
    │   └── kg-lab.css                         # 知识图谱实验室样式（力导向画布 + 节点详情）
    └── js/
        ├── data.js                            # 操作系统课程笔记样例、命题、关系与语义校验器
        ├── graph.js                           # 交互式 SVG 知识图谱与 PART_OF 无环校验
        ├── kg-lab.js                         # 图谱实验：多类型节点力导向布局、聚焦/展开、原文溯源详情
        └── app.js                             # 状态管理、跨页联动、四道批注校验与本地持久化回放
```

## 静态演示界面预览

以下截图来自零构建静态演示，用于展示交互与视觉方向；它们不是 `server.web` 正式网页的功能验收或真实运行结果。

| 桌面端首屏（专注自测） | 移动端（390px 零溢出适配） |
|---|---|
| ![桌面端预览](docs/previews/desktop.png) | ![移动端预览](docs/previews/mobile.png) |

## 文档与团队分工

- 完整规划与评测方案见 [docs/proposal/知返EchoNote-项目计划书-v2.2.md](docs/proposal/知返EchoNote-项目计划书-v2.2.md)
- 图谱 schema 与数据清洗规范见 [docs/spec/图谱schema与数据规范.md](docs/spec/图谱schema与数据规范.md)
- 前端设计规范见 [DESIGN.md](DESIGN.md)
- 小组分工（v2.2 课程项目版）：
  - **王亚鹏**：文档摄入、概念与命题抽取、图谱存储、证据定位及确认接口
  - **盛泽斌**：混合检索、练习生成、判答与证据复核、评测脚本
  - **郑佳宁**：前端交互、标注数据管理、薄弱点展示、系统集成与演示
