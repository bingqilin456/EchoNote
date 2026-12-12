/* EchoNote 知返 · 高保真演示数据（操作系统：进程、同步与死锁）
 * 修复内容：
 * 1. 补全独立概念“互斥 (c10)”，修正 r06 端点与原文语义一致（互斥 -> 死锁）
 * 2. 所有已确认命题（含 p07 及新导入 u11 的 p10）均支持动态生成练习题
 * 3. 升级主宾语绑定与否定极性判答规则，全预设标签与结果 100% 一致
 * 4. 用闭包封装参考要点（诚实标注：纯前端模拟服务端延迟下发契约）
 * 5. 补全历史会话记录与 64 位规范 SHA-256 哈希
 */
(function (global) {
  'use strict';

  const SOURCES = [
    {
      doc_id: 'doc_os_md',
      title: '操作系统_Ch3-Ch4_进程同步与死锁.md',
      format: 'Markdown',
      entry_tier: '稳定入口',
      hash: '8f4e2a9c1b7d40a2e9c3f1847b56a012d9e4c7f0a1b8e3d56492c0a7e5f1d382',
      parser_version: 'md-ast-v1.2',
      norm_version: 'norm-zh-v1.1',
      quality: 'ok',
      unit_count: 8,
      imported_at: '2026-11-01 19:20',
      origin: '课程小组整理笔记 · 第3-4章'
    },
    {
      doc_id: 'doc_os_pdf',
      title: 'OS_Ch4_死锁处理策略讲义.pdf',
      format: '文本型 PDF',
      entry_tier: '第二入口',
      hash: '3c91d7e05a2f84b610c9d3e72a4f5081b6e2c9a4d7f3018e5b2a6c4d9f0e1735',
      parser_version: 'pymupdf-text-v1.0',
      norm_version: 'norm-zh-v1.1',
      quality: 'ok',
      unit_count: 2,
      imported_at: '2026-11-01 19:24',
      origin: '公开教学讲义 · 第4章第2节'
    }
  ];

  // Course spaces are deliberately data-driven so the shell can advertise
  // the current scope without pretending that preview courses already have
  // imported notes or a working evaluator.
  const COURSE_SPACES = [
    {
      id: 'os',
      title: '操作系统',
      short_title: 'OS',
      status: 'active',
      description: '进程、同步与死锁',
      source_count: 2,
      supports_practice: true
    },
    {
      id: 'java',
      title: 'Java 程序设计',
      short_title: 'Java',
      status: 'preview',
      description: '面向对象与集合框架',
      source_count: 0,
      supports_practice: false
    },
    {
      id: 'probability',
      title: '概率论与数理统计',
      short_title: '概率论',
      status: 'preview',
      description: '随机变量与概率分布',
      source_count: 0,
      supports_practice: false
    },
    {
      id: 'english',
      title: '大学英语',
      short_title: '英语',
      status: 'preview',
      description: '阅读与词汇复习',
      source_count: 0,
      supports_practice: false
    }
  ];

  const UNITS = [
    {
      unit_id: 'u01',
      doc_id: 'doc_os_md',
      locator: '§3.1 进程与线程 · 段落 1',
      heading: '进程与线程的核心区别',
      content: '进程是操作系统进行资源分配和保护的基本单位，拥有独立的地址空间与文件描述符表；线程是处理器调度的基本单位，同一进程内的多个线程共享该进程的地址空间与打开文件，但各自保有独立的栈与寄存器上下文。因此线程切换不需要切换页表，开销显著低于进程切换。',
      keywords: ['进程', '线程', '资源分配', '调度', '地址空间', '页表', '切换开销']
    },
    {
      unit_id: 'u02',
      doc_id: 'doc_os_md',
      locator: '§3.2 进程状态转换 · 段落 2',
      heading: '阻塞态与就绪态的转换条件',
      content: '处于运行态的进程若等待 I/O 完成或请求未释放的信号量，会主动放弃处理器进入阻塞态。当等待的事件发生时，操作系统会将该进程由阻塞态转为就绪态而非直接进入运行态，因为处理器当前可能正在执行其他进程，必须重新参与调度队列竞争。',
      keywords: ['运行态', '阻塞态', '就绪态', '调度', 'I/O', '信号量', '状态转换']
    },
    {
      unit_id: 'u03',
      doc_id: 'doc_os_md',
      locator: '§3.3 临界区与互斥 · 段落 1',
      heading: '临界资源、临界区与互斥原则',
      content: '一次仅允许一个进程访问的共享资源称为临界资源，而进程中访问临界资源的那段代码称为临界区。临界区机制必须满足互斥进入、空闲让进与有限等待三项要求。若仅靠关闭中断实现互斥，在多核处理器上只能屏蔽当前核心的中断，无法阻止其他核心同时进入临界区。',
      keywords: ['临界资源', '临界区', '互斥', '关闭中断', '多核', '空闲让进', '有限等待']
    },
    {
      unit_id: 'u04',
      doc_id: 'doc_os_md',
      locator: '§3.4 信号量机制 · 段落 1',
      heading: 'P/V 操作与阻塞唤醒语义',
      content: '信号量 S 的 P 操作（又称 wait()）会将 S 减 1，当 S 小于 0 时，当前进程会被阻塞并加入该信号量的等待队列，此时 |S| 表示等待队列中的进程数。V 操作（又称 signal()）将 S 加 1，若加 1 后 S 仍小于等于 0，则从等待队列中唤醒一个阻塞进程。',
      keywords: ['信号量', 'P操作', 'V操作', 'wait', 'signal', '等待队列', '唤醒', '同步']
    },
    {
      unit_id: 'u05',
      doc_id: 'doc_os_md',
      locator: '§3.4 信号量机制 · 段落 3',
      heading: '生产者-消费者中的 P 操作顺序',
      content: '在有界缓冲区生产者-消费者问题中，互斥信号量 mutex 用于保护缓冲区读写，同步信号量 empty 与 full 分别表示空槽与满槽数量。生产者必须先执行 P(empty) 再执行 P(mutex)；如果颠倒顺序先获取 mutex 再申请 empty，当缓冲区已满时生产者持锁阻塞，消费者因无法获取 mutex 而永远无法取出数据，从而导致死锁。',
      keywords: ['生产者', '消费者', 'mutex', 'empty', 'full', '顺序', '死锁', '同步']
    },
    {
      unit_id: 'u06',
      doc_id: 'doc_os_md',
      locator: '§4.1 死锁的定义与条件 · 段落 1',
      heading: '死锁产生的四个必要条件',
      content: '互斥是产生死锁的必要条件之一。系统发生死锁必须同时满足四个必要条件：互斥、占有并等待、非抢占以及循环等待。只要其中任意一个条件不成立，死锁就不可能发生；但仅满足互斥或其他单个条件并不足以保证发生死锁。',
      keywords: ['死锁', '互斥', '必要条件', '充分条件', '占有并等待', '非抢占', '循环等待']
    },
    {
      unit_id: 'u07',
      doc_id: 'doc_os_md',
      locator: '§4.1 死锁与饥饿对比 · 段落 2',
      heading: '死锁与饥饿的本质区别',
      content: '死锁与饥饿都表现为进程长期无法推进，但成因不同：死锁是由于多个进程互相等待对方持有的资源而陷入永久循环等待，若无外部干预永远无法解除；饥饿则是由于调度策略偏向（如静态优先级过低）导致某进程长期得不到处理器或资源，在系统状态变化后仍有可能获得执行机会。',
      keywords: ['死锁', '饥饿', '循环等待', '优先级', '调度策略', '对比']
    },
    {
      unit_id: 'u08',
      doc_id: 'doc_os_md',
      locator: '§4.2 死锁预防与避免 · 段落 1',
      heading: '资源有序分配法破坏循环等待',
      content: '死锁预防通过静态破坏四个必要条件之一来杜绝死锁，例如资源有序分配法要求进程按编号递增顺序申请资源，从而破坏循环等待条件，但会降低资源利用率。',
      keywords: ['死锁预防', '资源有序分配', '循环等待', '资源利用率']
    },
    {
      unit_id: 'u09',
      doc_id: 'doc_os_pdf',
      locator: 'PDF P.14 · 段落 1',
      heading: '银行家算法与安全状态边界',
      content: '死锁避免在资源动态分配前运行安全性检查（如银行家算法），仅当分配后系统仍存在至少一个安全序列时才批准请求。需要明确的是：处于安全状态的系统一定不会发生死锁，但处于不安全状态的系统并不一定立即发生死锁，只是存在进入死锁的风险。',
      keywords: ['死锁避免', '银行家算法', '安全状态', '不安全状态', '安全序列', '死锁']
    },
    {
      unit_id: 'u10',
      doc_id: 'doc_os_pdf',
      locator: 'PDF P.15 · 段落 2',
      heading: '安全状态与死锁预防的适用代价对比',
      content: '与死锁预防相比，死锁避免允许系统保留更多并发度而不必静态禁止占有并等待；但它要求进程预先声明各类资源的最大需求量，并且每次分配都要执行安全性检测，因此动态检查开销更高。',
      keywords: ['死锁预防', '死锁避免', '最大需求量', '并发度', '开销', '对比']
    }
  ];

  const sourceMap = {};
  SOURCES.forEach((s) => { sourceMap[s.doc_id] = s; });

  const unitMap = {};
  UNITS.forEach((u) => { unitMap[u.unit_id] = u; });

  function buildCitation(unitId, quote, customUnits, customSources) {
    const uList = customUnits || UNITS;
    const sList = customSources || SOURCES;
    const u = uList.find((x) => x.unit_id === unitId);
    if (!u) return { unit_id: unitId, doc_id: null, doc_hash: null, quote, char_span: [0, 0], valid: false };
    const doc = sList.find((s) => s.doc_id === u.doc_id);
    const idx = u.content.indexOf(quote);
    if (idx === -1 || !quote) {
      return {
        unit_id: unitId,
        doc_id: u.doc_id,
        doc_hash: doc ? doc.hash : null,
        quote,
        char_span: [0, 0],
        valid: false
      };
    }
    return {
      unit_id: unitId,
      doc_id: u.doc_id,
      doc_hash: doc ? doc.hash : null,
      quote,
      char_span: [idx, idx + quote.length],
      valid: true
    };
  }

  const CONCEPTS = [
    { id: 'c01', name: '进程', surface: '进程', unit_id: 'u01', x: 96, y: 86, group: '调度基础', aliases: [] },
    { id: 'c02', name: '线程', surface: '线程', unit_id: 'u01', x: 316, y: 86, group: '调度基础', aliases: [] },
    { id: 'c03', name: '阻塞态', surface: '阻塞态', unit_id: 'u02', x: 96, y: 190, group: '调度基础', aliases: [] },
    { id: 'c04', name: '临界区', surface: '临界区', unit_id: 'u03', x: 316, y: 190, group: '同步互斥', aliases: [] },
    { id: 'c10', name: '互斥', surface: '互斥', unit_id: 'u06', x: 316, y: 344, group: '同步互斥', aliases: [] },
    { id: 'c05', name: '信号量 P/V', surface: '信号量 S', unit_id: 'u04', x: 544, y: 114, group: '同步互斥', aliases: [] },
    { id: 'c06', name: '死锁', surface: '死锁', unit_id: 'u06', x: 544, y: 344, group: '死锁专题', aliases: [] },
    { id: 'c07', name: '饥饿', surface: '饥饿', unit_id: 'u07', x: 758, y: 344, group: '死锁专题', aliases: [] },
    { id: 'c08', name: '死锁预防', surface: '死锁预防', unit_id: 'u08', x: 316, y: 428, group: '死锁专题', aliases: [] },
    { id: 'c09', name: '死锁避免', surface: '死锁避免', unit_id: 'u09', x: 544, y: 428, group: '死锁专题', aliases: [] }
  ];

  const PROPOSITIONS = [
    {
      id: 'p04',
      objective_id: 'obj04',
      title: '互斥是死锁的必要条件而非充分条件',
      statement: '死锁需同时满足互斥、占有并等待、非抢占、循环等待四个必要条件，单一互斥条件不足以必然引发死锁。',
      qtype: 'boundary',
      evidence_type: 'explicit',
      review_status: 'approved',
      is_must_check: true,
      concepts: ['c10', 'c06'],
      citation: buildCitation('u06', '互斥是产生死锁的必要条件之一。系统发生死锁必须同时满足四个必要条件：互斥、占有并等待、非抢占以及循环等待。只要其中任意一个条件不成立，死锁就不可能发生；但仅满足互斥或其他单个条件并不足以保证发生死锁。')
    },
    {
      id: 'p03',
      objective_id: 'obj03',
      title: '生产者先申请互斥锁再申请空槽导致死锁的因果链',
      statement: '若生产者先 P(mutex) 再 P(empty)，缓冲区满时生产者持锁阻塞，消费者无法获取 mutex 取数据，从而形成死锁。',
      qtype: 'cause',
      evidence_type: 'explicit',
      review_status: 'approved',
      is_must_check: true,
      concepts: ['c05', 'c06'],
      citation: buildCitation('u05', '生产者必须先执行 P(empty) 再执行 P(mutex)；如果颠倒顺序先获取 mutex 再申请 empty，当缓冲区已满时生产者持锁阻塞，消费者因无法获取 mutex 而永远无法取出数据，从而导致死锁。')
    },
    {
      id: 'p05',
      objective_id: 'obj05',
      title: '死锁与饥饿在成因及可恢复性上的本质对比',
      statement: '死锁源于多进程互相等待资源形成永久循环等待，无外力无法解除；饥饿源于调度偏向，系统状态变化后仍可能获得执行机会。',
      qtype: 'contrast',
      evidence_type: 'explicit',
      review_status: 'approved',
      is_must_check: true,
      concepts: ['c06', 'c07'],
      citation: buildCitation('u07', '死锁是由于多个进程互相等待对方持有的资源而陷入永久循环等待，若无外部干预永远无法解除；饥饿则是由于调度策略偏向（如静态优先级过低）导致某进程长期得不到处理器或资源，在系统状态变化后仍有可能获得执行机会。')
    },
    {
      id: 'p06',
      objective_id: 'obj06',
      title: '不安全状态与死锁之间的边界关系',
      statement: '安全状态一定不会发生死锁，但不安全状态并不必然立即发生死锁，仅表示存在进入死锁的风险。',
      qtype: 'boundary',
      evidence_type: 'explicit',
      review_status: 'approved',
      is_must_check: true,
      concepts: ['c09', 'c06'],
      citation: buildCitation('u09', '处于安全状态的系统一定不会发生死锁，但处于不安全状态的系统并不一定立即发生死锁，只是存在进入死锁的风险。')
    },
    {
      id: 'p02',
      objective_id: 'obj02',
      title: '多核场景下关闭中断无法保障互斥的边界',
      statement: '关闭中断仅能屏蔽当前核心的中断，在多核处理器上无法阻止其他核心同时进入临界区。',
      qtype: 'boundary',
      evidence_type: 'explicit',
      review_status: 'approved',
      is_must_check: true,
      concepts: ['c04', 'c10'],
      citation: buildCitation('u03', '若仅靠关闭中断实现互斥，在多核处理器上只能屏蔽当前核心的中断，无法阻止其他核心同时进入临界区。')
    },
    {
      id: 'p01',
      objective_id: 'obj01',
      title: '进程与线程的资源归属及切换开销差异',
      statement: '进程拥有独立地址空间作为资源分配单位，线程共享地址空间作为调度单位，因此线程切换无需切换页表、开销更低。',
      qtype: 'contrast',
      evidence_type: 'explicit',
      review_status: 'approved',
      is_must_check: true,
      concepts: ['c01', 'c02'],
      citation: buildCitation('u01', '进程是操作系统进行资源分配和保护的基本单位，拥有独立的地址空间与文件描述符表；线程是处理器调度的基本单位，同一进程内的多个线程共享该进程的地址空间与打开文件，但各自保有独立的栈与寄存器上下文。因此线程切换不需要切换页表，开销显著低于进程切换。')
    },
    {
      id: 'p07',
      objective_id: 'obj07',
      title: '阻塞态唤醒后进入就绪态而非直接运行态',
      statement: '等待事件完成后，进程从阻塞态进入就绪态等待重新调度，不能直接抢占进入运行态。',
      qtype: 'cause',
      evidence_type: 'explicit',
      review_status: 'validated',
      is_must_check: false,
      concepts: ['c03', 'c01'],
      citation: buildCitation('u02', '当等待的事件发生时，操作系统会将该进程由阻塞态转为就绪态而非直接进入运行态，因为处理器当前可能正在执行其他进程，必须重新参与调度队列竞争。')
    },
    {
      id: 'p08',
      objective_id: null,
      title: '【推断线索】进程状态转换是理解信号量阻塞的隐含背景',
      statement: '由于§3.2先于§3.4出现，推测阻塞态概念是信号量等待队列的先修依赖。',
      qtype: 'cause',
      evidence_type: 'inferred',
      review_status: 'candidate',
      is_must_check: false,
      concepts: ['c03', 'c05'],
      isolation_note: 'evidence_type=inferred：材料首次出现顺序仅反映阅读顺序，不作为先修边或本期必检判答依据。',
      citation: buildCitation('u02', '处于运行态的进程若等待 I/O 完成或请求未释放的信号量，会主动放弃处理器进入阻塞态。')
    },
    {
      id: 'p09',
      objective_id: null,
      title: '【模型猜测】银行家算法的时间复杂度为 O(m·n²)',
      statement: '当系统有 n 个进程与 m 类资源时，银行家算法安全性检查的时间复杂度为 O(m·n²)。',
      qtype: 'boundary',
      evidence_type: 'guessed',
      review_status: 'rejected',
      is_must_check: false,
      concepts: ['c09'],
      isolation_note: 'evidence_type=guessed：来自模型常识补充，当前导入材料中无对应原文，仅留在构建日志，严格隔离出可用图谱。',
      citation: { unit_id: 'u09', doc_id: 'doc_os_pdf', doc_hash: sourceMap.doc_os_pdf.hash, quote: '（原文中未提及时间复杂度公式）', char_span: [0, 0], valid: false }
    }
  ];

  const RELATIONS = [
    {
      id: 'r01',
      source: 'c01',
      target: 'c02',
      type: 'CONTRASTS_WITH',
      label: '对比',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u01', '进程是操作系统进行资源分配和保护的基本单位，拥有独立的地址空间与文件描述符表；线程是处理器调度的基本单位')
    },
    {
      id: 'r02',
      source: 'c02',
      target: 'c01',
      type: 'PART_OF',
      label: '归属',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u01', '同一进程内的多个线程共享该进程的地址空间与打开文件')
    },
    {
      id: 'r03',
      source: 'c05',
      target: 'c06',
      type: 'CAUSES',
      label: '因果',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u05', '如果颠倒顺序先获取 mutex 再申请 empty，当缓冲区已满时生产者持锁阻塞，消费者因无法获取 mutex 而永远无法取出数据，从而导致死锁。')
    },
    {
      id: 'r04',
      source: 'c06',
      target: 'c07',
      type: 'CONTRASTS_WITH',
      label: '对比',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u07', '死锁与饥饿都表现为进程长期无法推进，但成因不同')
    },
    {
      id: 'r05',
      source: 'c08',
      target: 'c09',
      type: 'CONTRASTS_WITH',
      label: '对比',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u10', '与死锁预防相比，死锁避免允许系统保留更多并发度而不必静态禁止占有并等待；但它要求进程预先声明各类资源的最大需求量')
    },
    {
      id: 'r06',
      source: 'c10',
      target: 'c06',
      type: 'CAUSES',
      label: '必要条件',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u06', '互斥是产生死锁的必要条件之一。')
    },
    {
      id: 'r08',
      source: 'c10',
      target: 'c04',
      type: 'PART_OF',
      label: '原则归属',
      evidence_type: 'explicit',
      review_status: 'approved',
      citation: buildCitation('u03', '临界区机制必须满足互斥进入、空闲让进与有限等待三项要求。')
    },
    {
      id: 'r07',
      source: 'c03',
      target: 'c05',
      type: 'CAUSES',
      label: '候选因果',
      evidence_type: 'inferred',
      review_status: 'candidate',
      citation: buildCitation('u04', '当 S 小于 0 时，当前进程会被阻塞并加入该信号量的等待队列')
    }
  ];

  const DISAMBIGUATION_CANDIDATES = [
    {
      id: 'd01',
      concept_id: 'c05',
      alias_terms: ['wait()', 'signal()'],
      term_a: 'P / V 操作',
      term_b: 'wait() / signal()',
      similarity: 0.42,
      same_doc: true,
      recommended: 'merge',
      status: 'pending',
      reason: '同文档显式别名括号注明（“P 操作（又称 wait()）”“V 操作（又称 signal()）”），有明确原文出处支持合并。',
      citation: buildCitation('u04', '信号量 S 的 P 操作（又称 wait()）会将 S 减 1')
    },
    {
      id: 'd02',
      concept_id: 'c04',
      alias_terms: [],
      term_a: '临界资源',
      term_b: '临界区',
      similarity: 0.86,
      same_doc: true,
      recommended: 'keep_separate',
      status: 'pending',
      reason: '字符相似度高达 0.86，但原文明确区分：前者是“共享资源”，后者是“访问该资源的代码段”。高相似度不能单独决定合并。',
      citation: buildCitation('u03', '一次仅允许一个进程访问的共享资源称为临界资源，而进程中访问临界资源的那段代码称为临界区。')
    }
  ];

  // 闭包封装“参考要点”（模拟后端延迟下发契约，不直接挂在全局数据对象上裸露）
  const SEALED_REFERENCES = {
    p04: [
      '该说法不准确，把死锁的“必要条件”误当成了“充分条件”。',
      '死锁必须同时满足四个必要条件：互斥、占有并等待、非抢占、循环等待。',
      '仅满足互斥（或其他单个条件）不足以必然导致死锁；只要破坏其中任意一个条件即可避免死锁。'
    ],
    p03: [
      '触发前提：当缓冲区已满（empty = 0）时。',
      '因果链：生产者先拿到 mutex 锁后执行 P(empty) 被阻塞，且不会释放已持有的 mutex。',
      '死锁结果：消费者需要唤醒生产者就必须先消费数据，但消费者执行 P(mutex) 也会被阻塞，双方互相等待形成死锁。'
    ],
    p05: [
      '成因不同：死锁源于多个进程互相等待对方持有的资源（循环等待）；饥饿源于调度策略偏向（如静态优先级过低）导致长期得不到调度或资源。',
      '解除可能性不同：死锁在无外部干预时永远无法解除；饥饿在系统负载或调度状态变化后仍有可能获得执行机会。'
    ],
    p06: [
      '安全状态 → 一定不会发生死锁（存在至少一个安全序列）。',
      '不安全状态 ≠ 已经或必然死锁，只是无法保证不发生死锁（存在进入死锁的风险）。'
    ],
    p02: [
      '关闭中断仅能屏蔽当前处理器核心的中断，阻止本核发生进程切换。',
      '在多核处理器上，它无法阻止其他核心上运行的进程同时进入同一个临界区，因此无法保障互斥。'
    ],
    p01: [
      '进程是资源分配与保护的基本单位，拥有独立地址空间与文件描述符表。',
      '线程是处理器调度的基本单位，共享所属进程的地址空间，各自拥有独立栈与寄存器上下文。',
      '同一进程内线程切换无需切换页表，因此切换开销显著低于进程切换。'
    ],
    p07: [
      '等待事件完成时，进程从阻塞态转为就绪态而非直接进入运行态。',
      '原因：处理器当前可能正在执行其他进程，被唤醒的进程必须重新加入就绪队列参与调度竞争。'
    ],
    p10: [
      '管程将共享数据结构与操作过程封装在一起，由编译器自动保证互斥（每次只允许一个进程在管程内执行）。',
      '当条件不满足时，进程调用条件变量的 wait() 会释放管程锁并挂起等待，从而避免持锁死等。'
    ]
  };

  function getSealedReference(propId, fallbackStatement) {
    const base = SEALED_REFERENCES[propId];
    if (base) return base.slice();
    return fallbackStatement ? [fallbackStatement] : [];
  }

  // 每个已确认命题对应的主动回忆题型模板与语义校验器
  const QUESTION_TEMPLATES = {
    p04: {
      id: 'q01',
      qtype: 'boundary',
      qtype_label: '条件边界题',
      prompt: '有同学总结：“只要系统对共享资源采用了互斥访问，就必然会发生死锁。”请判断这一说法是否准确，并结合四个条件的逻辑关系说明理由。',
      hint: '思考方向：区分“必要条件”与“充分条件”，回忆除了互斥之外还必须同时满足哪三项条件。',
      presets: [
        {
          label: '示例 A · 典型误区（混淆充要条件）',
          tag: '触发：错误',
          expected: 'incorrect',
          text: '这句话是对的。因为只要多个进程互斥访问共享资源，资源被锁住后就一定会导致系统发生死锁。'
        },
        {
          label: '示例 B · 条件遗漏（只答出两个）',
          tag: '触发：部分正确',
          expected: 'partially_correct',
          text: '不对，互斥只是必要条件，不能单独引发死锁。除了互斥之外，还需要同时满足循环等待才会真正发生死锁。'
        },
        {
          label: '示例 C · 同义改写（不逐字复述但语义等价）',
          tag: '触发：正确 (L04)',
          expected: 'correct',
          text: '这种理解把必要条件当成充分条件了。单有资源独占访问并不会自动卡死，必须同时出现持有资源不放且继续申请、已分配资源不可强行剥夺、以及进程间形成闭环等待，四者缺一不可才会死锁。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        const saysAlways = /(是对的|说法正确|一定会导致|必然.*死锁|只要.*互斥.*就.*死锁)/.test(t) && !/(不准确|不对|错|误|不是充分|并非|不会自动)/.test(t);
        const hasNecessary = /(必要条件|不是充分|并非充分|不足以|单靠|单有|不会自动|不能单独)/.test(t);
        const hasHoldWait = /(占有并等待|占有.*等待|持有.*申请|请求与保持|持锁.*申请|持有资源不放)/.test(t);
        const hasNoPreempt = /(非抢占|不可抢占|不可.*剥夺|不剥夺|不能强行剥夺)/.test(t);
        const hasCircular = /(循环等待|环路等待|闭环等待|互相等待)/.test(t);
        const condCount = [hasHoldWait, hasNoPreempt, hasCircular].filter(Boolean).length;

        if (saysAlways) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '回答把死锁的必要条件误当成了充分条件，忽略了其余三项并发条件。',
            error_point: '认为“只要存在互斥访问就一定导致死锁”',
            correct_direction: '明确指出互斥只是四个必要条件之一，必须同时满足占有并等待、非抢占和循环等待才会发生死锁。',
            citations: [citation]
          };
        }
        if (hasNecessary && condCount >= 3) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '准确区分了必要条件与充分条件，并以等价表述完整说明了其余三项必须同时满足的条件。',
            error_point: '',
            correct_direction: '保持对“必要/充分条件”边界的敏锐度；可顺带复盘资源有序分配法如何破坏循环等待。',
            citations: [citation]
          };
        }
        if (hasNecessary || condCount >= 1) {
          const missing = [];
          if (!hasHoldWait) missing.push('占有并等待');
          if (!hasNoPreempt) missing.push('非抢占');
          if (!hasCircular) missing.push('循环等待');
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '指出了单靠互斥不足以产生死锁，但关键必要条件陈述不完整。',
            error_point: missing.length ? `遗漏了必要条件：${missing.join('、')}` : '未明确点出“必要条件非充分条件”的逻辑关系',
            correct_direction: '补充完整四个必要条件（互斥、占有并等待、非抢占、循环等待）缺一不可的约束。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未针对“互斥是否为充分条件”给出有效判断，也未覆盖死锁成立的四项必要条件。',
          error_point: '缺少对必要条件逻辑关系与四项条件的说明',
          correct_direction: '先反驳“只要互斥就死锁”，再列出四个必须同时满足的必要条件。',
          citations: [citation]
        };
      }
    },
    p03: {
      id: 'q02',
      qtype: 'cause',
      qtype_label: '因果机制题',
      prompt: '在生产者-消费者问题中，为什么生产者必须先执行 P(empty) 再执行 P(mutex)？如果把这两句顺序颠倒，在什么状态下会引发什么后果？',
      hint: '思考方向：设想缓冲区已满的极端时刻，分析“谁拿着 mutex 睡着了”以及“消费者卡在哪里”。',
      presets: [
        {
          label: '示例 A · 因果机制完整',
          tag: '触发：正确',
          expected: 'correct',
          text: '当缓冲区已经装满时，如果生产者先拿了 mutex 互斥锁再去 P(empty)，它会带着锁进入阻塞；而消费者想取出数据释放空槽时又拿不到 mutex，两人互相卡死导致死锁。'
        },
        {
          label: '示例 B · 只说结论漏掉触发条件与中间机制',
          tag: '触发：部分正确',
          expected: 'partially_correct',
          text: '颠倒顺序会导致死锁，因为两个信号量冲突了，所以必须先同步后互斥。'
        },
        {
          label: '示例 C · 因果方向错误',
          tag: '触发：错误',
          expected: 'incorrect',
          text: '颠倒后会导致消费者抢先把缓冲区读空，或者只是让生产者效率变低、发生饥饿，不会出现死锁。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        const deniesDeadlock = /(不会.*死锁|不至于.*死锁|只是.*效率|仅.*饥饿|发生饥饿)/.test(t) && !/(并非.*饥饿|不是.*饥饿)/.test(t);
        const hasFull = /(满|empty\s*(=|==|为|等于)\s*0|没有空槽|无空槽|装满)/.test(t);
        const hasHoldLock = /(持锁|拿着.*锁|带着锁|先.*mutex.*阻塞|不释放|占着.*mutex)/.test(t);
        const hasConsumerBlocked = /(消费者.*mutex|消费者.*取|消费者.*阻塞|互相.*卡|互相等待)/.test(t);
        const hasDeadlock = /(死锁|卡死)/.test(t);

        if (deniesDeadlock) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '结论与机制判断错误：颠倒 P 操作顺序在缓冲区满时会导致永久性死锁，而非单纯效率下降或饥饿。',
            error_point: '误判为“不会出现死锁 / 仅导致饥饿”',
            correct_direction: '追踪缓冲区满时生产者持 mutex 阻塞、消费者无法进入临界区释放 empty 的闭环。',
            citations: [citation]
          };
        }
        if (hasFull && (hasHoldLock || hasConsumerBlocked) && hasDeadlock) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '完整还原了触发边界（缓冲区满）与持锁阻塞的双向等待因果链，结论准确。',
            error_point: '',
            correct_direction: '已掌握同步信号量先于互斥信号量申请的通用规律。',
            citations: [citation]
          };
        }
        if (hasDeadlock) {
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '给出了“会导致死锁”的正确结论，但缺少触发前提（缓冲区满）与持锁阻塞的中间因果链。',
            error_point: '未说明“缓冲区满 → 生产者持 mutex 阻塞 → 消费者无法取数释放 empty”的中间过程',
            correct_direction: '补充死锁发生的边界状态（缓冲区已满）以及双方分别被哪个信号量阻塞。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未能指出颠倒顺序会引发死锁，也未解释互斥锁持有与空槽等待之间的因果关系。',
          error_point: '缺少死锁后果与阻塞因果链说明',
          correct_direction: '从缓冲区满的临界情况出发，写出生产者与消费者分别阻塞在哪个信号量上。',
          citations: [citation]
        };
      }
    },
    p05: {
      id: 'q03',
      qtype: 'contrast',
      qtype_label: '易混概念对比',
      prompt: '死锁（Deadlock）与饥饿（Starvation）都会让进程长期无法推进，两者在成因和“是否可能自行解除”上有什么本质区别？',
      hint: '思考方向：对比“多进程资源循环等待”与“调度策略偏向”，以及无外力干预时结果是否相同。',
      presets: [
        {
          label: '示例 A · 准确对比两维度',
          tag: '触发：正确',
          expected: 'correct',
          text: '死锁是多个进程互相拿着对方要的资源形成死循环，没有外部介入永远解不开；而饥饿是因为优先级过低等调度偏向让进程长期排不上队，等高优先级任务结束后系统状态一变，它还是有机会继续跑的。'
        },
        {
          label: '示例 B · 概念混淆（把两者混为一谈）',
          tag: '触发：错误',
          expected: 'incorrect',
          text: '饥饿其实就是单个进程的死锁，两者都是资源分配不足造成的永久卡死，都需要强行杀死进程才能恢复。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        const explicitlyDistinguishes = /(饥饿.*不是.*死锁|饥饿.*并不是.*死锁|两者.*不同|区别在于)/.test(t);
        const confused = !explicitlyDistinguishes && /(饥饿.{0,6}(就是|等于|等同于).{0,8}死锁|都需要.*杀死|都是.*永久卡死)/.test(t);
        const hasDeadlockCause = /(循环等待|死循环|互相.*资源|互相等待|互相拿着)/.test(t);
        const hasStarveCause = /(调度|优先级|偏向|排不上队)/.test(t);
        const hasDeadlockLock = /(永远无法|无法自行解除|外力|外部干预|外部介入|解不开)/.test(t);
        const hasStarveRecover = /(可能|有机会|状态变化|状态一变|仍能|继续跑|不需要杀死)/.test(t);

        const hasCause = hasDeadlockCause && hasStarveCause;
        const hasRecover = hasDeadlockLock && hasStarveRecover;

        if (confused) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '混淆了死锁与饥饿的本质机制与可恢复性，错误地将饥饿归为永久性死锁。',
            error_point: '将饥饿等同于“单进程永久死锁”',
            correct_direction: '明确饥饿源于调度偏向而非循环等待，且在系统状态变化后存在获得执行的可能。',
            citations: [citation]
          };
        }
        if (hasCause && hasRecover) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '清晰区分了两者在“形成原因”与“无外力干预下的可解除性”两个关键维度的差异。',
            error_point: '',
            correct_direction: '对比维度完整，表述准确。',
            citations: [citation]
          };
        }
        if (hasCause || hasRecover || (hasStarveRecover && explicitlyDistinguishes)) {
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '回答覆盖了部分对比维度，但另一关键维度表述不完整。',
            error_point: hasCause ? '未完整对比“死锁无外力永不解除 vs 饥饿在状态变化后仍可能执行”' : '未清晰对比“多进程循环等待 vs 调度策略偏向”的成因差异',
            correct_direction: '补齐成因与可解除性两方面的完整对照。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未围绕成因与可恢复性给出有效区分。',
          error_point: '缺少关键对比维度',
          correct_direction: '分别说明死锁的循环等待不可自解，与饥饿的调度偏向仍有执行机会。',
          citations: [citation]
        };
      }
    },
    p06: {
      id: 'q04',
      qtype: 'boundary',
      qtype_label: '条件边界题',
      prompt: '在银行家算法中，如果系统进入了“不安全状态”，是否意味着系统已经或一定会发生死锁？安全状态与死锁的边界关系是什么？',
      hint: '思考方向：区分“安全状态一定无死锁”与“不安全状态是否必然死锁”的单向蕴含关系。',
      presets: [
        {
          label: '示例 A · 准确区分边界',
          tag: '触发：正确',
          expected: 'correct',
          text: '不是。处于安全状态说明存在安全序列，一定不会死锁；但不安全状态不等于已经死锁，也不一定必然死锁，只是系统失去了安全保障，存在进入死锁的风险。'
        },
        {
          label: '示例 B · 误认为不安全状态等价于死锁',
          tag: '触发：错误',
          expected: 'incorrect',
          text: '是的，只要找不到安全序列进入不安全状态，就说明系统已经陷入死锁了。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        const equates = /(是的|已经.*死锁|一定.*死锁|必然.*死锁|等价于死锁)/.test(t) && !/(不是|不等于|不一定|未必|风险)/.test(t);
        const hasNotAlways = /(不是|不等于|不一定|未必|风险|可能)/.test(t);
        const hasSafeGuarantee = /(安全状态.{0,12}(一定不|不会|不可能).{0,6}死锁|安全序列.{0,10}不会)/.test(t);
        if (equates) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '把“不安全状态”与“已发生/必然发生死锁”划了等号，扩大了集合范围。',
            error_point: '认为进入不安全状态就一定死锁',
            correct_direction: '记住包含关系：死锁状态是不安全状态的真子集；不安全状态只是存在死锁风险。',
            citations: [citation]
          };
        }
        if (hasNotAlways && hasSafeGuarantee) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '准确说明了安全状态的无死锁保证，以及不安全状态仅表示风险而非必然死锁的边界。',
            error_point: '',
            correct_direction: '边界清晰，可结合死锁预防与避免的动态开销做进一步对比。',
            citations: [citation]
          };
        }
        if (hasNotAlways) {
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '正确否定了“不安全即死锁”，但未补全“安全状态一定不会发生死锁”的对应边界。',
            error_point: '未明确说明安全状态与无死锁的确定关系',
            correct_direction: '同时交代安全状态必然无死锁，与不安全状态存在死锁风险两半逻辑。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未明确回答不安全状态是否必然导致死锁。',
          error_point: '缺少对安全/不安全状态边界的界定',
          correct_direction: '指出安全状态一定不死锁，而不安全状态仅表示存在进入死锁的风险。',
          citations: [citation]
        };
      }
    },
    p02: {
      id: 'q05',
      qtype: 'boundary',
      qtype_label: '条件边界题',
      prompt: '为什么“关闭中断”在单核处理器中可以实现临界区互斥，但在多核处理器上却会失效？',
      hint: '思考方向：关闭中断指令的作用范围是单个处理器核心还是全部核心？',
      presets: [
        {
          label: '示例 A · 准确说明作用范围边界',
          tag: '触发：正确',
          expected: 'correct',
          text: '因为关闭中断只能屏蔽当前这一个核心的中断、防止本核切换，但多核环境下其他核心依然在并行执行，它们不受影响，还是可以同时进入同一个临界区破坏互斥。'
        },
        {
          label: '示例 B · 只说清一半（未点出其他核并行进入临界区）',
          tag: '触发：部分正确',
          expected: 'partially_correct',
          text: '因为关闭中断只能屏蔽当前核心的中断，在多核系统里效果不够全面。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        // 防极性反转误判（如“不是只屏蔽当前核，能阻止其他核并行进入”）
        const inverted = /(不是只屏蔽|不只屏蔽|能够阻止其他核|可以阻止其他核|能挡住其他核|屏蔽全部核|屏蔽所有核)/.test(t);
        if (inverted) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '作用范围判断与原文相反：关闭中断仅作用于当前核心，无法跨核屏蔽或阻止其他核心进入临界区。',
            error_point: '误认为关闭中断能够跨核屏蔽或阻止其他核心进入临界区',
            correct_direction: '回归多核硬件语义：关中断仅屏蔽本核中断，无法阻止其他核心同时访问临界区。',
            citations: [citation]
          };
        }
        const hasCurrentCore = /(只能|仅能|仅|只).{0,8}(屏蔽|关闭|作用于).{0,8}(当前|本核|单个核|这一个核|一个核)/.test(t);
        const hasOtherCore = /(无法阻止|不能阻止|挡不住|不受影响|依然|仍).{0,14}(其他核|别的核|另一.*核|并行|同时进入)/.test(t) ||
          /(其他核|别的核).{0,14}(并行|同时进入|破坏互斥)/.test(t);

        if (hasCurrentCore && hasOtherCore) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '准确点明了关闭中断仅作用于当前核心，无法阻止其他核心同时进入临界区的核心边界。',
            error_point: '',
            correct_direction: '边界判断精准。',
            citations: [citation]
          };
        }
        if (hasCurrentCore || hasOtherCore) {
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '触及了单核与多核的作用范围差异，但“仅屏蔽当前核心”与“其他核心仍可同时进入临界区”的因果衔接不完整。',
            error_point: hasCurrentCore ? '未明确指出“其他核心仍可并行同时进入临界区”' : '未点出关闭中断仅能屏蔽当前核心中断',
            correct_direction: '用一句话串联：关中断只对本核生效 → 其他核并行执行 → 仍可同时进入临界区。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '回答偏离了互斥失效的根本原因（跨核并发访问），未说明关中断的作用范围边界。',
          error_point: '未指出关中断在多核间不具备互斥屏蔽能力',
          correct_direction: '回到多核并行机制：关中断仅屏蔽本核中断，无法阻止其他核心同时访问临界区。',
          citations: [citation]
        };
      }
    },
    p01: {
      id: 'q06',
      qtype: 'contrast',
      qtype_label: '易混概念对比',
      prompt: '从资源分配单位、处理器调度单位以及切换开销三个方面，对比进程与线程的核心区别。',
      hint: '思考方向：对比谁拥有独立地址空间、谁是调度单位，以及同一进程内切换线程时是否需要切换页表。',
      presets: [
        {
          label: '示例 A · 正确对比（资源、调度、页表）',
          tag: '触发：正确',
          expected: 'correct',
          text: '进程负责资源分配，拥有独立地址空间；线程是 CPU 调度的基本单位，同进程内共享地址空间而各自保留独立栈和寄存器，所以线程切换不用换页表，开销比进程切换小得多。'
        },
        {
          label: '示例 B · 角色说反（主宾语颠倒）',
          tag: '触发：错误',
          expected: 'incorrect',
          text: '线程负责资源分配且拥有独立地址空间，进程是 CPU 调度的基本单位，切换时需要刷新页表。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        // 严格主宾语绑定：防止把进程和线程说反仍被判对，同时避免误伤“同进程内共享地址空间”
        const swapped = /(?:^|[，。；,;\s])线程(?:负责|是|用于|拥有).{0,10}(资源分配|独立地址空间|拥有独立.*空间)|(?:^|[，。；,;\s])进程(?!内|中)(?:负责|是|用于).{0,10}(调度的基本单位|共享.*地址空间)/.test(t);
        if (swapped) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '把进程与线程的核心定位说反了：进程才是资源分配单位（独立地址空间），线程才是处理器调度单位（共享所属进程地址空间）。',
            error_point: '进程与线程的资源归属及调度角色颠倒',
            correct_direction: '牢记“进程管资源（独立地址空间），线程管调度（共享地址空间、免切页表）”。',
            citations: [citation]
          };
        }
        const procRole = /进程.{0,18}(资源分配|独立.*地址空间|保护)/.test(t);
        const threadRole = /线程.{0,18}(调度|共享.*地址空间|独立栈)/.test(t);
        const hasSwitch = /(不需要切换页表|不用换页表|免切页表|不切换页表|开销.*低|开销.*小)/.test(t);

        if (procRole && threadRole && hasSwitch) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '准确说明了进程与线程在资源分配/调度角色、地址空间共享及无需切换页表方面的差异。',
            error_point: '',
            correct_direction: '核心对比要点齐全。',
            citations: [citation]
          };
        }
        if (procRole || threadRole || hasSwitch) {
          const missing = [];
          if (!procRole || !threadRole) missing.push('进程（资源分配）与线程（调度单位）的明确定位');
          if (!hasSwitch) missing.push('线程切换无需切换页表带来的低开销原因');
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '答出了部分区别，但对比维度尚未完整覆盖。',
            error_point: `缺少：${missing.join('；')}`,
            correct_direction: '将资源归属差异与线程切换免切页表的开销优势关联起来。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未从资源分配、调度单位或地址空间/页表切换维度进行对比。',
          error_point: '缺少核心区分维度',
          correct_direction: '从资源分配单位、调度单位、共享地址空间与页表切换开销展开对比。',
          citations: [citation]
        };
      }
    },
    p07: {
      id: 'q07',
      qtype: 'cause',
      qtype_label: '因果机制题',
      prompt: '当处于阻塞态的进程等待的 I/O 事件或信号量条件满足后，操作系统为什么将其转为就绪态而不是直接转为运行态？',
      hint: '思考方向：事件完成的那一刻，CPU 当前可能处于什么状态？',
      presets: [
        {
          label: '示例 A · 准确解释调度队列竞争',
          tag: '触发：正确',
          expected: 'correct',
          text: '因为此时处理器当前可能正在执行其他进程，被唤醒的进程不能直接占用 CPU，必须先转为就绪态重新进入调度队列参与竞争。'
        },
        {
          label: '示例 B · 误以为直接进入运行态',
          tag: '触发：错误',
          expected: 'incorrect',
          text: '等待的事件完成了就应该立刻切回运行态继续执行，不需要再进就绪队列排队。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        const wrongDirect = /(立刻.*运行态|直接.*运行态|不需要.*就绪)/.test(t) && !/(不是|而非|不能直接)/.test(t);
        if (wrongDirect) {
          return {
            verdict: 'incorrect',
            support_status: 'supported',
            reason: '状态转换路径错误：阻塞态唤醒后必须先转为就绪态，不能直接跳到运行态。',
            error_point: '误认为阻塞态唤醒后可直接进入运行态',
            correct_direction: '考虑 CPU 可能正忙于执行其他进程，唤醒进程需回就绪队列等待调度。',
            citations: [citation]
          };
        }
        const hasBusyCpu = /(正在执行其他进程|处理器.*忙|CPU.*被占用|不能直接占用)/.test(t);
        const hasQueue = /(就绪态|调度队列|重新.*调度|排队竞争)/.test(t);
        if (hasBusyCpu && hasQueue) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '准确说明了 CPU 可能正在执行其他进程，因此唤醒后须转入就绪态重新参与调度。',
            error_point: '',
            correct_direction: '进程状态机转换逻辑清晰。',
            citations: [citation]
          };
        }
        if (hasQueue || hasBusyCpu) {
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '指出了部分原因，但未同时说明 CPU 正执行其他进程与重新参与就绪队列调度竞争。',
            error_point: hasQueue ? '缺少“CPU 当前可能正在执行其他进程”的根本原因' : '未明确指出须先转入就绪态参与调度队列竞争',
            correct_direction: '把“处理器可能正忙”与“先入就绪队列等待调度”串联起来。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未说明阻塞态转就绪态的调度竞争原因。',
          error_point: '缺少处理器占用与就绪队列调度的因果解释',
          correct_direction: '说明处理器可能正在运行其他进程，唤醒后须先转就绪态等待调度。',
          citations: [citation]
        };
      }
    },
    p10: {
      id: 'q08',
      qtype: 'contrast',
      qtype_label: '易混概念对比（新摄入 u11）',
      prompt: '新摄入的《管程补充笔记》中，管程（Monitor）是如何保障互斥的？当条件不满足时，调用条件变量的 wait() 与普通持锁等待有什么区别？',
      hint: '思考方向：谁来保证管程的互斥进入？调用 wait() 时管程锁会被怎样处理？',
      presets: [
        {
          label: '示例 A · 准确说明编译器互斥与释放管程锁',
          tag: '触发：正确',
          expected: 'correct',
          text: '管程由编译器自动保证互斥，每次只允许一个进程在其内部执行；当条件不满足调用 wait() 时，进程会释放管程锁并挂起等待，避免死锁。'
        },
        {
          label: '示例 B · 漏掉释放管程锁',
          tag: '触发：部分正确',
          expected: 'partially_correct',
          text: '管程由编译器自动保证每次只进一个进程，条件不满足就调用 wait() 挂起。'
        }
      ],
      evaluate: function (text, citation) {
        const t = text.trim();
        const hasCompiler = /(编译器.{0,10}(互斥|保证)|自动保证互斥|每次只(允许|进)一个进程)/.test(t);
        const hasRelease = /(释放.*管程锁|释放锁|交出.*锁)/.test(t);
        if (hasCompiler && hasRelease) {
          return {
            verdict: 'correct',
            support_status: 'supported',
            reason: '准确说明了编译器自动保证管程互斥，以及 wait() 挂起前会释放管程锁的关键机制。',
            error_point: '',
            correct_direction: '可继续对比管程与信号量在防错方面的易用性差异。',
            citations: [citation]
          };
        }
        if (hasCompiler || hasRelease) {
          return {
            verdict: 'partially_correct',
            support_status: 'supported',
            reason: '答出了部分机制，但关键要点不完整。',
            error_point: hasCompiler ? '遗漏了 wait() 挂起时会“释放管程锁”这一关键点' : '未说明管程的互斥是由编译器自动保证的',
            correct_direction: '补全“编译器自动保证互斥”与“wait() 释放管程锁并挂起”两项机制。',
            citations: [citation]
          };
        }
        return {
          verdict: 'incorrect',
          support_status: 'supported',
          reason: '未结合原文说明管程的互斥保障方式及 wait() 的锁释放语义。',
          error_point: '缺少管程互斥机制与条件变量释放锁的说明',
          correct_direction: '参考新导入的 u11 原文，抓住“编译器自动保证互斥”与“释放管程锁并挂起”。',
          citations: [citation]
        };
      }
    }
  };

  // 独立边界验证专项场景（L06 材料不足 & L09 证据复核拦截），不再混入正常题目题干
  const BOUNDARY_DEMOS = {
    L06: {
      code: 'L06',
      title: 'L06 · 材料不足安全拒判',
      sample_question: '请问在 Linux 内核 6.x 中，CFS 调度器红黑树节点的 vruntime 权重衰减系数具体是多少？',
      sample_answer: '按 nice 值每级约 1.25 倍权重衰减，时间片下限固定为 0.75ms。',
      result: {
        verdict: 'unanswerable',
        support_status: 'uncertain',
        reject_gate: 2,
        reject_code: 'evidence_absent',
        reason: '当前导入的操作系统第 3-4 章笔记中不包含 Linux CFS 调度器红黑树或 vruntime 系数，材料不足以支持判定，系统按规则拒判（灰色）且不虚构标准答案。',
        error_point: '',
        correct_direction: '此状态为“无法判定（灰色）”，不计为学生答错。可补充相关章节笔记后再生成练习。',
        citations: [],
        raw_intercept: 'Gate ② 检索召回最高相关性低于阈值，无匹配文本单元；拦截确定性判定，返回 unanswerable (citations: []).'
      }
    },
    L09: {
      code: 'L09',
      title: 'L09 · 引用真实但证据不支持判定（闸门④拦截）',
      sample_question: '同一进程内进行线程切换时，是否需要切换页表？',
      sample_answer: '线程切换不需要切换页表，开销低于进程切换。',
      simulated_bad_draft: '模拟初判模型给出了真实存在的引用 u01，但错误初判为“错误，线程切换必须刷新页表”。',
      result: {
        verdict: 'unanswerable',
        support_status: 'unsupported',
        reject_gate: 4,
        reject_code: 'support_uncertain',
        reason: '引用 u01 在原文中真实存在（闸门②通过），但独立证据复核（闸门④）发现原文明确写着“不需要切换页表”，与初判结论极性矛盾，已自动拦截为“无法判定（灰色）”。',
        error_point: '',
        correct_direction: '未通过证据支持性复核的批注严禁作为确定性反馈展示，原始拦截记录已保存。',
        citations: [buildCitation('u01', '因此线程切换不需要切换页表，开销显著低于进程切换。')],
        raw_intercept: 'Gate ② citation_valid=true (u01); Gate ④ evidence_verifier returned support_status="unsupported" (polarity conflict on 页表切换). Downgraded to unanswerable.'
      }
    }
  };

  // 修复：第 2 条历史记录 4 条 records 与 summary(正确2/部分1/错误1) 完全一致
  const HISTORY_SESSIONS = [
    {
      session_id: 'sess_20261101_01',
      title: '操作系统 · 死锁与同步首轮试跑',
      created_at: '2026-11-01 20:15',
      doc_hash: SOURCES[0].hash,
      graph_version: 'g-v1.2 (approved=6)',
      practice_version: 'p-v1.0 · prompt-zh-04',
      model_config: 'Qwen2.5-32B-Instruct · temp=0.1',
      coverage: '6 / 6 (100%)',
      summary: { correct: 3, partially_correct: 1, incorrect: 1, unanswerable: 1, skipped: 0 },
      records: [
        { qid: 'q01', proposition_id: 'p04', prompt: '死锁四个必要条件与充分条件辨析', answer: '只要存在互斥就会死锁。', used_hint: false, verdict: 'incorrect', support_status: 'supported', reason: '把必要条件当成了充分条件。', citations: [buildCitation('u06', '互斥是产生死锁的必要条件之一。')] },
        { qid: 'q02', proposition_id: 'p03', prompt: '生产者 P(empty) 与 P(mutex) 顺序因果链', answer: '颠倒顺序在缓冲区满时会导致生产者持锁阻塞，消费者拿不到 mutex 形成死锁。', used_hint: false, verdict: 'correct', support_status: 'supported', reason: '因果链与触发边界完整。', citations: [buildCitation('u05', '当缓冲区已满时生产者持锁阻塞，消费者因无法获取 mutex 而永远无法取出数据，从而导致死锁。')] },
        { qid: 'q03', proposition_id: 'p05', prompt: '死锁与饥饿的成因与解除对比', answer: '死锁是循环等待解不开，饥饿是优先级低但后面可能执行。', used_hint: true, verdict: 'correct', support_status: 'supported', reason: '两项对比维度清晰。', citations: [buildCitation('u07', '死锁是由于多个进程互相等待对方持有的资源而陷入永久循环等待')] },
        { qid: 'q04', proposition_id: 'p06', prompt: '不安全状态与死锁边界关系', answer: '不安全状态不一定会立刻死锁。', used_hint: false, verdict: 'partially_correct', support_status: 'supported', reason: '正确否定了必然死锁，但未补全安全状态一定无死锁的对照。', citations: [buildCitation('u09', '处于安全状态的系统一定不会发生死锁，但处于不安全状态的系统并不一定立即发生死锁')] },
        { qid: 'q05', proposition_id: 'p02', prompt: '多核处理器下关闭中断互斥边界', answer: '只能屏蔽当前核中断，挡不住其他核同时进临界区。', used_hint: false, verdict: 'correct', support_status: 'supported', reason: '跨核边界准确。', citations: [buildCitation('u03', '在多核处理器上只能屏蔽当前核心的中断，无法阻止其他核心同时进入临界区。')] },
        { qid: 'L06', proposition_id: null, prompt: 'Linux CFS 红黑树权重衰减（材料外对照）', answer: '按 nice 值指数衰减。', used_hint: false, verdict: 'unanswerable', support_status: 'uncertain', reason: '材料不足以支持判定，按规则拒判（灰色），不计为答错。', citations: [] }
      ]
    },
    {
      session_id: 'sess_20261029_00',
      title: 'M0 基线对照回放 · 4 必检目标样例',
      created_at: '2026-10-29 16:40',
      doc_hash: '6a11c3d09f0284e17b5c3a290f8d4e16c2a9b7e0541f8c3d6a2e9b0f471c5a82',
      graph_version: 'g-v1.0 (approved=4)',
      practice_version: 'p-v0.9 · prompt-zh-02',
      model_config: 'Qwen2.5-14B-Instruct · temp=0.1',
      coverage: '4 / 4 (100%)',
      summary: { correct: 2, partially_correct: 1, incorrect: 1, unanswerable: 0, skipped: 0 },
      records: [
        { qid: 'q01', proposition_id: 'p04', prompt: '死锁四个必要条件与充分条件辨析', answer: '互斥、占有并等待、非抢占、循环等待四个同时满足才死锁，单靠互斥不够。', used_hint: false, verdict: 'correct', support_status: 'supported', reason: '逻辑边界与四条件完整。', citations: [buildCitation('u06', '系统发生死锁必须同时满足四个必要条件：互斥、占有并等待、非抢占以及循环等待。')] },
        { qid: 'q02', proposition_id: 'p03', prompt: '生产者 P(empty) 与 P(mutex) 顺序', answer: '颠倒会死锁。', used_hint: false, verdict: 'partially_correct', support_status: 'supported', reason: '结论对但缺少缓冲区满与持锁阻塞机制。', citations: [buildCitation('u05', '当缓冲区已满时生产者持锁阻塞')] },
        { qid: 'q03', proposition_id: 'p05', prompt: '死锁与饥饿的成因与解除对比', answer: '饥饿就是单个进程的死锁，都需要杀死进程才能恢复。', used_hint: false, verdict: 'incorrect', support_status: 'supported', reason: '混淆了饥饿与死锁的可恢复性。', citations: [buildCitation('u07', '死锁与饥饿都表现为进程长期无法推进，但成因不同')] },
        { qid: 'q05', proposition_id: 'p02', prompt: '多核关闭中断互斥边界', answer: '关中断只能屏蔽当前核心，无法阻止其他核心同时进入临界区。', used_hint: false, verdict: 'correct', support_status: 'supported', reason: '跨核作用边界准确。', citations: [buildCitation('u03', '在多核处理器上只能屏蔽当前核心的中断，无法阻止其他核心同时进入临界区。')] }
      ]
    }
  ];

  // 严格标注为“M3 评测看板示例预演数据”，非最终实测结论
  const ABLATION_DEMO = [
    { arm: 'A · 直接模型', scope: '可完整入预算小节 (n=32)', macro_f1: '0.74', false_neg: '12.5%', reject_rate: '9.4%', oos_recall: '66.7%', support_rate: '78.2%', median_ms: '1,420 ms', note: '无检索与图谱；超长章节无法全量输入' },
    { arm: 'B · 普通检索', scope: '全章节冻结测试集 (n=80)', macro_f1: '0.81', false_neg: '8.8%', reject_rate: '13.8%', oos_recall: '83.3%', support_rate: '89.5%', median_ms: '1,890 ms', note: 'FTS5 + BGE + 必检目标清单 + 四道校验' },
    { arm: 'C · 加入图谱', scope: '全章节冻结测试集 (n=80)', macro_f1: '0.86', false_neg: '6.3%', reject_rate: '15.0%', oos_recall: '88.9%', support_rate: '94.1%', median_ms: '2,180 ms', note: '在 B 上增加 1 跳已确认关系检索（主实验组）' },
    { arm: 'C-coverage', scope: '消融：关闭目标强制覆盖', macro_f1: '0.84', false_neg: '6.8%', reject_rate: '14.5%', oos_recall: '87.0%', support_rate: '93.2%', median_ms: '2,040 ms', note: '必检目标覆盖率由 100% 降至 76.7%' },
    { arm: 'C-support', scope: '消融：关闭闸门④证据复核', macro_f1: '0.79', false_neg: '7.5%', reject_rate: '6.2%', oos_recall: '61.1%', support_rate: '79.4%', median_ms: '1,350 ms', note: '拒判更少但“引用真实却不支持判定”显著增多' }
  ];

  const TEST_CASES = [
    { id: 'L01', name: 'Markdown 摄入、建图与定位', where: 'ingest', desc: '导入新单元 u11 并抽出候选命题进入确认页与图谱' },
    { id: 'L02', name: '文本型 PDF 与失败拦截', where: 'ingest', desc: '模拟扫描件报错并记入材料表失败状态，不生成空练习' },
    { id: 'L03', name: '目标覆盖与超预算分批', where: 'practice', desc: '分母生成前冻结、支持空目标显示“未设置”与显式缺口保留' },
    { id: 'L04', name: '正确同义改写识别', where: 'practice', desc: 'Q1 示例 C 不因字面不同误判；支持主宾语绑定防反转误判' },
    { id: 'L05', name: '条件遗漏与因果颠倒', where: 'practice', desc: 'Q1/Q2/Q5 精准指出缺失项、角色反转或极性错误' },
    { id: 'L06', name: '材料不足拒判', where: 'practice', desc: '边界演示条触发材料不足拒判（灰色），不虚构标准答案' },
    { id: 'L07', name: '人工确认、编辑与二次确认', where: 'confirm', desc: '修改命题后先回落 validated，二次确认后联动练习题集' },
    { id: 'L08', name: '非法、跨单元或版本失配引用拦截', where: 'confirm', desc: '支持编辑跨单元/篡改哈希验证 Gate ② 拦截' },
    { id: 'L09', name: '引用真实但不支持判定', where: 'practice', desc: '边界演示条触发 Gate ④ 极性冲突拦截' },
    { id: 'L10', name: '提示与参考答案延迟下发契约', where: 'practice', desc: '前端模拟服务端延迟下发报文（正式版由后端隔离）' },
    { id: 'L11', name: '跳过/失败/无法判定隔离', where: 'review', desc: '复盘清单严格区分，提示草稿不引发统计错乱或异常' },
    { id: 'L12', name: '历史持久化回放与新版本隔离', where: 'history', desc: '本地存储持久化回放（0 次模型调用），保留完整判答字段' },
    { id: 'L13', name: '断网边界显式降级', where: 'history', desc: '断网禁用 API 判答与新材料抽取，本地检索与回放仍可用' },
    { id: 'L14', name: '同名消歧与别名图谱联动', where: 'confirm', desc: '合并别名同步更新图谱节点与搜索词，“临界资源 vs 临界区”防误合并' },
    { id: 'L15', name: '归属环校验与 390px 适配', where: 'confirm', desc: 'PART_OF 无环检查与移动端可滑动图谱、零横向溢出' }
  ];

  global.ECHONOTE_DATA = {
    COURSE_SPACES,
    SOURCES,
    UNITS,
    unitMap,
    buildCitation,
    CONCEPTS,
    PROPOSITIONS,
    RELATIONS,
    DISAMBIGUATION_CANDIDATES,
    QUESTION_TEMPLATES,
    BOUNDARY_DEMOS,
    getSealedReference,
    HISTORY_SESSIONS,
    ABLATION_DEMO,
    TEST_CASES
  };
})(window);
