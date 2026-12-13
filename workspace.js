'use strict';

const state = {
  step: 'practice', ai: false, adding: false,
  docId: null,
  docName: '',
  candidates: [],
  editor: null, revisedId: '',
  documents: [],
  sessions: [], filterDoc: '', historyLimit: 5,
  createdAt: '', parentId: null, allResults: false,
  graphOpen: false, extractionNote: '',
  locked: null,
  questions: [],
  missing: [],
  currentQ: 0,
  grades: {},              // questionId -> GradeResult
  hints: {},               // questionId -> hint text
  drafts: {},              // questionId -> 用户输入草稿
  usedHint: {},            // questionId -> bool
  sessionId: '',
  review: null,
  error: '',
  busy: '',
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const $ = id => document.getElementById(id);
const titles = {practice:'开始自测', confirm:'确认重点', ingest:'我的笔记', review:'薄弱复盘', history:'历史记录'};
const kinds = {boundary:'条件辨析', cause:'原因与结果', contrast:'对比辨析'};
const currentDoc = () => state.documents.find(d => d.docId === state.docId);
const selected = () => state.candidates.filter(item => item.selected).length;
const primary = (action, title, attrs = '') => `<button class="btn btn-primary" data-action="${action}" ${attrs}>${title}</button>`;
const secondary = (action, title, attrs = '') => `<button class="btn btn-secondary btn-sm" data-action="${action}" ${attrs}>${title}</button>`;
const head = (title, desc, controls = '') => `<div class="section-head"><div><h1>${esc(title)}</h1>
  <p class="section-desc">${esc(desc)}</p></div>${controls}</div>`;
const badge = (kind, value) => {
  const text = {validated:'待确认',approved:'已确认',correct:'正确',partially_correct:'部分正确',
    incorrect:'错误',unanswerable:'无法判定',skipped:'已跳过'}[value] || value;
  const color = kind === 'review' ? 'primary' : 'verdict-' + (value === 'skipped' ? 'unanswerable' : value);
  return `<span class="chip chip-${esc(color)}">${esc(text)}</span>`;
};

function locator(loc = {}) {
  if (loc.course) return loc.heading_path.join(' / ') + ' · 第 ' + loc.line + ' 行';
  return [...(loc.heading_path || []), loc.page && '第 ' + loc.page + ' 页', loc.slide && '第 ' + loc.slide + ' 张',
    Number.isInteger(loc.para_index) && '材料块 ' + (loc.para_index + 1)].filter(Boolean).join(' · ') || '原文';
}

// 只从当前渲染的已验证引文创建定位入口，不将笔记文字嵌入事件或选择器。
const citations = [];
function anchor(ev, text = '在原笔记中高亮') {
  const index = citations.push(ev) - 1;
  return `<button class="cite-anchor" data-action="cite" data-index="${index}">${esc(text)} ↗</button>`;
}
function evidenceHtml(ev) {
  return `<blockquote class="evidence"><p>“${esc(ev.quote)}”</p><footer>${esc(locator(ev.sourceLocator))}</footer>
    ${anchor(ev)} <span class="defense-only mono">${esc(ev.evidenceId)} · [${ev.charSpan.join(', ')})</span></blockquote>`;
}

function coursePanel() {
  const course = (id, title, description) => `<article class="course">
      <h3>${title}</h3><p>${description}</p>
      <div class="row">
        ${primary('import-course', '查看预标注图谱', `data-id="${id}" aria-label="查看${title}预标注图谱"`)}
        ${state.ai ? secondary('extract-course', 'AI 试抽 3 段', `data-id="${id}" aria-label="AI 试抽${title}的 3 段原文"`) : ''}
      </div>
    </article>`;
  return `<section class="courses" aria-label="课程精选">
    <div class="bar"><h2>课程精选</h2><span class="muted">${state.ai ?
      'AI 试抽使用前三段原文和规则候选，不提供预标注答案。' : '本地预标注，确认关系后可检索关联概念。'}</span></div>
    <div class="course-grid">
      ${course('java', '面向对象程序设计（Java）', '10 章选摘 · 受检异常、方法重写、线程与集合')}
      ${course('probability', '概率论与数理统计', '8 章选摘 · 独立与互斥、抽样分布、两类错误')}
    </div></section>`;
}

function uploadPanel() {
  return `<section class="sheet upload">
    <input type="file" id="fileInput" accept=".md,.markdown,.pdf,.txt,.docx,.pptx" hidden>
    <div id="dropArea">
      <svg width="104" height="88" viewBox="0 0 104 88" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
        <rect x="13" y="15" width="52" height="62" rx="5" fill="#dde8f5" stroke="#89a6c7" transform="rotate(-10 39 46)"/>
        <rect x="29" y="6" width="54" height="68" rx="5" fill="white" stroke="#1b3a63" stroke-width="2"/>
        <path d="M40 21h20M40 31h30M40 39h24M40 55h14" stroke="#7491b4" stroke-width="2"/>
        <rect x="38" y="44" width="34" height="7" rx="1" fill="#ffe196"/>
        <path d="M40 47.5h28" stroke="#9a4a06" stroke-width="1.5"/>
        <circle cx="78" cy="64" r="14" fill="#1b3a63"/><path d="M78 70V58m-5 5 5-5 5 5" stroke="white" stroke-width="2"/>
      </svg>
      <h2>把课程笔记拖到这里</h2>
      <p class="muted">支持 Markdown、TXT、DOCX、PPTX 和文本型 PDF · 单份最多 50 MB</p>
      ${primary('upload','选择本地文件')}
    </div>
    <div class="sample-line"><div><span class="chip chip-primary">样例</span> 操作系统 · 第 3–4 章
      <p class="muted">进程、同步与死锁</p></div>${secondary('import-sample','导入操作系统样例')}</div>
    <p class="muted method">${state.ai ? 'AI 已启用。上传文件时会将笔记正文和标题发送给配置的模型，AI 判答时会发送题目、引文和回答。' : '当前使用本地规则建图、出题和判答，材料保存在本机。'}</p>
  </section>`;
}

function documentList(docs) {
  return `<section class="sheet"><div class="sheet-head"><h2 class="sheet-title">已入库笔记</h2>
    <span class="chip chip-neutral">${docs.length} 份</span></div>${docs.map(d => {
      const id = `data-id="${esc(d.docId)}"`;
      return `<article class="record"><div><h3>${esc(d.docName)}</h3>
        <p class="muted">${esc(d.format.toUpperCase())} · ${d.unitCount} 段 · ${esc(d.createdAt)}</p>
        <p class="defense-only mono">SHA-256 · ${esc(d.sha256)}</p></div>
        <div class="row">${secondary('read','阅读原文',id)}${secondary('existing','打开图谱',id)}
        ${primary('choose','确认重点',id)}</div></article>`;
    }).join('')}</section>`;
}

function renderNotes() {
  return head('我的笔记','导入课程材料，阅读原文，或从已入库的笔记中选择复习范围。',
    state.documents.length ? secondary('show-upload',state.adding ? '收起导入' : '＋ 导入笔记') : '') +
    (!state.documents.length || state.adding ? coursePanel() + uploadPanel() : '') +
    (state.documents.length ? documentList(state.documents) : '');
}

function startPage() {
  const open = state.sessions.find(s => s.answered < s.total);
  const docs = state.documents;
  return head('不看笔记，测测自己真懂了没','从一份笔记开始，选出想复习的重点。答完后，对照批注回到原文。') +
    (open ? `<section class="sheet recent"><div><span class="chip chip-primary">继续上次练习</span>
      <h2>${esc(open.docName)}</h2><p class="muted">已完成 ${open.answered} / ${open.total} 题</p></div>
      ${primary('resume','继续练习',`data-id="${esc(open.sessionId)}"`)}</section>` : '') +
    coursePanel() +
    (docs.length ? documentList(docs.slice(0,3)) + `<div class="row foot">${secondary('notes','查看全部笔记') }${secondary('add','＋ 导入新笔记')}</div>` : uploadPanel());
}

function checksHtml(g) {
  if (!g.evidenceReviewed || !g.checks?.length) return '';
  const labels = {hit:'已答到', partial:'不完整', miss:'未命中', given:'题干已给'};
  const verbs = {CONTRASTS_WITH:'对比', PART_OF:'属于', CAUSES:'导致'};
  return `<details class="checks"><summary>查看 AI 判答依据 · ${g.checks.length} 项</summary>
    ${g.checks.map(c => `<div class="criterion">
      <strong class="state ${c.status === 'hit' ? 'green' : c.status === 'given' ? 'gray' : 'amber'}">${labels[c.status]}</strong>
      <div>${esc(c.point)}${c.quote ? `<small>你的原话：“${esc(c.quote)}”</small>` : ''}</div>
    </div>`).join('')}
    <p>原文位置已校验 · 同一模型另一次请求复核通过</p>
    ${g.questionRelations?.length ? `<h4>出题时提供的图谱背景（不额外计分）</h4>
      ${g.questionRelations.map(r => `<p>${esc(r.source)} · ${verbs[r.type]} · ${esc(r.target)}</p>`).join('')}` : ''}
  </details>`;
}

function gradeHtml(g, answer) {
  const status = g.skipped ? 'skipped' : g.verdict;
  return `<div class="verdict-panel v-${g.skipped ? 'unanswerable' : g.verdict}">
    <div class="row">${badge('verdict',status)}
      <span class="muted">${g.evidenceReviewed ? 'AI 批注 · 已复核证据' : g.origin === 'ai' ? 'AI 批注' : g.skipped ? '' : '本地规则'}
      ${g.usedHint ? ' · 用过提示' : ''}</span></div>
    ${g.skipped ? '' : `<div class="verdict-detail-box"><div class="verdict-detail-label">我的回答</div>
      <p class="answer">${esc(answer)}</p></div>`}
    <p class="reason">${esc(g.reason)}</p>
    ${checksHtml(g)}
    ${g.referencePoints && !g.checks?.length ? `<div class="ref-points-list"><strong>参考要点</strong><ul>${g.referencePoints.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}
    ${g.citations.map(evidenceHtml).join('')}
    <p class="defense-only mono">${esc(g.state)} · ${esc(g.graphVersion)} · ${esc(g.supportStatus)}</p>
  </div>`;
}

function historyHtml() {
  if (!state.sessions.length) return '';
  const sessions = state.sessions.filter(s => !state.filterDoc || s.docId === state.filterDoc);
  const docs = new Map(state.sessions.map(s => [s.docId, s.docName]));
  return `<section class="sheet study">
    <div class="bar"><h2>学习记录</h2>
      <select id="historyDoc" aria-label="按材料筛选学习记录">
        <option value="">全部材料（${docs.size}）</option>
        ${Array.from(docs, ([id, name]) => `<option value="${esc(id)}" ${id === state.filterDoc ? 'selected' : ''}>${esc(name)}</option>`).join('')}
      </select>
    </div>
    ${sessions.slice(0, state.historyLimit).map(s => {
      const done = s.answered === s.total;
      const gap = s.total - s.generated;
      const action = done ? '查看复盘' : !s.generated ? '继续出题' : s.generated === s.answered ? '查看缺口' : '继续练习';
      return `<article class="session">
        <div>
          <div class="muted">${s.parentId ? '薄弱点再练' : '自测'} · ${esc(s.createdAt)}</div>
          <h3>${esc(s.docName)}</h3>
          <div class="muted">已完成 ${s.answered} / ${s.total} 题${gap ? ` · 待出题 ${gap}` : ''}</div>
          <div class="progress ${done ? '' : 'pending'}"><div style="width:${100*s.answered/s.total}%"></div></div>
        </div>
        <button data-action="resume" class="${done ? '' : 'primary'}" data-id="${esc(s.sessionId)}">${action}</button>
      </article>`;
    }).join('')}
    ${sessions.length > state.historyLimit ? '<div class="row"><button data-action="more-history">显示更多记录</button></div>' : ''}
  </section>`;
}

function previousHtml(q) {
  if (!q.previous) return '';
  const p = q.previous;
  return `<details class="past"><summary>对比上轮作答</summary>
    <p class="stem">${esc(p.stem)}</p>${gradeHtml(p.grade, p.answer)}</details>`;
}

function fillGaps() {
  if (!state.missing.length) return '';
  return `<div class="row">
    <span class="muted">还有 ${state.missing.length} 个重点待出题，已有作答会保留。</span>
    <button data-action="retry-missing">${state.questions.length ? '仅补出缺失题目' : '生成练习'}</button>
    ${state.ai ? secondary('local-missing', '用本地规则补题') : ''}
  </div>`;
}

function editButton(c) {
  return `<button class="edit-link" data-action="edit" data-id="${esc(c.id)}">编辑重点</button>`;
}

function renderEditor() {
  const e = state.editor;
  const c = state.candidates.find(item => item.id === e.id);
  return `<section class="sheet editor">
    <div class="bar"><h2>编辑重点</h2><button data-action="cancel-edit">取消编辑</button></div>
    <p class="muted">保存后需重新勾选。之前的练习和批注会保留。</p>
    <h3>原文段落</h3>
    <p class="source-context">${esc(c.evidence.context)}</p>
    <label for="edit-quote">引用原文</label>
    <textarea id="edit-quote" rows="3" maxlength="8000" data-edit="quote">${esc(e.quote)}</textarea>
    <p class="muted">可调整原引文的范围，请保留同一段中连续的原话。</p>
    <label for="edit-statement">重点内容</label>
    <textarea id="edit-statement" rows="3" maxlength="4000" data-edit="statement">${esc(e.statement)}</textarea>
    <button data-action="use-quote">使用引文作为重点</button>
    <p class="muted">启用 AI 后可用自己的话改写。请保留原文的条件、范围和否定词。</p>
    <label for="edit-kind">练习类型</label>
    <select id="edit-kind" data-edit="kind">
      ${Object.entries({boundary:'定义与条件', cause:'原因与结果', contrast:'辨析'}).map(([k,v]) =>
        `<option value="${k}" ${k === e.kind ? 'selected' : ''}>${v}</option>`).join('')}
    </select>
    <div class="row"><button class="primary" data-action="save-edit">校验并保存</button>
      <button data-action="cancel-edit">取消编辑</button></div>
  </section>`;
}

function saveEdit() {
  const {id, ...payload} = state.editor;
  return runRequest('正在核对重点和原文…', async () => {
    const revised = await post(`/documents/${state.docId}/candidates/${id}/edit`, payload);
    const index = state.candidates.findIndex(c => c.id === id);
    if (revised.id !== id) {
      state.candidates[index] = revised;
      for (const c of state.candidates) c.graphVersion = revised.graphVersion;
      state.revisedId = revised.id;
    }
    state.editor = null;
    state.graphOpen = false;
    closeDrawers();
  }).then(() => document.getElementById('updated-focus')?.scrollIntoView({block:'center'}));
}

function renderConfirm() {
  if (state.editor) return renderEditor();
  if (!state.docId) return head('确认重点','先导入一份复习材料。') + coursePanel() + uploadPanel();
  if (state.graphOpen) return GraphView.html();
  const items = state.candidates;
  return head('确认这次要练的重点',state.docName,secondary('notes','更换笔记')) +
    `<section class="sheet">
      <div class="tab-bar"><span class="tab-btn active">重点清单（${items.length}）</span>
        <button class="tab-btn" data-action="open-graph">知识关系图</button></div>
      <div class="selection"><span>已选 <strong id="picked">${selected()}</strong> / ${items.length} 个</span>
        ${secondary('select-all', '全选')}${secondary('clear-all','清空')}
        ${state.ai && items[0]?.evidence.sourceLocator.courseMode === 'annotated' ?
          secondary('lock-local', '本地填空', selected() ? '' : 'disabled') : ''}
        ${primary('lock','确认重点并生成练习',selected() ? '' : 'disabled')}</div>
      <div class="prop-list">${!items.length ? '<p class="alert-inline alert-warn">没有通过原文校验的重点，请核对材料或导入其他笔记。</p>' : ''}
        ${items.map((c,i) => `<article class="prop-row" ${state.revisedId === c.id ? 'id="updated-focus"' : ''}>
          <div class="prop-row-head"><label class="prop-title"><input type="checkbox" id="pick-${i}" data-id="${esc(c.id)}" ${c.selected ? 'checked':''}>
            重点 ${i+1} · ${!c.edited && GraphView.kinds[c.evidence.sourceLocator.relationType] || kinds[c.kind]}</label><div class="row">
            ${c.edited ? '<span class="chip chip-neutral">已编辑</span>' : ''}${badge('review',c.reviewStatus)}</div></div>
          <label class="prop-statement" for="pick-${i}">${esc(c.label)}</label>
          <div class="prop-actions">${anchor(c.evidence,'定位原文')}${editButton(c)}</div>
          <div class="defense-only mono">${esc(c.id)} · ${esc(c.evidence.evidenceId)} · ${esc(c.graphVersion)}</div>
          ${state.revisedId === c.id && !c.selected ? '<p class="muted">校验通过，请重新勾选此重点。</p>' : ''}
        </article>`).join('')}
      </div>
    </section>`;
}

function renderPractice() {
  if (!state.sessionId || state.review) return startPage();
  const qs = state.questions, i = state.currentQ, q = qs[i];
  const local = q?.origin === 'rules';
  const title = head(state.parentId ? '再练上轮薄弱点' : '不看笔记，测测自己真懂了没',
    local ? '本地规则按原文核对，无法识别的改写不计为答错。' : '用自己的话写下理解，交卷后对照批注和原笔记核对。',
    secondary('new','新建自测'));
  if (!q) return title + `<section class="sheet">${fillGaps()}</section>`;
  const id = q.questionId, answered = Object.keys(state.grades).length;
  const done = answered === qs.length;
  const j = qs.findIndex((x,k) => k > i && !x.grade);
  const next = j < 0 ? qs.findIndex(x => !x.grade) : j;
  const answer = `<p class="sealed-notice">提交后才会显示参考要点和原文出处。</p>
    <label class="answer-label" for="answerBox">写下你的理解</label>
    <textarea class="answer-textarea" id="answerBox" rows="4" aria-label="你的回答" maxlength="10000"
      data-qid="${id}" placeholder="${local ? '填写答案……' : '试着用自己的话解释一下……'}">${esc(state.drafts[id])}</textarea>
    ${state.hints[id] ? `<p class="hint-box">${esc(state.hints[id])}</p>` : ''}
    <div class="answer-actions"><div class="row">
      ${q.hint && !state.hints[id] ? secondary('hint','给点思路提示',`data-id="${id}"`) : ''}
      ${secondary('skip','先跳过',`data-id="${id}"`)}</div>
      ${primary('submit','交卷看批注',`data-id="${id}"`)}</div>`;
  return title + `<section class="coverage-bar-sheet">
    <div class="coverage-meta"><div><div class="metric-label">本轮进度</div>
      <div class="coverage-ratio">已完成 ${answered} / ${state.locked.objectiveIds.length} 题</div></div>
      <div class="defense-only mono">已出题 ${qs.length} / ${state.locked.objectiveIds.length}</div></div>
    <nav class="question-stepper" aria-label="题目切换">${qs.map((item,k) => {
      const status = item.grade?.skipped ? 'skipped' : item.grade?.verdict;
      return `<button class="q-pill ${i===k?'current':''} st-${status || 'pending'}" data-action="jump"
        aria-label="第 ${k+1} 题${status ? '，已完成' : ''}" aria-current="${i===k?'step':'false'}" data-index="${k}">${k+1}</button>`;
    }).join('')}</nav>
    </section>${fillGaps()}
    <section class="sheet">
      <div class="bar"><span class="chip chip-primary">第 ${i+1} 题 · ${GraphView.kinds[q.relationType] || kinds[q.type]}</span>
        <span class="muted">${q.origin === 'ai' ? 'AI 出题' : '本地规则出题'}</span></div>
      <h2 class="question-prompt">${esc(q.stem)}</h2>
      ${q.grade ? gradeHtml(q.grade,q.answer)+previousHtml(q) : answer}
      ${q.grade ? `<div class="answer-actions">
        ${i ? secondary('jump','上一题',`data-index="${i-1}"`) : '<span></span>'}
        ${done ? primary('finish','查看本轮复盘') : primary('jump','下一道待答题',`data-index="${next}"`)}</div>` : ''}
    </section>`;
}

function renderHistory() {
  return head('历史记录','查看已保存的题目、回答和批注，或继续未完成的练习。',secondary('new','新建自测')) +
    (historyHtml() || `<section class="sheet blank"><h2>还没有学习记录</h2><p>确认重点后，练习进度会自动保存在本机。</p>${primary('new','开始自测')}</section>`);
}

function reviewStart() {
  const recent = state.sessions.filter(s => s.generated && s.generated === s.answered);
  return head('薄弱复盘','选择已完成的练习，核对批注和原文，再练薄弱点。') +
    `<section class="sheet">${recent.length ? recent.map(s => `<div class="record"><div><h3>${esc(s.docName)}</h3>
      <p class="muted">${esc(s.createdAt)} · ${s.answered} 题</p></div>${secondary('resume','查看复盘',`data-id="${s.sessionId}"`)}</div>`).join('')
      : `<div class="blank"><h2>还没有完成的练习</h2><p>答完本轮题目后，这里会列出待复习的重点。</p>${primary('new','开始自测')}</div>`}</section>`;
}

const STATE_LABEL = {
  filled_correct: '本次正确',
  filled_partial: '部分正确',
  filled_incorrect: '本次错误',
  objective_unfilled: '跳过/未完成，待复习（不等于答错）',
  objective_not_generated: '未生成有效练习，计入覆盖缺口',
  evidence_absent: '材料不足，无法判定',
  citation_invalid: '引用无效，已拦截',
  support_uncertain: '证据不确定，无法判定',
};
const STATE_COLOR = {
  filled_correct: 'green', filled_partial: 'amber', filled_incorrect: 'red',
  objective_unfilled: 'gray', objective_not_generated: 'gray',
  evidence_absent: 'gray', citation_invalid: 'gray', support_uncertain: 'gray',
};

function renderReview() {
  const r = state.review;
  if (state.graphOpen) return GraphView.html();
  const byId = new Map(state.questions.map(q => [q.objectiveId, q]));
  const weak = r.retryObjectiveIds.length;
  const pending = r.items.filter(i => i.state !== 'filled_correct');
  const changes = state.questions.filter(q => q.previous && q.grade?.verdict === 'correct').length;
  const all = !pending.length || state.allResults;
  const counts = r.counts;
  const metrics = [
    ['已出题', r.coveredObjectives + ' / ' + r.totalObjectives, '按确认的重点统计'],
    ['答对', counts.correct, '部分正确 ' + counts.partially_correct + ' 题'],
    ['待再练', weak, '答错 ' + counts.incorrect + ' 题 · 跳过 ' + counts.skipped + ' 题'],
    ['无法判定', counts.unanswerable, '不计入错题'],
  ];
  return head(state.parentId ? '薄弱点再练' : '本次复盘', state.docName + ' · ' + state.createdAt,
    weak ? primary('retrain', '再练薄弱点（' + weak + '）') : secondary('new','新建自测')) +
    `<div class="metrics-strip">${metrics.map(([label,value,sub]) => `<div class="metric-cell">
      <div class="metric-label">${label}</div><div class="metric-value">${value}</div>
      <div class="metric-sub">${sub}</div></div>`).join('')}</div>
    <section class="sheet study">
    ${state.parentId ? `<p class="changes">上轮选出的 ${r.totalObjectives} 个重点中，这次答对了 ${changes} 个。</p>` : ''}
    <div class="row">
      <button data-action="open-graph">在图谱中查看本次表现</button>
      ${state.parentId ? `<button data-action="resume" data-id="${esc(state.parentId)}">回看上轮</button>` : ''}
    </div>
    ${weak ? '<p class="muted">再练只选答错、部分正确和主动跳过的题，原记录会保留。</p>' : ''}
    ${fillGaps()}
    <div class="filters">
      ${pending.length ? `<button data-action="pending" aria-pressed="${!all}">待复习与缺口（${pending.length}）</button>` : ''}
      <button data-action="all-results" aria-pressed="${all}">全部记录（${r.items.length}）</button>
    </div>
    <ul class="review-list">
      ${(all ? r.items : pending).map(item => {
        const q = byId.get(item.objectiveId);
        const before = q?.previous?.grade;
        return `<li class="review-item">
          <div class="row">
            ${before ? `<span class="muted">上轮</span>${badge('verdict',before.skipped ? 'skipped' : before.verdict)} → <span class="muted">本轮</span>` : ''}
            <strong class="state ${STATE_COLOR[item.state]}">${q?.grade?.skipped ? '已跳过' : esc(STATE_LABEL[item.state])}</strong>
          </div>
          <p class="summary">${esc(item.label)}</p>
          ${q?.grade ? `<details><summary>查看题目、作答与批注</summary>
            <p class="stem">${esc(q.stem)}</p>${gradeHtml(q.grade,q.answer)}${previousHtml(q)}</details>` : ''}
        </li>`;
      }).join('')}
    </ul>
  </section>`;
}

function render() {
  citations.length = 0;
  const page = {practice:renderPractice, confirm:renderConfirm, ingest:renderNotes, history:renderHistory,
    review:state.review ? renderReview : reviewStart}[state.step]();
  $('content').innerHTML = page;
  $('content').disabled = !!state.busy;
  $('app').classList.toggle('exploring', state.graphOpen && !state.editor);
  $('topbarTitle').textContent = state.editor ? '编辑重点' : titles[state.step];
  $('chapterName').textContent = state.docName || '个人学习空间';
  $('chapterMeta').textContent = state.docName ? (state.ai ? 'AI 辅助复习' : '本地规则模式') : '已入库 ' + state.documents.length + ' 份笔记';
  $('navBadgeUnits').textContent = state.documents.length + ' 份';
  $('navBadgeHistory').textContent = state.sessions.length || '';
  $('navBadgeConfirm').textContent = state.step === 'confirm' ? selected() + ' 个' :
    state.locked ? state.locked.objectiveIds.length + ' 个' : '';
  $('navBadgePractice').textContent = state.sessionId ? Object.keys(state.grades).length+'/'+state.locked.objectiveIds.length : '';
  $('navBadgeReview').textContent = state.review?.retryObjectiveIds.length ?? '';
  const version = state.step === 'confirm' ? state.candidates[0]?.graphVersion : state.locked?.graphVersion;
  $('topbarProvenance').textContent = [currentDoc()?.sha256.slice(0,10), version].filter(Boolean).join(' · ');
  $('runtimeNote').textContent = state.modelFailed ? 'AI 请求失败 · 可重试或回看记录' :
    state.ai ? 'AI 模式 · ' + state.model : '本地规则模式';
  $('runtimeNote').classList.toggle('down', !!state.modelFailed);
  document.querySelectorAll('[data-view]').forEach(b => {
    b.classList.toggle('active',b.dataset.view === state.step);
    b.setAttribute('aria-current',b.dataset.view === state.step ? 'page' : 'false');
    b.disabled = !!state.busy;
  });
  $('toggleSourceBtn').disabled = !state.docId || !!state.busy;
  const msg = $('notice');
  msg.className = 'alert-inline ' + (state.error ? 'alert-error' : 'alert-info');
  msg.textContent = state.error || state.busy;
  msg.hidden = !msg.textContent;
  if (state.error) msg.scrollIntoView({block:'nearest'});
}

function toggleDefense() {
  const on = document.body.classList.toggle('defense-mode');
  $('defensePillText').textContent = on ? '已开启' : '已关闭';
  $('topbarDefenseBtn').textContent = '答辩视角：' + (on ? '开' : '关');
  for (const id of ['toggleDefenseBtn','topbarDefenseBtn']) $(id).setAttribute('aria-pressed',on);
}
$('toggleDefenseBtn').onclick = $('topbarDefenseBtn').onclick = toggleDefense;

let source = null, previousFocus = null, sourceRequest = 0;
const small = matchMedia('(max-width:1220px)');
function closeDrawers() {
  ++sourceRequest;
  source = null;
  $('sourcePaneBody').replaceChildren();
  $('drawerBackdrop').classList.remove('open');
  $('appShell').classList.add('source-collapsed');
  $('sourcePane').classList.remove('drawer-open');
  $('navRail').classList.remove('drawer-open');
  $('toggleSourceBtn').setAttribute('aria-expanded',false);
  $('mobileMenuBtn').setAttribute('aria-expanded',false);
  document.querySelector('.workspace-column').inert = false;
  $('navRail').inert = false;
  document.body.classList.remove('modal-open');
  previousFocus?.focus({preventScroll:true});
  previousFocus = null;
}
function overlay(focus) {
  previousFocus = document.activeElement;
  $('drawerBackdrop').classList.add('open');
  document.body.classList.add('modal-open');
  document.querySelector('.workspace-column').inert = true;
  $('navRail').inert = focus === $('closeSourceBtn');
  focus.focus();
}
$('mobileMenuBtn').onclick = () => {
  closeDrawers();
  $('navRail').classList.add('drawer-open');
  $('mobileMenuBtn').setAttribute('aria-expanded',true);
  overlay(document.querySelector('.nav-item.active'));
};
$('drawerBackdrop').onclick = $('closeSourceBtn').onclick = closeDrawers;
document.addEventListener('keydown', e => {if (e.key === 'Escape') closeDrawers()});
for (const mq of [small,matchMedia('(max-width:900px)')]) mq.addEventListener('change',closeDrawers);

function displaySource() {
  const term = $('sourceFilterInput').value.trim().toLowerCase();
  const {units,ev,name,version} = source;
  const list = units.filter(u => !term || (locator(u.sourceLocator)+' '+u.content).toLowerCase().includes(term));
  $('spanVerifierBar').textContent = name + ' · ' + list.length + ' 段' + (ev && !term ? ' · 已定位引文' : '');
  $('sourcePaneBody').innerHTML = list.map(u => {
    const active = u.unitId === ev?.unitId;
    let content = esc(u.content);
    if (active) {
      const chars = Array.from(u.content);
      const [a,b] = ev.charSpan;
      content = esc(chars.slice(0,a).join('')) + `<mark class="evidence-mark">${esc(ev.quote)}</mark>` + esc(chars.slice(b).join(''));
    }
    return `<article class="unit-block ${active?'active-anchor':''}">
      <div class="unit-locator">${esc(locator(u.sourceLocator))}</div>
      <div class="defense-only mono">${esc(version)} · ${esc(u.unitId)} · v${u.docVersion}</div>
      <p class="unit-text">${content}</p></article>`;
  }).join('') || '<p class="muted">没有匹配的段落。</p>';
  const panel = $('sourcePaneBody');
  const mark = panel.querySelector('mark');
  panel.scrollTop = mark ? mark.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 96 : 0;
}

async function openSource(docId, ev = null) {
  closeDrawers();
  const request = sourceRequest;
  const doc = state.documents.find(d => d.docId === docId);
  $('appShell').classList.remove('source-collapsed');
  $('sourcePane').classList.add('drawer-open');
  $('toggleSourceBtn').setAttribute('aria-expanded',true);
  if (small.matches) overlay($('closeSourceBtn'));
  $('sourceFilterInput').value = '';
  $('sourceFilterInput').disabled = true;
  $('sourcePaneBody').textContent = '';
  $('spanVerifierBar').textContent = '正在读取原笔记…';
  try {
    const data = await api('/documents/'+encodeURIComponent(docId)+'/units');
    if (request !== sourceRequest) return;
    let units = data.units;
    if (ev) {
      const u = units.find(item => item.unitId === ev.unitId);
      if (Array.from(ev.context).slice(...ev.charSpan).join('') !== ev.quote) throw new Error('无法核对引用区间。');
      if (!u || u.docVersion !== ev.docVersion || u.content !== ev.context) {
        units = [{...ev,content:ev.context}];
        data.graphVersion = '已保存的原文快照';
      }
    }
    source = {units,ev,name:doc?.docName || state.docName,version:data.graphVersion};
    $('sourceFilterInput').disabled = false;
    displaySource();
  } catch(e) {
    if (request === sourceRequest) $('spanVerifierBar').textContent = e.message;
  }
}
$('sourceFilterInput').oninput = displaySource;
$('toggleSourceBtn').onclick = () => $('sourcePane').classList.contains('drawer-open') ? closeDrawers() : openSource(state.docId);

async function refreshLibrary() {
  [state.documents,state.sessions] = await Promise.all([api('/documents?details=true'),api('/sessions')]);
}

async function readCandidates(docId) {
  const candidates = await api('/documents/'+encodeURIComponent(docId)+'/candidates');
  if (state.docId === docId) {
    const chosen = new Set(state.candidates.length ? state.candidates.filter(c => c.selected).map(c => c.id)
      : state.locked?.objectiveIds);
    candidates.forEach(c => c.selected = chosen.has(c.id));
  }
  return candidates;
}

async function openDocument(doc, graph = false) {
  const candidates = await readCandidates(doc.docId);
  if (state.docId !== doc.docId) {
    Object.assign(state,{sessionId:'',locked:null,questions:[],grades:{},missing:[],review:null,revisedId:''});
  }
  state.extractionNote = '';
  if (doc.extractionReused !== undefined) {
    state.extractionNote = doc.extractionReused ? '复用已有抽取结果' : '本次 AI + 规则抽取';
  }
  Object.assign(state,{docId:doc.docId,docName:doc.docName,candidates,step:'confirm',graphOpen:false,editor:null});
  history.replaceState(null,'', '?doc='+encodeURIComponent(doc.docId));
  if (graph) await GraphView.open(true);
}

function navigate(view) {
  if (state.busy) return;
  closeDrawers();
  runRequest('正在加载…',async () => {
    await refreshLibrary();
    const doc = currentDoc() || state.documents[0];
    if (view === 'confirm' && doc) return openDocument(doc);
    if (view === 'practice' && state.sessionId && !state.review) {
      return loadSession(state.sessionId,'practice',state.questions[state.currentQ]?.questionId);
    }
    if (view === 'review' && state.sessionId && state.questions.length && state.questions.every(q=>q.grade)) {
      return loadSession(state.sessionId);
    }
    state.editor = null;
    state.graphOpen = false;
    state.step = view;
    history.replaceState(null,'','?view='+view);
  });
}
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => navigate(b.dataset.view));

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('暂时无法连接本地服务，请检查服务后重试。');
  }
  const data = await response.json();
  if (state.ai && options.method === 'POST') {
    if (response.status === 503) state.modelFailed = true;
    else if (response.ok && /\/import|\/generate|\/answer|\/edit/.test(path)) state.modelFailed = false;
  }
  if (!response.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map(item => item.msg).join('，')
      : data.detail;
    throw new Error(detail || `请求失败（${response.status}）`);
  }
  return data;
}

function post(path, payload) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function runRequest(message, operation) {
  if (state.busy) return;
  state.error = '';
  const origin = state.step;
  state.busy = message;
  render();
  try {
    await operation();
  } catch (error) {
    state.error = error.message;
  } finally {
    state.busy = '';
    render();
    if (state.step !== origin) window.scrollTo(0,0);
  }
}

function importMaterial(file, sample = 'import-sample') {
  const course = sample.startsWith('import-course/');
  const message = sample.endsWith('?mode=ai') ? '正在从三段原文抽取概念、重点和关系…' : '正在解析材料并建图…';
  return runRequest(message, async () => {
    let doc;
    if (file) {
      const body = new FormData();
      body.append('file', file);
      doc = await api('/documents/import', { method: 'POST', body });
    } else {
      doc = await post('/documents/' + sample, {});
    }
    await refreshLibrary();
    state.adding = false;
    await openDocument(doc, course);
  });
}

// 只在当前浏览器标签页暂存未提交的文字和提示使用情况。
function saveDraft(id) {
  try {
    if (state.grades[id]) sessionStorage.removeItem('echo:' + id);
    else sessionStorage.setItem('echo:' + id, JSON.stringify({text:state.drafts[id], hint:state.usedHint[id]}));
  } catch { /* 浏览器禁用存储时仍允许作答。 */ }
}

async function loadSession(id, mode = 'auto', focusId = '') {
  closeDrawers();
  const data = await api('/sessions/' + encodeURIComponent(id));
  const qs = data.questions;
  const first = qs.findIndex(q => !q.grade);
  const focus = qs.findIndex(q => q.questionId === focusId);
  const done = qs.length > 0 && first < 0;
  const showReview = done && mode !== 'practice';
  const review = showReview ? await api(`/sessions/${id}/review`) : null;
  if (state.sessionId !== id) {
    state.candidates = [];
    state.revisedId = '';
  }
  state.extractionNote = '';
  state.editor = null;
  const grades = {}, drafts = {}, hints = {}, usedHint = {};
  for (const q of qs) {
    const key = q.questionId;
    if (q.grade) {
      grades[key] = q.grade;
      continue;
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem('echo:' + key) || '{}');
      drafts[key] = saved.text || '';
      if (saved.hint) {
        hints[key] = q.hint;
        usedHint[key] = true;
      }
    } catch { /* 无可恢复的草稿 */ }
  }
  Object.assign(state, {
    sessionId:id, parentId:data.parentId, createdAt:data.createdAt, docId:data.docId, docName:data.docName,
    locked:{sessionId:id, objectiveIds:data.objectiveIds, graphVersion:data.graphVersion}, missing:data.missingObjectiveIds, questions:qs,
    grades, drafts, hints, usedHint, currentQ:focus >= 0 ? focus : Math.max(0, first),
    step:showReview ? 'review' : 'practice', graphOpen:false, review, allResults:!!data.parentId,
  });
  history.replaceState(null,'', '?session=' + encodeURIComponent(id));
}

async function generateSession(id, localOnly = false) {
  await loadSession(id, 'practice');
  await post('/practice/generate', {sessionId:id, localOnly});
  await loadSession(id, 'practice');
  await refreshLibrary();
}

function confirmObjectives(localOnly = false) {
  const objectiveIds = state.candidates.filter(item => item.selected).map(item => item.id);
  return runRequest('正在确认重点并生成练习…', async () => {
    const locked = await post('/objectives/lock', {docId:state.docId, objectiveIds});
    await generateSession(locked.sessionId, localOnly);
  });
}

function retryMissing(localOnly = false) {
  return runRequest('正在补出缺失题目…', async () => {
    const current = state.questions[state.currentQ];
    const data = await post('/practice/generate', {sessionId:state.sessionId, localOnly});
    if (data.missingObjectiveIds.length === state.missing.length) {
      state.error = '这次没有新增通过复核的题目。已有作答已保留，可稍后再试。';
      return;
    }
    await loadSession(state.sessionId, 'practice', current && !current.grade ? current.questionId : '');
  });
}

function submitAnswer(id, skipped) {
  const text = state.drafts[id] || '';
  if (!skipped && !text.trim()) {
    state.error = '请先输入回答，或选择跳过。';
    render();
    document.getElementById('answerBox').focus();
    return;
  }
  return runRequest('正在核对答案与原文…', async () => {
    const grade = await post(`/questions/${id}/answer`, {text, skipped, usedHint:!!state.usedHint[id]});
    const q = state.questions[state.currentQ];
    q.grade = state.grades[id] = grade;
    q.answer = grade.skipped ? '' : text;
    saveDraft(id);
    // 多标签页提交时，以数据库中首次成功保存的回答为准。
    await loadSession(state.sessionId, 'practice', id);
  });
}

const app = $('app');
app.addEventListener('input', event => {
  if (event.target.dataset.edit) state.editor[event.target.dataset.edit] = event.target.value;
  if (event.target.id === 'answerBox') {
    const id = event.target.dataset.qid;
    state.drafts[id] = event.target.value;
    saveDraft(id);
  }
});
app.addEventListener('change', event => {
  const input = event.target;
  if (input.id === 'historyDoc') {
    state.filterDoc = input.value;
    state.historyLimit = 5;
    render();
  } else if (input.id === 'fileInput' && input.files[0]) {
    importMaterial(input.files[0]);
  } else if (input.type === 'checkbox') {
    state.candidates.find(item => item.id === input.dataset.id).selected = input.checked;
    app.querySelectorAll('[data-action="lock"],[data-action="lock-local"]').forEach(b => b.disabled = !selected());
    if (state.graphOpen) GraphView.updateSelection();
    if ($('picked')) $('picked').textContent = selected();
    $('navBadgeConfirm').textContent = selected() + ' 个';
    if (input.dataset.id === state.revisedId) {
      state.revisedId = '';
      render();
    }
  }
});
app.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  const { action, id, index } = button.dataset;
  switch (action) {
    case 'read': openSource(id); break;
    case 'cite': openSource(state.docId, citations[index]); break;
    case 'notes': state.adding = false; navigate('ingest'); break;
    case 'add': state.adding = true; navigate('ingest'); break;
    case 'upload': $('fileInput').click(); break;
    case 'show-upload': state.adding = !state.adding; render(); break;
    case 'new':
      state.sessionId = '';
      state.locked = state.review = null;
      state.questions = [];
      state.candidates.forEach(c => c.selected = false);
      navigate(state.docId ? 'confirm' : 'practice');
      break;
    case 'select-all': case 'clear-all':
      state.candidates.forEach(c => c.selected = action === 'select-all');
      state.revisedId = '';
      render();
      break;
    case 'jump':
      closeDrawers();
      state.currentQ = Number(index);
      state.error = '';
      render();
      window.scrollTo(0,0);
      break;
    case 'edit': {
      const c = state.candidates.find(item => item.id === id);
      state.editor = {id, statement:c.label, kind:c.kind, quote:c.evidence.quote,
        graphVersion:c.graphVersion, evidenceId:c.evidence.evidenceId};
      state.revisedId = state.error = '';
      render();
      window.scrollTo(0,0);
      break;
    }
    case 'cancel-edit': state.editor = null; state.error = ''; render(); break;
    case 'use-quote': state.editor.statement = state.editor.quote; render(); break;
    case 'save-edit': saveEdit(); break;
    case 'resume': runRequest('正在读取学习记录…', () => loadSession(id)); break;
    case 'more-history': state.historyLimit += 5; render(); break;
    case 'pending':
    case 'all-results': state.allResults = action === 'all-results'; render(); break;
    case 'retrain':
      runRequest('正在为薄弱点生成新一轮练习…', async () => {
        const weak = state.questions.filter(q => state.review.retryObjectiveIds.includes(q.objectiveId));
        const locked = await post(`/sessions/${state.sessionId}/retry`, {});
        await generateSession(locked.sessionId, weak.every(q => q.localOnly));
      });
      break;
    case 'open-graph':
      runRequest('正在加载知识图谱…', async () => {
        if (state.step === 'review') state.candidates = await readCandidates(state.docId);
        await GraphView.open(true);
      });
      break;
    case 'close-graph': state.graphOpen = false; state.error = ''; render(); break;
    case 'import-course': importMaterial(null, 'import-course/' + id); break;
    case 'extract-course': importMaterial(null, 'import-course/' + id + '?mode=ai'); break;
    case 'import-sample': importMaterial(null, action); break;
    case 'choose': case 'existing':
      closeDrawers();
      runRequest('正在打开笔记…', () => openDocument(state.documents.find(d => d.docId === id), action === 'existing'));
      break;
    case 'lock': confirmObjectives(); break;
    case 'lock-local': confirmObjectives(true); break;
    case 'retry-missing': retryMissing(); break;
    case 'local-missing': retryMissing(true); break;
    case 'hint':
      state.hints[id] = state.questions[state.currentQ].hint;
      state.usedHint[id] = true;
      saveDraft(id);
      render();
      break;
    case 'submit': submitAnswer(id, false); break;
    case 'skip': submitAnswer(id, true); break;
    case 'finish': runRequest('正在汇总本次练习…', () => loadSession(state.sessionId)); break;
    case 'restart': navigate('ingest'); break;
  }
});

for (const type of ['dragover','dragleave','drop']) {
  app.addEventListener(type, event => {
    const area = $('dropArea');
    if (!area) return;
    event.preventDefault();
    area.classList.toggle('dragging',type === 'dragover');
    if (type === 'drop' && event.dataTransfer.files.length && !state.busy) importMaterial(event.dataTransfer.files[0]);
  });
}

runRequest('正在读取学习记录…', async () => {
  const params = new URLSearchParams(location.search);
  const [runtime] = await Promise.all([api('/runtime?details=true'),refreshLibrary()]);
  state.ai = runtime.aiEnabled;
  state.model = runtime.model;
  const doc = state.documents.find(d => d.docId === params.get('doc'));
  if (params.has('session')) return loadSession(params.get('session'));
  if (doc) return openDocument(doc);
  if (params.get('view') === 'confirm' && state.documents.length) return openDocument(state.documents[0]);
  if (Object.hasOwn(titles, params.get('view'))) state.step = params.get('view');
  const recent = state.sessions.find(s => s.answered < s.total);
  const active = state.documents.find(d => d.docId === recent?.docId) || state.documents[0];
  if (active) Object.assign(state,{docId:active.docId,docName:active.docName});
});
