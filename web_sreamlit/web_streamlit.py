import os

import requests
import streamlit as st

API_BASE = os.environ.get("ECHONOTE_API_URL", "http://127.0.0.1:8000").rstrip("/")
VERDICTS = {
    "correct": "正确",
    "partially_correct": "部分正确",
    "incorrect": "错误",
    "unanswerable": "无法判定",
    "skipped": "已跳过",
}


def api(method, path, *, timeout=30, **kwargs):
    response = requests.request(method, f"{API_BASE}{path}", timeout=timeout, **kwargs)
    if not response.ok:
        try:
            detail = response.json().get("detail")
        except ValueError:
            detail = None
        raise ValueError(detail or f"请求失败（{response.status_code}）")
    return response.json()

# ================= 状态初始化 =================
if "step" not in st.session_state:
    st.session_state.step = "import"  # import | confirm | practice | review
if "doc_id" not in st.session_state:
    st.session_state.doc_id = None
if "candidates" not in st.session_state:
    st.session_state.candidates = []
if "locked" not in st.session_state:
    st.session_state.locked = None
if "questions" not in st.session_state:
    st.session_state.questions = []
if "current_q" not in st.session_state:
    st.session_state.current_q = 0
if "grades" not in st.session_state:
    st.session_state.grades = {}  # question_id -> 判答结果
if "review" not in st.session_state:
    st.session_state.review = None

st.set_page_config(page_title="知返 EchoNote", layout="centered")

# 侧边栏显示当前进度
with st.sidebar:
    st.title("EchoNote")
    st.write(f"当前进度：{st.session_state.step}")
    if st.button("重新开始"):
        st.session_state.clear()
        st.rerun()

# ================= 页面 1：导入 =================
def import_material(uploaded_file=None):
    with st.spinner("正在解析材料并建图…"):
        try:
            if uploaded_file is None:
                document = api("POST", "/documents/import-sample", timeout=120)
            else:
                files = {"file": (uploaded_file.name, uploaded_file.getvalue())}
                document = api("POST", "/documents/import", files=files, timeout=120)
            doc_id = document["docId"]
            st.session_state.candidates = api("GET", f"/documents/{doc_id}/candidates")
            st.session_state.doc_id = doc_id
            st.session_state.step = "confirm"
            st.rerun()
        except (ValueError, requests.RequestException) as exc:
            st.error(f"导入失败：{exc}")


def page_import():
    st.header("1. 导入复习材料")
    uploaded_file = st.file_uploader("选择文件", type=["md", "markdown", "pdf", "txt", "docx", "pptx"])
    if st.button("开始解析并导入", disabled=uploaded_file is None):
        import_material(uploaded_file)
    if st.button("导入操作系统样例", type="primary"):
        import_material()

# ================= 页面 2：确认 =================
def page_confirm():
    st.header("2. 确认本次复习重点")
    st.write("勾选要练习的知识点。每个重点都会生成一道题。")
    if not st.session_state.candidates:
        st.info("这份材料没有可出题的命题，请重新导入或使用操作系统样例。")
        return
    
    selected_ids = []
    
    for c in st.session_state.candidates:
        # 用 expander 展示每个候选
        with st.expander(f"{c['label']} ({c['evidenceType']} / {c['reviewStatus']})", expanded=True):
            st.caption(f"原文证据：{c['evidence']['quote']}")
            
            # 勾选逻辑
            is_selected = st.checkbox("设为本次重点", key=f"chk_{c['id']}")
            if is_selected:
                selected_ids.append(c["id"])
                
    if st.button("锁定目标并生成练习", type="primary"):
        if not selected_ids:
            st.error("至少勾选一个重点")
            return
            
        with st.spinner("正在确认重点并生成练习…"):
            try:
                locked = st.session_state.locked
                if locked is None or locked["objectiveIds"] != selected_ids:
                    locked = api("POST", "/objectives/lock", json={
                        "docId": st.session_state.doc_id, "objectiveIds": selected_ids,
                    })
                    st.session_state.locked = locked
                practice = api(
                    "POST", "/practice/generate", json={"sessionId": locked["sessionId"]}, timeout=120,
                )
                st.session_state.questions = practice["questions"]
                st.session_state.missing = practice["missingObjectiveIds"]
                st.session_state.current_q = 0
                st.session_state.step = "practice"
                st.rerun()
            except (ValueError, requests.RequestException) as exc:
                st.error(f"生成失败：{exc}")

