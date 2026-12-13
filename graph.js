/* 材料图谱与本次复盘共用同一份节点、关系及命题 ID。 */
const GraphView = (() => {
  const kinds = {PART_OF: '归属', CAUSES: '因果', CONTRASTS_WITH: '对比'};
  const verbs = {PART_OF: '属于', CAUSES: '导致', CONTRASTS_WITH: '对比'};
  let nodes = new Map(), edges = [], version, active, result, search, query = '', kind = '', tab = 'topics';
  let selectedEdge = '', focused = false, zoom = 1;
  const endpoint = () => '/documents/' + encodeURIComponent(state.docId);
  const node = id => nodes.get(id);
  const touches = (edge, id) => edge.source === id || edge.target === id;
  const visibleType = edge => !kind || edge.type === kind;
  const isReview = () => state.step === 'review';
  const compact = matchMedia('(max-width: 750px)');
  compact.addEventListener('change', () => { if (state.graphOpen) render(); });

  async function load() {
    const data = await api(endpoint() + '/graph');
    version = data.graphVersion;
    nodes = new Map(data.nodes.map(n => [n.id, n]));
    edges = data.edges;
  }

  async function lookup(params) {
    const data = await api(endpoint() + '/graph/search?' + new URLSearchParams({...params, relationType: kind}));
    if (version !== data.graphVersion) throw new Error('材料已有更新，请刷新图谱。');
    return data;
  }

  async function select(id, pane = 'topics', edge = '') {
    const next = id ? await lookup({nodeId: id}) : null;
    active = id;
    tab = pane;
    selectedEdge = edge;
    result = next;
  }

  async function open(force = false) {
    await load();
    if (!nodes.size && !force) return;
    query = kind = '';
    search = null;
    focused = false;
    zoom = 1;
    const connected = new Set(edges.filter(e => e.review_status !== 'rejected').flatMap(e => [e.source, e.target]));
    const rank = n => (connected.has(n.id) ? 100 : 0) + n.objectiveIds.length;
    const first = [...nodes.values()].sort((a,b) => rank(b) - rank(a));
    const initial = isReview() ? first.find(n => performanceOf(n)) : first[0];
    await select((initial || first[0])?.id);
    state.graphOpen = true;
  }

  function performanceOf(n) {
    if (!isReview()) return '';
    const answers = state.review.items.filter(i => n.objectiveIds.includes(i.objectiveId));
    return ['filled_incorrect','filled_partial','support_uncertain','citation_invalid','objective_unfilled','filled_correct']
      .find(s => answers.some(i => i.state === s)) || '';
  }

  function nodeButton(n, style = '') {
    const value = performanceOf(n);
    const picked = !isReview() && state.candidates.some(c => c.selected && n.objectiveIds.includes(c.id));
    return `<button type="button" class="g-node ${value ? STATE_COLOR[value] : ''} ${picked ? 'picked' : ''}"
        aria-pressed="${active === n.id}" data-g="select" data-key="${esc(n.id)}"
        title="${esc(n.name)}${value ? ' · ' + STATE_LABEL[value] : ''}" style="${style}">
        <i></i><span>${esc(n.name)}</span></button>`;
  }

  function slice() {
    const filtered = edges.filter(e => e.review_status !== 'rejected' && visibleType(e));
    let links = filtered, ids = [...nodes.keys()];
    if (focused && active) {
      links = result.paths.map(p => p.edge);
      ids = [active, ...result.paths.map(p => p.to)];
    } else if (search) {
      links = search.paths.map(p => p.edge);
      ids = [...search.matches, ...search.paths.map(p => p.to)];
    } else if (kind) {
      ids = links.flatMap(e => [e.source, e.target]);
    }
    return {links, ids: [...new Set(ids)]};
  }

  // 长链折成两列，避免投影或手机首屏截掉链尾。分叉和环仍由分层布局处理。
  function foldChain(queue, adj, positions, width, y) {
    if (queue.length < 4 || queue.some(id => adj.get(id).size > 2)) return 0;
    let id = queue.find(key => adj.get(key).size === 1);
    if (!id) return 0;
    const dx = compact.matches ? 106 : 163;
    const pitch = compact.matches ? 108 : 120;
    for (let i = 0; i < queue.length; i++) {
      const right = i % 4 === 1 || i % 4 === 2;
      positions.set(id, {
        x: width / 2 + (right ? dx : -dx),
        y: y + pitch * (Math.floor(i / 2) + .5),
        folded: true
      });
      id = [...adj.get(id)].find(key => !positions.has(key));
    }
    return Math.ceil(queue.length / 2) * pitch;
  }

  // 各类关系优先展示一个连通分量；同一对节点的不同关系错开绘制。
  function layout(ids, links) {
    const adj = new Map(ids.map(id => [id, new Set()]));
    const pairs = new Map();
    for (const edge of links) {
      adj.get(edge.source).add(edge.target);
      adj.get(edge.target).add(edge.source);
      const pair = [edge.source, edge.target].sort().join('/');
      if (!pairs.has(pair)) pairs.set(pair, []);
      pairs.get(pair).push(edge);
    }
    const leaders = Object.keys(kinds).map(type => links.find(e => e.type === type)).filter(Boolean)
      .map(e => adj.get(e.source).size > adj.get(e.target).size ? e.source : e.target);
    const order = [...new Set([...leaders, ...ids.slice().sort((a,b) => adj.get(b).size - adj.get(a).size)])];
    const positions = new Map(), singles = [];
    const narrow = compact.matches, minWidth = narrow ? 340 : 610, row = narrow ? 80 : 92;
    let y = 0, width = minWidth;
    for (const root of order) {
      if (!adj.get(root).size) { singles.push(root); continue; }
      if (positions.has(root)) continue;
      const levels = new Map([[0, [root]]]), queue = [root], depth = new Map([[root, 0]]);
      for (const id of queue) {
        let i = 0;
        for (const other of adj.get(id)) {
          if (depth.has(other)) continue;
          const d = depth.get(id);
          const next = d === 0 ? (narrow || ++i % 2 ? 1 : -1) : d + Math.sign(d);
          if (!levels.has(next)) levels.set(next, []);
          levels.get(next).push(other);
          depth.set(other, next);
          queue.push(other);
        }
      }
      const foldedHeight = foldChain(queue, adj, positions, minWidth, y);
      if (foldedHeight) {
        y += foldedHeight;
        continue;
      }
      const lo = Math.min(...levels.keys()), hi = Math.max(...levels.keys());
      const stride = narrow ? 212 : hi - lo === 1 ? 326 : 226;
      const height = Math.max(...[...levels.values()].map(list => list.length)) * row;
      const w = Math.max(minWidth, (hi - lo) * stride + (narrow ? 128 : 180));
      width = Math.max(width,w);
      for (const [d, list] of levels) list.forEach((id, i) => positions.set(id, {
        x: w / 2 + (d - (hi + lo) / 2) * stride,
        y: y + height / 2 + (i - (list.length - 1) / 2) * row
      }));
      y += height;
    }
    return {positions, singles, pairs, width, height: y};
  }

  function drawing() {
    const {links, ids} = slice();
    const {positions, singles, pairs, width, height} = layout(ids, links);
    const lines = [], labels = [];
    for (const parallel of pairs.values()) parallel.forEach((e, i) => {
      const a = positions.get(e.source), b = positions.get(e.target);
      const offset = (i - (parallel.length - 1) / 2) * 37;
      const sign = Math.sign(b.x - a.x), x = (a.x+b.x)/2, y = (a.y+b.y)/2 + offset;
      const half = compact.matches ? 55 : 64;
      const x1 = a.x + half*sign, x2 = b.x - half*sign;
      const vertical = sign ? 0 : Math.sign(b.y - a.y);
      const y1 = a.y + 27 * vertical, y2 = b.y - 27 * vertical;
      const bend = sign || a.folded ? 0 : 88;
      const color = {PART_OF:'#19786f',CAUSES:'#ac601b',CONTRASTS_WITH:'#596ead'}[e.type];
      const pending = e.review_status !== 'approved';
      const marker = e.type === 'CONTRASTS_WITH' ? '' : 'marker-end="url(#arrow)"';
      lines.push(`<path d="M${x1} ${y1} Q${x+2*bend} ${y+offset} ${x2} ${y2}" fill="none" stroke="${color}"
        stroke-width="1.7" ${pending ? 'stroke-dasharray="5 4"' : ''} ${marker}/>`);
      const name = [node(e.source).name, verbs[e.type], node(e.target).name].join(' ');
      const horizontalArrow = e.type === 'CONTRASTS_WITH' ? '↔' : sign < 0 ? '←' : '→';
      const verticalArrow = e.type === 'CONTRASTS_WITH' ? '↕' : vertical < 0 ? '↑' : '↓';
      labels.push(`<button class="g-label" data-g="edge" data-key="${esc(e.id)}" title="${esc(name)}" aria-label="${esc(name)}"
        style="left:${x+bend}px;top:${y}px;color:${color}">${verbs[e.type]} ${sign ? horizontalArrow : verticalArrow}</button>`);
    });
    const graph = positions.size ? `<div class="g-scroll" tabindex="0" aria-label="关系图，点击关系查看引文">
      <div style="width:${width*zoom}px;height:${height*zoom}px;margin:auto;overflow:hidden">
      <div class="g-plot" style="width:${width}px;height:${height}px;transform:scale(${zoom})">
      <svg width="${width}" height="${height}" aria-hidden="true"><defs><marker id="arrow" viewBox="0 0 10 10"
      refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path fill="#54738b" d="M0 0L10 5L0 10Z"/></marker></defs>
      ${lines.join('')}</svg>${labels.join('')}
      ${[...positions].map(([id,p]) => nodeButton(node(id),`left:${p.x}px;top:${p.y}px`)).join('')}</div></div></div>` : '';
    return graph + (singles.length ? `<div class="g-loose"><small>${focused || search ? '暂无匹配的已确认关系' : '其他概念'} · ${singles.length}</small>
      <div>${singles.map(id => nodeButton(node(id))).join('')}</div></div>` : '') +
      (!ids.length ? '<p class="g-empty">没有匹配的概念或关系。请更换关键词或清除筛选。</p>' : '');
  }

  function targets(list) {
    return list.map(c => {
      const item = state.review?.items.find(i => i.objectiveId === c.id);
      const input = isReview() ? (item ? `<strong class="state ${STATE_COLOR[item.state]}">${STATE_LABEL[item.state]}</strong>` : '<small>本次未练习</small>')
        : `<input type="checkbox" data-id="${esc(c.id)}" ${c.selected ? 'checked' : ''}>`;
      return `<div class="g-target"><label>${input}<span>${esc(c.label)}</span></label>
        <details><summary>定位原文</summary>${evidenceHtml(c.evidence)}</details>
        ${isReview() ? '' : editButton(c)}</div>`;
    }).join('');
  }

  function topics(n) {
    const direct = state.candidates.filter(c => n.objectiveIds.includes(c.id));
    const shown = new Set(n.objectiveIds);
    let html = direct.length ? targets(direct) : '<p class="muted">这个概念暂无可出题的重点，可展开上方原文查看。</p>';
    for (const path of result.paths) {
      const related = node(path.to);
      const more = state.candidates.filter(c => related.objectiveIds.includes(c.id) && !shown.has(c.id));
      more.forEach(c => shown.add(c.id));
      const label = verbs[path.edge.type] + (path.direction === 'both' ? ' ↔' : path.direction === 'in' ? ' ←' : ' →');
      html += `<div class="g-related"><small>已确认关联</small>
        <button data-g="edge" data-key="${esc(path.edge.id)}">${label}</button>
        <button data-g="select" data-key="${esc(related.id)}">${esc(related.name)}</button></div>
        ${targets(more) || '<small>暂无其他重点</small>'}`;
    }
    return html;
  }

  function relations(neighbors) {
    if (!neighbors.length) return '<p class="muted">当前筛选下没有可审核的关系。</p>';
    return neighbors.sort((a,b) => Number(b.id === selectedEdge) - Number(a.id === selectedEdge)).map(e => {
      const status = e.review_status, rejected = status === 'rejected';
      const action = (value, title) => `<button data-g="decide" data-key="${esc(e.id)}" data-value="${value}"
         class="${value === 'approved' ? 'primary' : value === 'rejected' ? 'danger' : ''}">${title}</button>`;
      return `<section class="g-edge"><div class="g-triple">
        <button data-g="select" data-key="${esc(e.source)}">${esc(node(e.source).name)}</button>
        <span>${verbs[e.type]} ${e.type === 'CONTRASTS_WITH' ? '↔' : '→'}</span>
        <button data-g="select" data-key="${esc(e.target)}">${esc(node(e.target).name)}</button>
        </div>${evidenceHtml(e.citation)}
        <div class="row"><small>${{approved:'已确认',validated:'待确认',rejected:'已否决'}[status]}</small>
        ${isReview() ? '' : rejected ? action('validated','恢复待确认') :
          (status === 'approved' ? action('validated','撤回确认') : action('approved','确认关系')) + action('rejected','否决')}
        </div></section>`;
    }).join('');
  }

  function inspector() {
    if (!active) return '<p class="g-empty">选择一个概念，查看相关原文与复习重点。</p>';
    const n = node(active);
    const neighbors = edges.filter(e => visibleType(e) && touches(e,active));
    const sources = result.sources;
    return `<div class="g-head"><div><h3>${esc(n.name)}</h3>
      <small>${esc(n.aliases.join(' · '))}${n.aliases.length ? ' · ' : ''}${sources.length} 段原文 · ${result.paths.length} 条已确认关系</small></div>
      <button data-g="focus">${focused ? '退出聚焦' : '聚焦关联'}</button></div>
      <details class="g-source"><summary>查看概念出处</summary>${sources.map(evidenceHtml).join('')}</details>
      <div class="g-tabs"><button data-g="topics" aria-pressed="${tab === 'topics'}">${isReview() ? '本次表现' : '复习重点'} · ${n.objectiveIds.length}</button>
        <button data-g="relations" aria-pressed="${tab === 'relations'}">${isReview() ? '概念关系' : '关系审核'} · ${neighbors.length}</button></div>
      <div class="g-items">${tab === 'topics' ? topics(n) : relations(neighbors)}</div>`;
  }

  function selectionCount() {
    return state.candidates.filter(c => c.selected).length;
  }

  function mix() {
    // 用同一段、同一条引文配对，排除被否决的边及改过引文的重点。
    const choices = new Map();
    for (const edge of edges) {
      if (edge.review_status === 'rejected') continue;
      const candidate = state.candidates.find(c =>
        edge.citation.unitId === c.evidence.unitId && edge.citation.quote === c.evidence.quote);
      if (candidate && (!choices.has(edge.type) || candidate.selected)) choices.set(edge.type, candidate);
    }
    if (!Object.keys(kinds).every(type => choices.has(type))) {
      state.error = '有一类关系没有可用的对应原文，请从全部重点手动选择。';
    } else {
      const picks = new Set(choices.values());
      for (const candidate of state.candidates) candidate.selected = picks.has(candidate);
      state.graphOpen = false;
      state.error = '';
    }
    render();
    window.scrollTo(0,0);
  }

  function updateSelection() {
    document.getElementById('gCount').textContent = selectionCount();
    document.querySelectorAll('.g-node').forEach(btn => {
      const n = node(btn.dataset.key);
      btn.classList.toggle('picked', state.candidates.some(c => c.selected && n.objectiveIds.includes(c.id)));
    });
  }

  function html() {
    const available = edges.filter(e => e.review_status !== 'rejected');
    const courseMode = state.candidates[0]?.evidence.sourceLocator.courseMode;
    const note = courseMode === 'annotated' ? '课程节选 · 预标注' : state.extractionNote;
    const usable = edges.filter(e => e.review_status === 'approved').length;
    const pending = edges.filter(e => e.review_status === 'validated').length;
    return `<section class="g-shell">
      <div class="g-heading"><div><h2>知识图谱</h2><p class="muted">${esc(state.docName)}</p></div>
        <div class="g-actions">
        ${courseMode === 'annotated' && !isReview() ? '<button data-g="mix" title="重新选择归属、因果、对比各一个重点">三类混练 · 各选一题</button>' : ''}
        <button data-action="close-graph">${isReview() ? '返回复盘' : '全部重点 · ' + state.candidates.length}</button>
        ${isReview() ? '' : `<button class="primary" data-action="lock" ${selectionCount() ? '' : 'disabled'}>确认重点并生成练习 · <span id="gCount">${selectionCount()}</span></button>`}
        </div></div>
      <div class="g-body">
        <section class="g-chart">
          <div class="g-tools"><form id="gSearch"><input type="search" name="q" maxlength="100" placeholder="搜索概念或别名" aria-label="搜索概念或别名" value="${esc(query)}">
            <button type="submit">检索</button></form>
            <select id="gKind" aria-label="关系类型"><option value="">全部关系</option>
            ${Object.entries(kinds).map(([k,v]) => `<option value="${k}" ${kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
            <button data-g="reset">重置</button>
          </div>
          <div class="g-types">${Object.entries(kinds).map(([type,label]) =>
            `<button data-g="type" data-value="${type}" aria-pressed="${kind === type}">${label} ${available.filter(e=>e.type===type).length}</button>`).join('')}
            ${note ? `<small>${esc(note)}</small>` : ''}</div>
          <div class="g-legend"><span>${slice().ids.length} 个概念</span><span class="g-solid">全图已确认 ${usable}</span><span class="g-dash">待确认 ${pending}</span>
            <div><button data-g="out" aria-label="缩小">−</button><button data-g="fit" aria-label="恢复原始大小">${Math.round(zoom*100)}%</button><button data-g="in" aria-label="放大">+</button></div>
          </div>
          ${!nodes.size ? '<p class="g-empty">材料还没有可定位的概念。可切换至全部重点继续练习。</p>' : drawing()}
          <div class="g-note">${focused ? '聚焦当前概念与一跳内已确认的关系。' : search ? '匹配 ' + search.matches.length + ' 个概念，检索到 ' + search.paths.length + ' 条已确认的一跳关系。' : '点击概念查看原文与重点，点击连线标签核对关系。虚线关系需确认后才用于检索。'}
          ${isReview() ? '<br>本次表现按需优先复习的结果着色，红色为错误，橙色为部分正确，绿色为正确，灰色为跳过或无法判定。' : ''}</div>
        </section>
        <aside class="g-detail">${inspector()}</aside>
      </div>
      <button class="g-back" data-action="restart">返回导入</button>
      </section>`;
  }

  async function filter(text, type) {
    const data = text ? await api(endpoint() + '/graph/search?' + new URLSearchParams({q:text, relationType:type})) : null;
    if (data && version !== data.graphVersion) throw new Error('材料已有更新，请刷新图谱。');
    query = text;
    kind = type;
    focused = false;
    search = data;
    const {ids} = slice();
    await select(search ? search.matches[0] : (ids.includes(active) ? active : ids[0]));
  }

  function interact(task, scroll = false, resetOffset = false) {
    const frame = document.querySelector('.g-scroll');
    const offset = [frame?.scrollLeft || 0, frame?.scrollTop || 0];
    return runRequest('正在读取图谱…', task).then(() => {
      const area = document.querySelector('.g-scroll');
      if (area) area.scrollTo(...(resetOffset ? [0,0] : offset));
      const detail = document.querySelector('.g-detail');
      if (scroll && detail && detail.getBoundingClientRect().top >= document.querySelector('.g-chart').getBoundingClientRect().bottom) {
        detail.scrollIntoView({block:'start'});
      }
    });
  }

  document.addEventListener('submit', event => {
    if (event.target.id !== 'gSearch') return;
    event.preventDefault();
    const text = event.target.elements.q.value.trim();
    interact(() => filter(text, kind), false, true);
  });
  document.addEventListener('change', event => {
    if (event.target.id === 'gKind') interact(() => filter('', event.target.value), false, true);
  });
  document.addEventListener('click', event => {
    const btn = event.target.closest('[data-g]');
    if (!btn || state.busy) return;
    const {g,key,value} = btn.dataset;
    switch (g) {
      case 'type':
        interact(() => filter('', value === kind ? '' : value), false, true); break;
      case 'mix': mix(); break;
      case 'select':
        interact(() => select(key), true); break;
      case 'edge': {
        const e = edges.find(e => e.id === key);
        interact(() => select(touches(e,active) ? active : e.source, 'relations', key), true);
        break;
      }
      case 'decide':
        interact(async () => {
          const saved = await post(endpoint() + '/relations/' + encodeURIComponent(key) + '/review', {graphVersion:version,status:value});
          for (const c of state.candidates) {
            if (c.graphVersion === version) c.graphVersion = saved.graphVersion;
          }
          await load();
          if (search) search = await lookup({q:query});
          await select(active, 'relations', key);
        }); break;
      case 'topics': case 'relations':
        tab = g; render(); break;
      case 'focus':
        focused = !focused; render(); break;
      case 'reset':
        interact(() => open(true), false, true); break;
      case 'in': case 'out': case 'fit':
        zoom = g === 'fit' ? 1 : Math.max(.5, Math.min(1.75, zoom + (g === 'in' ? .25 : -.25)));
        render(); break;
    }
  });
  return {html, open, updateSelection, kinds};
})();
