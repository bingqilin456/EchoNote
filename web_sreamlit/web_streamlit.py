import streamlit as st
import requests

API_BASE = "http://127.0.0.1:8000"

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
def page_import():
    st.header("1. 导入复习材料")
    st.write("优先 Markdown，其次文本型 PDF。")
    
    uploaded_file = st.file_uploader("选择文件", type=["md", "markdown", "pdf", "txt"])
    
    if uploaded_file is not None:
        if st.button("开始解析并导入"):
            with st.spinner("甲正在切分与抽取候选..."):
                try:
                    files = {"file": (uploaded_file.name, uploaded_file.getvalue())}
                    # 注意：上传文件不要自己设 Content-Type
                    res = requests.post(f"{API_BASE}/documents/import", files=files, timeout=30)
                    res.raise_for_status()
                    data = res.json()
                    
                    st.session_state.doc_id = data["docId"]
                    
                    # 直接去拉候选
                    cand_res = requests.get(f"{API_BASE}/documents/{st.session_state.doc_id}/candidates")
                    cand_res.raise_for_status()
                    st.session_state.candidates = cand_res.json()
                    
                    st.session_state.step = "confirm"
                    st.rerun()
                except Exception as e:
                    st.error(f"导入失败：{e}")

# ================= 页面 2：确认 =================
def page_confirm():
    st.header("2. 确认本次复习重点")
    st.write("AI 给的是候选；只有你确认的，才会进入出题。")
    
    selected_ids = []
    
    for c in st.session_state.candidates:
        # 用 expander 展示每个候选
        with st.expander(f"{c['label']} ({c['evidenceType']} / {c['reviewStatus']})", expanded=True):
            st.caption(f"原文证据：{c['evidence']['quote']}")
            
            # 勾选逻辑
            is_selected = st.checkbox("设为本次重点", value=c["selected"], key=f"chk_{c['id']}")
            if is_selected:
                selected_ids.append(c["id"])
                
            # 停用逻辑（演示用，可以改成按钮）
            if st.button("停用此条", key=f"rej_{c['id']}"):
                st.warning("这里应该调用甲的 PATCH 接口，演示略过。")

    if st.button("锁定目标并生成练习", type="primary"):
        if not selected_ids:
            st.error("至少勾选一个重点")
            return
            
        with st.spinner("正在锁定目标并让乙出题..."):
            try:
                # 1. 调甲锁定
                lock_res = requests.post(
                    f"{API_BASE}/objectives/lock", 
                    json={"docId": st.session_state.doc_id, "objectiveIds": selected_ids}
                )
                lock_res.raise_for_status()
                st.session_state.locked = lock_res.json()
                
                # 2. 调乙生成
                gen_res = requests.post(
                    f"{API_BASE}/practice/generate",
                    json={
                        "docId": st.session_state.doc_id,
                        "graphVersion": st.session_state.locked["graphVersion"],
                        "objectiveIds": st.session_state.locked["objectiveIds"]
                    },
                    timeout=60 # 生成可能很慢，设长一点
                )
                gen_res.raise_for_status()
                data = gen_res.json()
                
                # 兼容返回数组或对象
                st.session_state.questions = data if isinstance(data, list) else data.get("questions", [])
                st.session_state.current_q = 0
                st.session_state.step = "practice"
                st.rerun()
            except Exception as e:
                st.error(f"生成失败：{e}")

# ================= 页面 3：练习 =================
def page_practice():
    st.header("3. 主动回忆练习")
    qs = st.session_state.questions
    if not qs:
        st.write("没有生成的题目。")
        return
        
    q = qs[st.session_state.current_q]
    st.progress((st.session_state.current_q + 1) / len(qs))
    
    st.subheader(f"题目类型：{q['type']}")
    st.info(q["stem"])
    
    # 如果这道题还没判答
    if q["questionId"] not in st.session_state.grades:
        answer = st.text_area("你的回答：", placeholder="先自己作答...")
        
        col1, col2, col3 = st.columns(3)
        with col1:
            if st.button("给点方向") and q.get("hintAvailable"):
                # 这里为了演示，直接写死，真实应调接口
                st.warning("提示：想想必要条件和充分条件的区别。")
        with col2:
            if st.button("跳过"):
                submit_answer(q["questionId"], answer="", skipped=True)
        with col3:
            if st.button("提交回答", type="primary"):
                if not answer.strip():
                    st.error("写点内容或点跳过")
                else:
                    submit_answer(q["questionId"], answer=answer, skipped=False)
                    
    else:
        # 已经判答了，展示结果
        g = st.session_state.grades[q["questionId"]]
        st.success(f"判定结果：{g['verdict']}")
        st.write(f"**理由：** {g['reason']}")
        if g.get('errorPoint'):
            st.error(f"错误点：{g['errorPoint']}")
        if g.get('citations'):
            for cite in g['citations']:
                st.info(f"原文证据：“{cite['quote']}”")
                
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
    with st.spinner("乙正在判答..."):
        try:
            res = requests.post(
                f"{API_BASE}/questions/{qid}/answer",
                json={"text": answer, "usedHint": False, "skipped": skipped},
                timeout=30
            )
            res.raise_for_status()
            st.session_state.grades[qid] = res.json()
            st.rerun()
        except Exception as e:
            st.error(f"提交失败：{e}")

def finish_practice():
    with st.spinner("生成复盘数据..."):
        try:
            # 这里假设 sessionId 就是 docId 或者随便生成一个
            sid = "s-" + st.session_state.doc_id 
            res = requests.get(f"{API_BASE}/sessions/{sid}/review")
            res.raise_for_status()
            st.session_state.review = res.json()
            st.session_state.step = "review"
            st.rerun()
        except Exception as e:
            st.error(f"复盘失败：{e}")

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
    st.bar_chart(counts)
    
    st.subheader("知识点明细")
    for item in r["items"]:
        # 根据状态显示不同颜色
        if item["state"] == "filled_correct":
            st.success(f"✅ {item['label']}")
        elif item["state"] == "filled_incorrect":
            st.error(f"❌ {item['label']}")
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