# ================= 页面 3：练习 =================
def page_practice():
    st.header("3. 主动回忆练习")
    qs = st.session_state.questions
    if not qs:
        st.write("没有生成的题目。")
        return
    if st.session_state.get("missing"):
        st.warning(f"还有 {len(st.session_state.missing)} 个重点未生成有效题目。")
        if st.button("仅补出缺失题目"):
            try:
                practice = api("POST", "/practice/generate", timeout=120,
                               json={"sessionId": st.session_state.locked["sessionId"]})
                st.session_state.questions = practice["questions"]
                st.session_state.missing = practice["missingObjectiveIds"]
                st.session_state.current_q = next(
                    (i for i, item in enumerate(practice["questions"])
                     if item["questionId"] not in st.session_state.grades), 0)
                st.rerun()
            except (ValueError, requests.RequestException) as exc:
                st.error(f"补题失败：{exc}")
        
    q = qs[st.session_state.current_q]
    qid = q["questionId"]
    hint_key = f"hint_{qid}"
    st.progress((st.session_state.current_q + 1) / len(qs))
    
    st.subheader(f"题目类型：{q['type']}")
    st.caption("AI 出题" if q.get("origin") == "ai" else "本地规则出题")
    st.info(q["stem"])
    
    # 如果这道题还没判答
    if qid not in st.session_state.grades:
        answer = st.text_area("你的回答", key=f"answer_{qid}", placeholder="先自己作答", max_chars=10000)
        
        col1, col2, col3 = st.columns(3)
        with col1:
            if q["hint"] and st.button("给点方向"):
                st.session_state[hint_key] = True
        with col2:
            if st.button("跳过"):
                submit_answer(qid, answer="", skipped=True)
        with col3:
            if st.button("提交回答", type="primary"):
                if not answer.strip():
                    st.error("写点内容或点跳过")
                else:
                    submit_answer(qid, answer=answer, skipped=False)
        if st.session_state.get(hint_key):
            st.info(q["hint"])
                    
    else:
        # 已经判答了，展示结果
        g = st.session_state.grades[qid]
        if g.get("origin") == "ai":
            st.caption("AI 批注")
        st.subheader(VERDICTS["skipped" if g["skipped"] else g["verdict"]])
        st.write(g["reason"])
        for cite in g["citations"]:
            st.info(f"原文证据：“{cite['quote']}”")
            locator = cite["sourceLocator"]
            start, end = cite["charSpan"]
            with st.expander("查看原文段落"):
                st.caption(" / ".join(locator.get("heading_path", [])))
                st.caption(f"单元版本 {cite['docVersion']} · 字符区间 [{start}, {end})")
                st.text(cite["context"])
                
        # 展示参考答案（只有判答完才有）
        if g.get('referencePoints'):
            st.write("**参考要点：**")
            for rp in g['referencePoints']:
                st.write(f"- {rp}")
                
        # 控制翻页
        if st.session_state.current_q < len(qs) - 1:
            if st.button("下一题"):
                st.session_state.current_q += 1
                st.rerun()
        else:
            if st.button("查看复盘", type="primary"):
                finish_practice()

def submit_answer(qid, answer, skipped):
    with st.spinner("正在核对答案与原文…"):
        try:
            st.session_state.grades[qid] = api(
                "POST", f"/questions/{qid}/answer",
                json={"text": answer, "usedHint": st.session_state.get(f"hint_{qid}", False), "skipped": skipped},
            )
            st.rerun()
        except (ValueError, requests.RequestException) as exc:
            st.error(f"提交失败：{exc}")

def finish_practice():
    with st.spinner("生成复盘数据..."):
        try:
            sid = st.session_state.locked["sessionId"]
            st.session_state.review = api("GET", f"/sessions/{sid}/review")
            st.session_state.step = "review"
            st.rerun()
        except (ValueError, requests.RequestException) as exc:
            st.error(f"复盘失败：{exc}")

# ================= 页面 4：复盘 =================
def page_review():
    st.header("4. 本次复盘")
    r = st.session_state.review
    
    if not r:
        st.write("暂无复盘数据")
        return
        
    st.write(f"覆盖目标：{r['coveredObjectives']} / {r['totalObjectives']}")
    
    # 统计图表
    counts = r["counts"]
    st.bar_chart({"结果": [VERDICTS[key] for key in counts], "题数": list(counts.values())}, x="结果", y="题数")
    
    st.subheader("知识点明细")
    for item in r["items"]:
        # 根据状态显示不同颜色
        if item["state"] == "filled_correct":
            st.success(f"✅ {item['label']}")
        elif item["state"] == "filled_incorrect":
            st.error(f"❌ {item['label']}")
        elif item["state"] == "filled_partial":
            st.warning(f"部分正确 · {item['label']}")
        else:
            st.info(f"⏸️ {item['label']} (待复习/无法判定)")

# ================= 路由控制 =================
if st.session_state.step == "import":
    page_import()
elif st.session_state.step == "confirm":
    page_confirm()
elif st.session_state.step == "practice":
    page_practice()
elif st.session_state.step == "review":
    page_review()
