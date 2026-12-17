(() => {
  "use strict";

  const storageKey = "rho.ui.language";
  const dictionary = Object.freeze({
    "Main": "主支",
    "Branch": "分支",
    "Conversation title": "对话标题",
    "Rename conversation title": "修改对话标题",
    "Rename conversation: ": "修改对话标题：",
    "Expand branches: ": "展开子分支：",
    "Collapse branches: ": "收起子分支：",
    "Branches under: ": "子分支归属：",
    "Parent unavailable": "父对话未列出",
    "Parent closed": "父对话已关闭",
    "Close conversation: ": "关闭对话：",
    "Close conversation. Reopen it from All conversations.": "关闭此对话，可从所有对话中重新打开。",
    "Every conversation: search, usage and the trash": "所有对话：搜索、用量与回收站",
    "All conversations": "所有对话",
    "descendants": "个后代分支",
    "Double-click or F2 to rename": "双击或按 F2 修改标题",
    "Double-click to rename": "双击修改标题",
    "Hide notes": "收起笔记",
    "Location": "当前位置",
    "Project navigation": "项目导航",
    "Read": "阅读",
    "Edit": "编辑",
    "Show as": "显示方式",
    "Cite from Zotero": "从 Zotero 插入引用",
    "Zotero search results": "Zotero 检索结果",
    "Format": "格式",
    "Bold": "加粗",
    "Italic": "斜体",
    "Heading 1": "一级标题",
    "Heading 2": "二级标题",
    "Bulleted list": "项目符号列表",
    "Numbered list": "编号列表",
    "To-do": "待办事项",
    "Selected": "已选择",
    "Depth": "层级",
    "Data": "数据",
    "Code": "代码",
    "Results & figures": "结果与图表",
    "All": "全部",
    "Layout": "布局",
    "Views": "视图",
    "Sources": "资源",
    "File groups": "文件分类",
    "Hide file groups": "收起文件分类",
    "Show file groups": "展开文件分类",
    "List the data files here": "在此列出数据文件",
    "List the scripts here": "在此列出代码文件",
    "List the results here": "在此列出结果文件",
    "List the final manuscripts here": "在此列出终稿",
    "List the notes here": "在此列出笔记",
    "Read the folders again": "重新读取文件夹",
    "Filter files by type": "按文件类型筛选",
    "Depth ": "层级 ",
    "Each branch is an independent conversation. Open any node to continue it with child branches.": "每条分支都有独立对话。打开任意节点，即可继续工作并创建下一级子分支。",
    "The file changed on disk where you also edited. Your text is kept and was not saved.": "磁盘文件与当前草稿存在重叠修改。草稿已保留，请核对后再保存。",
    "Results": "结果",
    "Reports": "报告",
    "Workflows": "工作流",
    "References": "参考文献",
    "Environment": "环境",
    "Env": "环境",
    "Manuscript": "稿件",
    "Final manuscript": "终稿",
    "Choose the project file that represents the current final draft.": "选择当前终稿对应的项目文件。",
    "Select final manuscript": "选择终稿",
    "Choose a project file…": "选择一个项目文件…",
    "Reading project files…": "正在读取项目文件…",
    "Available on disk": "磁盘文件可用",
    "Missing from disk": "磁盘文件缺失",
    "Unavailable": "不可用",
    "Not selected": "未选择",
    "Shared draft not opened yet": "共享草稿尚未打开",
    "Unsaved changes in shared draft": "共享草稿有未保存的更改",
    "No unsaved changes in shared draft": "共享草稿没有未保存的更改",
    "Shared draft": "共享草稿",
    "revision ": "修订 ",
    "Shared draft v": "共享草稿 v",
    "Modified": "修改时间",
    "Refresh manuscript status": "刷新终稿状态",
    "Open in workspace": "在工作区中打开",
    "Open the editable document before inserting citations.": "请先打开可编辑文档，再插入引文。",
    "The editable document is still opening. Try inserting again.": "可编辑文档仍在打开，请再次插入。",
    "Clear selection": "清除选择",
    "Saving manuscript selection…": "正在保存终稿选择…",
    "No manuscript files found in the project folders read so far.": "当前已读取的项目文件夹中没有找到稿件文件。",
    "Choose a final manuscript above to keep it easy to find.": "请在上方选择终稿，方便随时打开。",
    "Filter manuscript": "筛选终稿",
    "Cite": "引用",
    "Close": "关闭",
    "Zotero citations": "Zotero 引用",
    "Zotero references": "Zotero 文献",
    "Close citation panel": "关闭引用面板",
    "Search Zotero library": "搜索 Zotero 文库",
    "Title, author, DOI or keyword": "标题、作者、DOI 或关键词",
    "Search": "搜索",
    "Citation style": "引文样式",
    "No citation styles": "没有引文样式",
    "Loading citation styles…": "正在加载引文样式…",
    "Selected ": "已选择 ",
    "Searching Zotero…": "正在搜索 Zotero…",
    "No matching references found.": "未找到匹配的文献。",
    "Search your local Zotero library to choose references.": "搜索本机 Zotero 文库并选择文献。",
    "Select ": "选择 ",
    "Select one or more Zotero records.": "请至少选择一条 Zotero 记录。",
    "Select a citation style.": "请选择引文样式。",
    "A shared writable document buffer is required to insert citations.": "插入引文需要可写的共享文档缓冲区。",
    "Inserted citation into the shared draft.": "已将文内引用插入共享草稿。",
    "Inserted bibliography into the shared draft.": "已将参考文献表插入共享草稿。",
    "Formatting…": "正在格式化…",
    "Insert citation": "插入文内引用",
    "Insert bibliography": "插入参考文献表",
    "Citations are inserted at the editor cursor.": "引用会插入编辑器光标处。",
    "More results": "更多结果",
    "Zotero returned no formatted citation text.": "Zotero 未返回格式化引文。",
    "Citation styles could not be loaded.": "无法加载引文样式。",
    "Zotero search could not be completed.": "Zotero 检索未能完成。",
    "The citation could not be inserted.": "引文插入失败。",
    "Sources": "\u6765\u6e90",
    "Workspaces": "\u5de5\u4f5c\u533a",
    "Rho Workspace": "Rho 工作区",
    "Rho · All projects": "Rho · 所有项目",
    "Skip to workspace": "跳转到工作区",
    "PROJECTS": "项目",
    "WORKSPACES": "工作区",
    "SOURCES": "来源",
    "CONVERSATIONS": "对话",
    "Projects": "项目",
    "Conversations": "对话",
    "Your projects": "你的项目",
    "Open or create a project": "打开或创建项目",
    "Open folder…": "打开文件夹…",
    "Open folder...": "打开文件夹…",
    "Add folder…": "添加文件夹…",
    "Add source folder": "添加来源文件夹",
    "Show file groups": "按类别浏览文件",
    "Browse files by type": "按类型浏览文件",
    "New project": "新建项目",
    "Find a project": "查找项目",
    "Find a project…": "查找项目…",
    "Settings and tools": "设置与工具",
    "Settings & tools": "设置与工具",
    "Connection & access": "连接与访问",
    "Context and access": "上下文与访问",
    "Switch project": "切换项目",
    "Conversations & Agents": "对话与智能体",
    "New conversation": "新建对话",
    "Manage Agents and all conversations": "管理智能体与所有对话",
    "Start a new Agent conversation": "开始新的智能体对话",
    "Connected": "已连接",
    "Disconnected": "未连接",
    "Local processes": "本地进程",
    "Appearance": "外观",
    "APPEARANCE": "外观",
    "Color mode": "颜色模式",
    "Theme palette": "主题配色",
    "System": "跟随系统",
    "Light": "浅色",
    "Dark": "深色",
    "Sage": "鼠尾草绿",
    "Warm Paper": "暖纸",
    "Graphite": "石墨灰",
    "Obsidian": "黑曜石",
    "Botanical studio green": "植物工作室绿",
    "Parchment & warm umber": "羊皮纸与暖棕色",
    "Neutral slate & cobalt": "中性石板灰与钴蓝",
    "High-contrast ink & indigo": "高对比墨色与靛蓝",
    "Sage — Botanical studio green": "鼠尾草绿 — 植物风格的工作室绿",
    "Warm Paper — Parchment & warm umber": "暖纸 — 羊皮纸与暖棕色",
    "Graphite — Neutral slate & cobalt": "石墨灰 — 中性石板灰与钴蓝",
    "Obsidian — High-contrast ink & indigo": "黑曜石 — 高对比墨色与靛蓝",
    "Project settings": "项目设置",
    "Plugins": "插件",
    "Built-in Rho Skills": "Rho 内置技能",
    "Export capture": "导出捕获内容",
    "EXPORT CAPTURE": "导出捕获内容",
    "Snapshot (PNG)": "截图 (PNG)",
    "Clean stage (PNG)": "纯净画布 (PNG)",
    "Replay GIF": "回放 GIF",
    "Replay MP4": "回放 MP4",
    "Hide navigation": "隐藏导航栏",
    "Close navigation": "关闭导航栏",
    "Open navigation": "打开导航栏",
    "Hide the Agent panel": "隐藏智能体面板",
    "Hide the project notes": "隐藏项目笔记",
    "Show the project notes": "显示项目笔记",
    "Agent panel": "智能体面板",
    "Agent": "智能体",
    "Ask Agent": "询问智能体",
    "Talk to the Agent beside this page": "在此页面旁与智能体对话",
    "Open Workspace": "打开工作区",
    "Workspace": "工作区",
    "New workspace": "新建工作区",
    "Create a new workspace": "创建新工作区",
    "Switch to your editable Workspace": "切换到可编辑工作区",
    "All projects": "所有项目",
    "All projects & open folder…": "所有项目与打开文件夹…",
    "Project files": "项目文件",
    "Project notes": "项目笔记",
    "Project places": "项目运行位置",
    "Overview": "概览",
    "Studio": "工作台",
    "Graph": "图谱",
    "Research": "研究",
    "Nothing to show yet": "暂无可显示内容",
    "This conversation has not read or made any project files.": "此对话尚未读取或生成项目文件。",
    "Files": "文件",
    "Research work tree": "研究工作树",
    "conversations": "个对话",
    "Inherited context ·": "继承上下文 ·",
    "Inherited context preview ·": "继承上下文预览 ·",
    "Snapshot from": "快照来源",
    "at message": "消息",
    ". This conversation and its Agent session are independent; project files and live notebooks remain shared.": "。此对话及其智能体会话独立运行；项目文件和活动笔记本仍为共享。",
    "Create child conversation": "创建子对话",
    "A new parent snapshot is ready for this branch’s next message. Earlier turns keep their original context.": "新的父级上下文快照已就绪，将用于此分支后续消息。此前消息仍使用原有上下文。",
    "Branch history could not be read.": "分支历史读取失败。",
    "Changes requested from the child conversation.": "已要求子对话修改结果。",
    "Context sync was not confirmed. Retry the same sync.": "同步尚未确认。请重试同一次同步。",
    "The child conversation was not confirmed. Retry the same branch request.": "子对话创建尚未确认。请重试同一次分支请求。",
    "Result accepted. It will be included in the next parent message while its source and files stay current.": "结果已接纳；在来源消息和文件保持有效期间，它会纳入父对话下一条消息。",
    "The parent has no settled message to synchronize.": "父对话尚无可同步的已结束消息。",
    "The result was not confirmed. Retry the same handoff.": "结果交接尚未确认。请重试同一次提交。",
    "The review was not confirmed. Retry the same review.": "审阅尚未确认。请重试同一次审阅。",
    "Parent inbox": "父级收件箱",
    " conversations": " 个对话",
    "Parent conversation": "父对话",
    "Inherited context": "继承的上下文",
    "Refresh research work tree and file versions": "刷新研究工作树和文件版本",
    "Parent updated · your current snapshot stays fixed until you sync it.": "父对话已有更新 · 当前快照保持不变，直到你同步。",
    "Sync latest parent context": "同步父对话最新上下文",
    "Syncing…": "正在同步…",
    "Creating…": "正在创建…",
    "Submitting…": "正在提交…",
    "Source message": "来源消息",
    "Create a child conversation": "创建子对话",
    "Branch goal": "分支目标",
    "Current": "当前对话",
    "Root conversation": "根对话",
    "Child of ": "子对话，父级：",
    "messages": "条消息",
    "completed": "已完成",
    "failed": "失败",
    "stopped": "已停止",
    "unknown": "结果未知",
    "idle": "空闲",
    "running": "运行中",
    "Inherited context preview": "继承上下文预览",
    "Starts a separate conversation with a frozen context snapshot. The child can create its own children. Rho creates an output folder; project files and live notebooks remain shared.": "这会基于固定的上下文快照创建独立对话，子对话也可以继续派生。Rho 会创建输出文件夹；项目文件和活动笔记本仍为共享。",
    "A completed conversation message will appear here as a branch point.": "对话消息完成后，可在此选择分支起点。",
    "This conversation and its Agent session are independent; project files and live notebooks remain shared.": "此对话及其智能体会话独立运行；项目文件和活动笔记本仍为共享。",
    "Parent conversation is no longer listed. This branch keeps its inherited snapshot.": "父对话已不在列表中。此分支仍保留继承快照。",
    "Return a result to the parent": "向父对话交回结果",
    "Result summary": "结果摘要",
    "Result file paths": "结果文件路径",
    "Optional project-relative paths are recorded with SHA-256 hashes. The parent reviews each result before the next parent message can use it.": "可填写项目内相对路径，Rho 会记录 SHA-256 哈希。父对话审阅后，后续消息才能使用这些结果。",
    "Submit result to parent": "提交结果给父对话",
    "The result is in the parent inbox. It has not started a parent Agent turn.": "结果已进入父级收件箱，尚未启动父对话智能体。",
    "Returned results": "已交回的结果",
    "Stale": "已过期",
    "pending": "待审阅",
    "accepted": "已接纳",
    "needs-changes": "需修改",
    "Source": "来源",
    "current": "当前",
    "changed": "已变化",
    "missing": "已缺失",
    "unreadable": "无法读取",
    "Child has newer messages": "子对话有更新消息",
    "Review note": "审阅意见",
    "Accept result": "接纳结果",
    "Request changes": "要求修改",
    "Reviewing…": "正在审阅…",
    "Source message or file changed. Ask the child to submit an updated result.": "来源消息或文件已变化。请子对话更新并重新提交结果。",
    "The source message or one of its files changed. Request an updated result.": "来源消息或其文件已变化，请要求子对话重新提交。",
    "Choose a settled source message and write a result summary.": "请选择已完成的来源消息并填写结果摘要。",
    "Choose a settled source message and describe the branch goal.": "请选择已完成的来源消息并填写分支目标。",
    "Add a review note before requesting changes.": "要求修改前请填写审阅意见。",
    "For example: independently reproduce the primary model and check its assumptions": "例如：独立复现主要模型并核查其假设",
    "Summarize the finding, files created, checks performed, and remaining uncertainty.": "概述研究发现、生成的文件、完成的检查及仍存疑之处。",
    "Explain what to revise or verify": "说明需要修改或核查的内容",
    "Branch output folder": "分支输出文件夹",
    "Branch context synced": "已同步分支上下文",
    "A result handoff keeps the source message and each listed file version": "成果交接会保留来源消息和各文件版本",
    "No conversations yet": "还没有对话",
    "Variables": "变量",
    "No live session": "当前没有活动会话",
    "Show them in the workspace": "在工作区中查看",
    "Open full table": "打开完整表格",
    "Open Files in workspace": "打开工作区文件",
    "Worked": "已完成",
    "Agent finished this reply.": "智能体已完成本次回复。",
    "Message Claude Code": "给 Claude Code 发消息",
    "Default model": "默认模型",
    "Session details": "会话详情",
    "Close Agent": "关闭智能体",
    "Recent conversations": "最近对话",
    "Explore in ": "在 ",
    "Stick ": "添加便签 ",
    "Views": "视图",
    "Notes": "笔记",
    "Activity": "动态",
    "Answered": "已回答",
    "Replay": "回放",
    "Columns": "列",
    "Compact": "紧凑",
    "Cozy": "宽松",
    "Data flow": "数据流",
    "Stick note": "添加便签",
    "Fit": "适应窗口",
    "Actual size": "实际大小",
    "Run": "运行",
    "Run a command in": "运行命令，项目：",
    "Run a command in ": "运行命令，项目：",
    "Explore in": "在",
    "Stick": "添加便签",
    "List the values here": "列出此处的值",
    "Show or hide step-by-step replay timeline": "显示或隐藏逐步回放时间线",
    "Find, pin, show or hide columns": "查找、固定、显示或隐藏列",
    "Row spacing: Compact (click for Cozy)": "行间距：紧凑（点击切换为宽松）",
    "Click or drag a spot on the image to stick a note": "单击或拖动图像位置以添加便签",
    "Show how this script's values are made, read from its code": "查看脚本中数值的来源",
    "Notes panel": "笔记面板",
    "Notebook": "笔记本",
    "Open Notebook, Terminal, Plots, Variables or a file in Studio": "在 Studio 中打开笔记本、终端、图表、变量或文件",
    "Open a view in Studio": "在 Studio 中打开视图",
    "Open in Studio": "在 Studio 中打开",
    "Open view": "打开视图",
    "Open views, files, conversations and commands.": "打开视图、文件、对话和命令。",
    "Close view": "关闭视图",
    "Close context": "关闭上下文",
    "Close guide": "关闭指南",
    "Close skill": "关闭技能",
    "Close this shell and start a fresh one": "关闭此终端并新建一个",
    "New terminal": "新建终端",
    "Start a new shell": "启动新终端",
    "Open another terminal tab": "打开另一个终端标签页",
    "Terminal": "终端",
    "Terminal input": "终端输入",
    "Console": "控制台",
    "Commands · Type a command": "命令 · 输入命令",
    "Commands": "命令",
    "Commands show in a conversation's Studio.": "命令会显示在对话的 Studio 中。",
    "Managed runs": "托管运行",
    "Runs code": "运行代码",
    "Run again": "再次运行",
    "Running…": "运行中…",
    "Starting…": "正在启动…",
    "Stopping…": "正在停止…",
    "Installing…": "正在安装…",
    "Creating project…": "正在创建项目…",
    "Opening project…": "正在打开项目…",
    "Opening workspace…": "正在打开工作区…",
    "Opening the Notebook…": "正在打开笔记本…",
    "Opening the Console…": "正在打开控制台…",
    "Opening file…": "正在打开文件…",
    "Opening Rho Skills…": "正在打开 Rho 技能…",
    "Opening plugin…": "正在打开插件…",
    "Opening review…": "正在打开审阅…",
    "Open folder…": "打开文件夹…",
    "Open plugin": "打开插件",
    "Install plugin": "安装插件",
    "Update plugin": "更新插件",
    "Disable plugin": "停用插件",
    "Enable plugin": "启用插件",
    "Remove plugin": "移除插件",
    "Third-party plugins": "第三方插件",
    "Plugin markets": "插件市场",
    "Remote plugin markets": "远程插件市场",
    "Refresh plugins": "刷新插件",
    "Reload plugin view": "重新加载插件视图",
    "Reload list": "重新加载列表",
    "Market added. Search its plugins above.": "已添加插件市场。请在上方搜索插件。",
    "Market refreshed.": "插件市场已刷新。",
    "Market removed. Installed plugins are kept.": "已移除插件市场，已安装的插件会保留。",
    "No third-party plugin is installed in this Rho.": "此 Rho 中尚未安装第三方插件。",
    "No plugins in your markets match “": "插件市场中没有匹配项：“",
    "No installed third-party plugins match “": "没有匹配的已安装第三方插件：“",
    "Search & commands · ": "搜索与命令 · ",
    "Jump to a file, view, conversation or command…": "跳转到文件、视图、对话或命令…",
    "Search": "搜索",
    "Filter": "筛选",
    "Filter files by type": "按类型筛选文件",
    "Find a file": "查找文件",
    "Find a file by name": "按名称查找文件",
    "Hide hidden files": "隐藏隐藏文件",
    "Show hidden files": "显示隐藏文件",
    "Only hidden files": "仅显示隐藏文件",
    "Only its first line was recorded, so it cannot run again from here.": "这里只记录了第一行，因此无法从此处重新运行。",
    "Read-only replay and files for this Agent conversation": "此智能体对话的只读回放与文件",
    "Earlier answer": "上一条回答",
    "Newer answer": "下一条回答",
    "LATEST ANSWER": "最新回答",
    "Answer": "回答",
    "Conversation": "对话",
    "Show conversation": "显示对话",
    "Your question": "你的问题",
    "A message": "一条消息",
    "Ask": "提问",
    "Create project": "创建项目",
    "Project folder": "项目文件夹",
    "Project name": "项目名称",
    "Folder placement": "文件夹位置",
    "Managed workspace": "托管工作区",
    "Source folders": "源文件夹",
    "Additional source folders": "其他源文件夹",
    "Attached source folders:": "已附加的源文件夹：",
    "Choose folder…": "选择文件夹…",
    "Change folder…": "更改文件夹…",
    "Add folder…": "添加文件夹…",
    "Choose where this project and its results are saved": "选择此项目及其结果的保存位置",
    "Use this folder directly": "直接使用此文件夹",
    "No folder chosen": "尚未选择文件夹",
    "Choose a project folder to continue.": "请选择项目文件夹以继续。",
    "Name the project to continue.": "请为项目命名以继续。",
    "No projects yet": "还没有项目",
    "No projects match “": "没有匹配的项目：“",
    "A project gathers the folders you work in.": "项目会汇集你使用的文件夹。",
    "Open ": "打开 ",
    "Remove from Rho": "从 Rho 移除",
    "Remove from Rho · its folder stays as it is": "从 Rho 移除 · 文件夹及其内容会保留",
    "Remove ": "移除 ",
    "Cancel": "取消",
    "Close": "关闭",
    "Back": "返回",
    "Refresh": "刷新",
    "Save": "保存",
    "Create": "创建",
    "Rename": "重命名",
    "Replace with ": "替换为 ",
    "Show files": "显示文件",
    "Show the commands instead": "改为显示命令",
    "The commands the Agent ran, by message, and single commands of your own": "按消息查看智能体运行的命令，以及你自己执行的单条命令",
    "Live R and Python sessions you share with the Agent": "与你和智能体共享的实时 R 与 Python 会话",
    "MCP tools": "MCP 工具",
    "MCP operations ": "MCP 操作 ",
    "Connection": "连接状态",
    "Connecting": "正在连接",
    "External Agents": "外部智能体",
    "External Agents: ": "外部智能体：",
    "Recent operations": "最近的操作",
    "Recent operations ": "最近的操作 ",
    "Read work digest": "读取工作摘要",
    "Connected external Agents": "已连接的外部智能体",
    "This tab": "当前标签页",
    "Manage local processes": "管理本地进程",
    "Copy connect prompt": "复制连接提示词",
    "Manage Agents": "管理智能体",
    "Open Graph": "打开工作图谱",
    "Show all ": "显示全部 ",
    "Show all": "显示全部",
    "This machine": "此计算机",
    "Opened ": "打开于 ",
    "Full local access · no link": "完整本地访问 · 未建立连接",
    "Up to date": "已是最新",
    "Synced ": "同步于 ",
    "Last read ": "上次读取于 ",
    "Reading never starts work.": "读取操作不会启动任务。",
    "Nothing has been read yet. Reading never starts work.": "尚未读取内容。读取操作不会启动任务。",
    "1 connected": "1 个已连接",
    "2m ago": "2 分钟前",
    "3m ago": "3 分钟前",
    "4m ago": "4 分钟前",
    "5m ago": "5 分钟前",
    "Available to this tab": "对此标签页可用",
    "Not granted to this tab": "尚未授权此标签页",
    "The real ": "实际的 ",
    "From your markets": "来自你的插件市场",
    "Installation source": "安装来源",
    "Package source": "包来源",
    "Package identity": "包身份",
    "Package digest ": "包摘要 ",
    "Requirements and provenance": "依赖与来源",
    "Verification command": "验证命令",
    "Read skill": "读取技能",
    "Skills": "技能",
    "Instructions an Agent reads before using it": "智能体使用前读取的说明",
    "The description is retained; this Skill is not exposed to this tab.": "说明已保留；此技能未向此标签页开放。",
    "No Skill is declared.": "尚未声明技能。",
    "No view": "没有视图",
    "No view is declared.": "尚未声明视图。",
    "Open views, files, conversations and commands.": "打开视图、文件、对话和命令。",
    "Try again": "重试",
    "Outcome unknown": "结果未知",
    "Not recorded": "未记录",
    "Files found": "找到的文件",
    "Nothing open in this workspace yet": "此工作区中尚未打开任何内容",
    "This workspace is empty": "此工作区为空",
    "This project has no CSV table or registered table yet.": "此项目尚无 CSV 表或已注册表格。",
    "This project has no HTML page yet.": "此项目尚无 HTML 页面。",
    "This project has no Markdown file yet.": "此项目尚无 Markdown 文件。",
    "This project has no code or text file yet.": "此项目尚无代码或文本文件。",
    "This project has no figure yet.": "此项目尚无图表。",
    "A shell in the project folder, which you and the Agent can both use": "位于项目文件夹中的终端，你和智能体都可以使用",
    "Use this machine": "使用此计算机",
    "This tab now uses this machine.": "此标签页现已使用此计算机。",
    "Restart shell": "重启终端",
    "The shell ended.": "终端已结束。",
    "The terminal could not be reached.": "无法连接到终端。",
    "The terminal was closed, or Rho was started again since.": "终端已关闭，或 Rho 已重新启动。",
    "No output was reported.": "没有输出。",
    "Try again": "重试",
    "Back to projects": "返回项目列表",
    "Back to project": "返回项目",
    "Clear search": "清除搜索",
    "Open a view in Studio": "在 Studio 中打开视图",
    "Open Workspace": "打开工作区"
  });

  const originalText = new WeakMap();
  const originalAttributes = new WeakMap();
  const textContexts = "button,summary,[role='button'],[role='menu'],[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio'],[role='listbox'],[role='option'],[role='tab'],[role='tablist'],[role='group'],[role='dialog'],[role='alertdialog'],[role='heading'],[role='status'],[role='region'],[role='navigation'],[aria-label='Project navigation'],[aria-label='Project'],[aria-live],#project-context,nav,aside,header,h1,h2,h3,h4,label,.navigation,.nav-tools-label,.section-label,.studio-mode-badge,.steps-title,.branch-message,.branch-tree-row span,.branch-tree-row small,.branch-handoff-card p,.branch-handoff-card small,.branch-handoff-card li,.branch-handoff-card blockquote,.branch-parent>span,.branch-sync p,.branch-form>p,.branch-context p,.studio-empty";
  let language = "en";
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "zh-CN" || saved === "en") language = saved;
  } catch {}

  function translated(value) {
    if (language !== "zh-CN") return value;
    const translatePart = part => {
      if (Object.prototype.hasOwnProperty.call(dictionary, part)) return dictionary[part];
      const allConversations = part.match(/^All (\d+)(?: conversations)?$/);
      if (allConversations) return `所有对话 ${allConversations[1]}`;
      const closeWorkspace = part.match(/^Close (.+)\. Its files, sessions and conversations stay\.$/);
      if (closeWorkspace) return `关闭 ${translatePart(closeWorkspace[1])}，文件、会话和对话将保留。`;
      const viewGroup = part.match(/^Views (\d+) of (\d+)$/);
      if (viewGroup) return `视图 ${viewGroup[1]} / ${viewGroup[2]}`;
      const viewAction = part.match(/^(Add a view to|Split or arrange|Maximize) (Views(?: \d+ of \d+)?)$/);
      if (viewAction) return `${{ 'Add a view to': '添加视图到', 'Split or arrange': '拆分或排列', Maximize: '最大化' }[viewAction[1]]} ${translatePart(viewAction[2])}`;
      const popOut = part.match(/^Pop out (.+) to new window$/);
      if (popOut) return `在新窗口打开 ${translatePart(popOut[1])}`;
      const lastRead = part.match(/^Last read (\d{1,2}:\d{2}:\d{2})\. Reading never starts work\.$/);
      if (lastRead) return `上次读取于 ${lastRead[1]}。读取操作不会启动任务。`;
      const externalAgents = part.match(/^External Agents: (.+) \(connected\)$/);
      if (externalAgents) return `外部智能体：${externalAgents[1]}（已连接）`;
      const runCommand = part.match(/^Run a command in (.+)$/);
      if (runCommand) return `在 ${runCommand[1]} 中运行命令`;
      const prefix = Object.keys(dictionary).find(key => key.endsWith(" ") && part.startsWith(key));
      if (prefix) return `${dictionary[prefix]}${part.slice(prefix.length)}`;
      const minutes = part.match(/^(\d+)m ago$/);
      if (minutes) return `${minutes[1]} 分钟前`;
      const hours = part.match(/^(\d+)h ago$/);
      if (hours) return `${hours[1]} 小时前`;
      return part;
    };
    if (value.includes("\n")) return value.split("\n").map(translated).join("\n");
    const direct = translatePart(value);
    return direct === value && value.includes(" · ")
      ? value.split(" · ").map(translatePart).join(" · ")
      : direct;
  }

  function applyText(node) {
    const parent = node.parentElement;
    const text = node.nodeValue ?? "";
    const isSidebarSectionLabel = ["SOURCES", "Sources", "WORKSPACES", "Workspaces"].includes(text.trim());
    if (!parent || (!parent.closest(textContexts) && !isSidebarSectionLabel) || parent.closest("script,style,textarea,input,[contenteditable='true'],[translate='no'],#rho-language-control")) return;
    let record = originalText.get(node);
    if (!record) {
      record = { original: text, applied: text };
      originalText.set(node, record);
    } else if (text !== record.applied) {
      record.original = text;
    }
    const match = record.original.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match) return;
    const next = `${match[1]}${translated(match[2])}${match[3]}`;
    if (next !== text) node.nodeValue = next;
    record.applied = next;
  }

  function applyAttributes(element) {
    for (const name of ["aria-label", "title", "placeholder"]) {
      if (!element.hasAttribute(name)) continue;
      const value = element.getAttribute(name) ?? "";
      let records = originalAttributes.get(element);
      if (!records) {
        records = new Map();
        originalAttributes.set(element, records);
      }
      let record = records.get(name);
      if (!record) {
        record = { original: value, applied: value };
        records.set(name, record);
      } else if (value !== record.applied) {
        record.original = value;
      }
      const next = translated(record.original);
      if (next !== value) element.setAttribute(name, next);
      record.applied = next;
    }
  }

  function applyTree(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      applyText(node);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches("script,style,textarea,input,[contenteditable='true'],[translate='no']")) {
        if (node.matches("textarea,input")) applyAttributes(node);
        return;
      }
      applyAttributes(node);
    }
    for (const child of node.childNodes) applyTree(child);
  }

  function setLanguage(next) {
    language = next === "zh-CN" ? "zh-CN" : "en";
    try { localStorage.setItem(storageKey, language); } catch {}
    document.documentElement.lang = language;
    document.title = translated("Rho Workspace");
    const root = document.body || document.documentElement;
    if (root) applyTree(root);
    updateButtons();
  }

  function updateButtons() {
    const control = document.getElementById("rho-language-control");
    const shadow = control?.shadowRoot;
    if (!shadow) return;
    for (const button of shadow.querySelectorAll("button[data-rho-language]")) {
      button.setAttribute("aria-pressed", String(button.dataset.rhoLanguage === language));
    }
  }

  function ensureLanguageControl() {
    const theme = document.querySelector(".nav-tools-pop .theme-panel");
    if (!theme || document.getElementById("rho-language-control")) return;
    const separator = document.createElement("div");
    separator.className = "nav-tools-sep";
    separator.setAttribute("role", "separator");
    const host = document.createElement("div");
    host.id = "rho-language-control";
    host.style.display = "block";
    theme.insertAdjacentElement("afterend", separator);
    separator.insertAdjacentElement("afterend", host);
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { display:block; color:inherit; font:inherit; }
        .panel { padding:9px 12px 12px; }
        .label { margin:0 0 8px; color:inherit; opacity:.72; font:600 11px/1.3 system-ui,sans-serif; letter-spacing:.06em; }
        .choices { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
        button { min-height:32px; padding:5px 10px; border:1px solid rgba(100,116,139,.32); border-radius:7px; background:transparent; color:inherit; font:500 12px/1.2 system-ui,sans-serif; cursor:pointer; }
        button:hover { background:rgba(100,116,139,.12); }
        button[aria-pressed='true'] { border-color:#1e6b52; background:#1e6b52; color:white; }
        button:focus-visible { outline:2px solid #398b72; outline-offset:2px; }
      </style>
      <section class="panel" role="group" aria-label="Language / 语言">
        <div class="label">Language / 语言</div>
        <div class="choices">
          <button type="button" data-rho-language="en" aria-pressed="false">English</button>
          <button type="button" data-rho-language="zh-CN" aria-pressed="false">简体中文</button>
        </div>
      </section>`;
    for (const button of shadow.querySelectorAll("button[data-rho-language]")) {
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        setLanguage(button.dataset.rhoLanguage);
      });
    }
    updateButtons();
  }

  function start() {
    const root = document.body || document.documentElement;
    document.documentElement.lang = language;
    document.title = translated("Rho Workspace");
    applyTree(root);
    ensureLanguageControl();
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "characterData") applyText(record.target);
        else if (record.type === "attributes") applyAttributes(record.target);
        else for (const node of record.addedNodes) applyTree(node);
      }
      ensureLanguageControl();
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-label", "title", "placeholder"]
    });
    document.addEventListener("click", event => {
      const target = event.target;
      if (target instanceof Element && target.closest(".nav-tools-trigger")) {
        requestAnimationFrame(ensureLanguageControl);
      }
    }, true);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
