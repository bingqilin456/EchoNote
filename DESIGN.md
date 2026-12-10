# 知返 EchoNote · 设计系统文档 (DESIGN.md)

## 1. 界面模式与双视角信息架构

- **表面模式（Mode）：** Operate（课程笔记复习工作台）
- **视觉世界：** 普鲁士蓝学术案头（Prussian Archival Workbench）
- **物理场景：** 大学生在宿舍或图书馆复习《操作系统》等课程笔记，需要在专注回忆与核对原文之间丝滑切换，既要零干扰、一眼看懂，又能在课程答辩时一键展示底层工程可信度。
- **渐进披露（双视角）：**
  - **默认「极简学生视图」**：纯中文自然语言，隐藏所有工程术语与测试编号；右侧原笔记抽屉默认收起防止剧透。
  - **一键「答辩 / 原理视图」**：通过 `body.defense-mode` 展开四道批注校验闸门、`char_span` / SHA-256 指纹、同名消歧、归属环校验、断网降级、消融看板与 L01–L15 验证入口。
- **核心签名交互（Signature Move）：** 双向原文证据锚点溯源。点击批注、考点或图谱节点中的任意出处，右侧滑出课程原笔记并精确高亮 `content.slice(start, end)` 原话区间。

## 2. 色彩系统（CSS Tokens）

所有色彩定义于 `prototype/css/styles.css` `:root`：

| 角色 | Token | 色值 | 用途 |
|---|---|---|---|
| 深普鲁士蓝导航壳 | `--rail-bg` | `#13253F` | 左侧主导航栏与视角开关 |
| 导航壳激活态 | `--rail-surface` | `#1B3355` | 当前章节牌与选中导航项 |
| 矿纸画布底色 | `--bg-canvas` | `#F1F4F8` | 主工作区背景 |
| 纸面工作表 | `--bg-sheet` | `#FFFFFF` | 自测卡片、图谱容器、列表 |
| 主交互蓝 | `--primary` | `#1B3A63` | 主按钮、当前题号、激活标签页 |
| 证据锚点琥珀 | `--evidence-strong` / `--evidence-wash` | `#B45309` / `#FEF0C7` | 专用于原文荧光高亮与出处锚点 |
| 判定 · 答对了 | `--verdict-correct-ink` / `-bg` | `#0F6A5E` / `#E4F5F2` | `correct` |
| 判定 · 答对一半 | `--verdict-partial-ink` / `-bg` | `#9A4A06` / `#FEF3C7` | `partially_correct` |
| 判定 · 有偏差 | `--verdict-wrong-ink` / `-bg` | `#A91D22` / `#FDECEC` | `incorrect` |
| 判定 · 跳过/无法判定 | `--verdict-unknown-ink` / `-bg` | `#475569` / `#E7ECF2` | `unanswerable` / `skipped`（严格灰色，不混同于答错） |

## 3. 排版、抬升与响应式规范

- **字体分工：** `Noto Sans SC` 负责清晰 UI 与题目正文；`Noto Serif SC` 仅用于原笔记段落与引用摘录；`JetBrains Mono` 仅用于答辩视角下的技术编号、哈希与报文，全局数字开启 `tabular-nums`。
- **单一抬升声明：** 常规纸面工作表使用 `1px solid var(--border-hairline)` 线框区隔；仅抽屉与浮层提示使用偏移柔阴影 `--shadow-float`。
- **响应式验收：** 覆盖 `1440px` 桌面、`<=1220px` 右侧抽屉、`<=900px` 双侧抽屉及 `390px` 移动端零横向溢出，窄屏图谱支持横向滚动阅读。
