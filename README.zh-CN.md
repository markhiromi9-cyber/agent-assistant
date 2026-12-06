# Agent 助手（Agent Assistant）

[English](README.md) | **简体中文**

在「设置 → 聊天设置」选择 Codex 或 Antigravity 模型，再单独选择推理强度。「自动」会跟随打开的客户端，两者同时打开时优先使用 Codex。[下载最新版 Windows 挂件与插件](https://github.com/markhiromi9-cyber/agent-assistant/releases/latest)

为 **Google Antigravity**（Antigravity 2.0 桌面端 / Antigravity IDE / Antigravity CLI）打造的透明悬浮桌面陪伴挂件，1:1 复刻自 [Feeesack/codex-maid-widget](https://github.com/Feeesack/codex-maid-widget)，内置两套专属高清虚拟形象（**星喵-脆皮** & **银龙女仆**，均适配专属 4 帧走路动画与配色主题）以及原生 Antigravity 插件（MCP + Lifecycle Hooks）。

<img src="assets/icons/app-128.png" width="76" alt="Agent 助手应用图标">

## 界面预览

| 640×188 悬浮艺术歌词舞台 + 12 段实时频谱 · 星喵（`v2.0.0`） | 640×188 悬浮艺术歌词舞台 + 12 段实时频谱 · 银龙女仆（`v2.0.0`） |
| --- | --- |
| [<img src="docs/screenshots/lyrics-stage.png" width="405" alt="星喵 640×188 1:1 宽幅悬浮艺术歌词气泡，支持酷狗原生 .krc 逐字扫光与 12 段 WASAPI 实时频谱">](docs/screenshots/lyrics-stage.png) | [<img src="docs/screenshots/lyrics-stage-dragon.png" width="405" alt="银龙女仆 640×188 1:1 宽幅悬浮月夜冰蓝楷体艺术歌词气泡与 12 段实时频谱">](docs/screenshots/lyrics-stage-dragon.png) |

| 桌面小助手 · 音乐与 12 段实时频谱（`v2.0.0`） | 星喵 · 实时时间与天气 | 专属扑中红点动作（`v0.10.0`） | 截图取字译 + 取色色板（`v2.0.0`） |
| --- | --- | --- | --- |
| [<img src="docs/screenshots/widget-music.png" width="195" alt="桌面小助手音乐页 12 段 WASAPI 实时音频频谱与星喵戴耳机听歌立绘">](docs/screenshots/widget-music.png) | [<img src="docs/screenshots/widget-weather.png" width="195" alt="Agent 助手时间与天气气泡">](docs/screenshots/widget-weather.png) | [<img src="docs/screenshots/widget-pounce.png" width="195" alt="扑中红点时专属前扑立绘、三段式弧线扑抓与金红冲击波">](docs/screenshots/widget-pounce.png) | [<img src="docs/screenshots/widget-ocr.png" width="195" alt="Windows 原生离线截图 OCR 取字翻译与 Ctrl+Alt+C 屏幕取色最近色板">](docs/screenshots/widget-ocr.png) |

| 银龙女仆 · 艺术字歌词（`v1.4.0`） | 效率工具 · 剪贴板管家（`v0.10.0`） | 效率工具 · 敲码节奏 KPM（`v0.10.0`） | 桌面小助手（监控 · 音乐 · 噪音 · 便签） |
| --- | --- | --- | --- |
| [<img src="docs/screenshots/widget-dragon-music.png" width="195" alt="银龙女仆戴上哥特耳罩耳机与冰蓝星穹楷体艺术字歌词气泡">](docs/screenshots/widget-dragon-music.png) | [<img src="docs/screenshots/widget-clipboard.png" width="195" alt="隐私优先剪贴板历史管家：置顶、一键回贴与自动跳过密钥">](docs/screenshots/widget-clipboard.png) | [<img src="docs/screenshots/widget-typing.png" width="195" alt="匿名敲码节奏统计：实时 KPM、12 柱律动曲线与峰值统计">](docs/screenshots/widget-typing.png) | [<img src="docs/screenshots/widget-desk.png" width="195" alt="桌面小助手：实时 CPU 内存监控、音乐切歌、白噪音与极速便签">](docs/screenshots/widget-desk.png) |

## 核心功能

- **🌍 `v2.1.0` 全语种多源歌词匹配引擎 + `🔍` 手动搜词换版本（经 Codex 对抗审查 12 项全加固）**：
  - **五源联查（网易云 + 酷狗 KRC + QQ 音乐 + LRCLIB + Lyrics.ovh）**：新增 **QQ 音乐**（同步 LRC + 原生中文翻译）与 **Lyrics.ovh** 兜底纯词；将 LRCLIB 搜索负载上限提升至 2 MiB（彻底解决《Une vie à t'aimer》等热门长曲目搜索被 512 KB 上限截断的问题），新增 `?q=` 模糊全文搜索与 Enhanced LRC `<mm:ss.xx>` 逐字时间解析。
  - **全球多语种规范化与跨语种/乱序标题识别**：覆盖法语（`à/é/ç/œ/’`）、德语（`ü/ß`）、西语、葡语、意语、俄语（`ё→е`）、阿拉伯语（元音符与字母归一）、泰语、越南语、日语（片假名/平假名）、韩语及繁简中文；智能识别游戏/番剧前缀（`Clair Obscur: Expedition 33 - Une vie à t'aimer`）、YouTube `- Topic` 官方频道、Spotify `Remastered` 版本后缀、B 站 `【作品】歌名 / 译名 字幕`、括号原名与网易云 `tns/alia` 译名别名，跨语种歌手（如 `李知恩` ↔ `IU`、`방탄소년단 (BTS)` ↔ `BTS`）精准容错。
  - **独立时长版本门禁 & 全语种翻译补全**：自动区分短剪辑版（如 `169s`）与完整原声版（`660s`），避免时间轴错配；精准识别法/德/西/葡/意/俄/阿/泰/越/印尼等非英语歌词语种，切换英文或双语模式时完整翻译并自动补全原生译文缺行。
  - **🔍 手动搜词 / 版本切换与持久化锁定（`lyrics-overrides.json`）**：在悬浮歌词舞台与歌词页均可一键点击 `🔍` 全网跨四源搜索候选（展示时长匹配高亮与 `KRC / QQ / 网易云 / LRCLIB` 来源标），单击即切并按录音键原子持久化记住，支持一键「自动」恢复默认匹配。
- **🌈 `v2.0.0` 音乐舞台与桌面全能重磅升级（经 Codex 对抗式审查全量加固）**：
  - **12 段真实音频 WASAPI FFT 实时频谱律动**：彻底修复 Windows WASAPI COM `[PreserveSig]` 互操作与 `WAVE_FORMAT_EXTENSIBLE` 格式解析，内置 `1024–8192` 点自适应 Hann 窗 Cooley-Tukey FFT（全面适配 `8–192 kHz` 采样率且严格过滤 Nyquist 以上空频段）；在 `640×188` 悬浮艺术歌词舞台底部与「桌面小助手 → 🎵 音乐」页实时呈现柔光 12 段跳动频谱条（GPU 合成 `scaleY`，自动尊重系统减少动效设置）。
  - **酷狗原生 `.krc` 毫秒级逐字歌词 + 内嵌多语翻译**：支持安全有界解密酷狗原生 `.krc` 逐字卡拉 OK（含 `krc1` 魔数校验、解压防炸弹上限、完整兼容带空行/紧凑版 `[language:]` 内嵌中译与罗马音、失败自动回退 `fmt=lrc`），命中原生逐字歌词时舞台顶部点亮 `✦` 星芒徽标！
  - **单曲级歌词时间校准微调（`-0.5 / ⏱ / +0.5`，按住 `Shift` ±2.0s）**：悬停歌词舞台（或窗内演唱气泡）即可一键提前或延后歌词，轻松适配带剧情前奏的官方 MV；校准值按录音键独立原子持久化（`lyrics-offsets.json`，200 条 LRU，带 `recordingKey + trackGeneration` 防串曲校验与 SMTC `reqId` 严格配对），暂停状态下也能即时重绘！
  - **🎬 全屏沉浸自动避让（游戏 / 电影 / 演示免打扰）**：轻量 Per-Monitor-DPI-Aware Windows 前台全屏检测（仅在同屏全屏时隐藏星喵与歌词舞台，2 次采样防抖 + 进程异常自动 fail-open 恢复），单一显隐状态机严格保留用户手动 `Ctrl+Alt+M` 隐藏意图，退出全屏立刻回到桌面。
  - **🎨 全局快捷键屏幕取色器（`Ctrl+Alt+C`）**：精确冻结当前光标所在显示器的原生分辨率画面，提供 **15×15 像素级高清放大镜**、**`Tab`/`Space` 实时切换 HEX / RGB / HSL**、**方向键 1px 微调**、单击复制并同步至「效率工具 → 📸 取字译」最近色板（支持点击色块一键复贴，与截屏 OCR 共享会话互斥锁）。
- **🎧 640×188 宽幅零闪烁独立艺术字歌词舞台 + 中繁全曲库精准同步 + 顺滑真节拍左右摆动（`v1.6.1` 稳定基座）**：
  - **1:1 宽幅零闪烁独立悬浮艺术歌词气泡框（640×188 DIP，不随挂件压缩）**：开始放歌时**自动平滑切到角色头顶的台词大气泡**（单主控自动切换状态机，暂停、停止或切回无播放时自动收起恢复原本的气泡页，再次播放自动重现）；采用请求坐标缓存与零重建 DOM 渲染，彻底根治高 DPI（125%/150%）缩放闪烁与中途打开歌单时的负锚点卡顿；支持自由拖动、`640×188` / `540×174` 一键切换 `A±` 与角色专属艺术字适配（星喵星紫霓虹 / 银龙女仆月夜冰蓝楷体）。
  - **2,500+ 权威繁简映射 + 酷狗 / 网易云 / LRCLIB 多源多假设同步引擎**：内置 2,505 对完整繁简汉字映射表，支持 YouTube 官方 MV `歌手 英文名【歌名】HD MV`（如 `薛之謙 Joker Xue【動物世界】`）、B 站 `【歌手】歌名`、歌词搬运频道 `歌手 - 歌名『歌词』`、反向 `歌名 - 歌手` 与 OST 括号清理；自动识别浏览器搬运频道名并优先匹配网易云逐字 `yrc` 与酷狗同步歌词，同时严防同名异唱误匹配！
  - **纯粹顺滑的真实节拍左右摆动 + 专属戴耳机听歌表情**：Windows WASAPI 回环 PCM 音频引擎实时计算真实 `65–180 BPM`（单调递增 PLL 零抖动、零相位回扯），搭配星喵与银龙女仆专属头戴耳机微笑听歌立绘。
- **📸 快捷键区域截图取字（Windows 原生离线 OCR）+ 极速翻译（`v0.11.0` 新增）**：
  - 按 **`Ctrl+Alt+O`**（或在「效率工具 → 📸 取字译」/ 托盘菜单触发）：冻结当前屏幕、拖动框选任意文字区域，直接调用 **Windows 10/11 原生离线 OCR（`Windows.Media.Ocr`）**（内置小字号 2 倍高清放大与中文多余空格自动清理，零模型下载、识别完即删临时截图），结果**自动复制并进入「📋 剪贴板历史管家」**！
  - 按 **`Ctrl+Alt+T`**（或在 `Ctrl+Alt+O` 拖动松手时按住 `Shift`，或在「设置 → 交互与声音」勾选自动翻译）：识别后**即刻触发免密钥极速中英互译**（自动语种检测，Google Translate + MyMemory 自动容灾切换 + 内存缓存），原文与译文同屏展示并支持一键复制。
  - 同时支持 **📋 译剪贴板**（文本直接翻译、剪贴板截图自动先 OCR 再翻译！）以及剪贴板历史每条记录右侧的 **`🌐` 一键翻译** 按钮。
- **🎯 专属流畅扑中红点动作（`v0.10.0` 重磅升级）**：
  - 为**星喵-脆皮**与**银龙女仆**双内置形象分别打造高清透明**专属前扑立绘**（`starcat-fragile-pounce.png` / `silver-dragon-maid-pounce.png`）！
  - 追到红点时自动触发**方向自适应三段式流畅扑抓编排**（蓄力后蹲 → 腾空弧线前扑 → 双爪按住冲击波），配合红点窗口爆裂光环、`🎯 扑中啦！` 提示与爪印星光粒子，扑击手感明显且丝滑。
- **📋 隐私优先剪贴板历史管家（`v0.10.0` 新增）**：
  - 全新「效率工具 → 📋 剪贴板」标签页自动收录最近 **15** 条不重复复制文本，支持 **📌 置顶**、单击**一键复制回剪贴板**、单条删除与清空未置顶。
  - **纯内存驻留不落盘、不对 MCP 暴露**，并自动识别跳过 API Key（`sk-` / `AIza` / `ghp_` / `AKIA`）、私钥与 JWT 等敏感内容。
- **⌨️ 匿名敲码节奏统计与律动（`v0.10.0` 新增）**：
  - 「效率工具 → 敲码」实时展示 15 秒滑动 **KPM（每分钟敲击数）**、12 柱律动波形条、节奏段位（`☕ 休息待机` / `⌨️ 稳步敲码` / `⚡ 手感火热` / `🔥 暴走编码`）、今日敲码总数与历史峰值 KPM；敲码时桌宠还会像 BongoCat 一样随手速轻快弹跳，暴走编码或每破 1,000 次自动欢呼奖励 `+5 XP`！
  - **严格隐私设计**：仅匿名计数按键触发脉冲整数（不安装全局键盘钩子、绝不记录任何按键名或输入字符），仅持久化每日汇总计数。
- **🔌 双端同时连接：Antigravity + 本机 Codex（`v0.9.0` 新增）**：
  - 同时读取本机 **Google Antigravity**（`~/.gemini/antigravity*`）与 **OpenAI Codex**（`~/.codex`，支持在「设置 → 常规设置」自定义 `CODEX_HOME` 路径）：实时汇总双端今日/本周/最近一轮用量，在「对话状态」页同时查看 `[AG]` 与 `[Codex]` 会话的真实上下文占比、Git 未提交文件数与压缩次数，实时感应 Codex 工作中/完工弹跳提醒，并提供**一键接入 Codex MCP**（写入 `~/.codex/config.toml`），不读取任何凭证。
- **🎵 系统音乐联动 + 音符律动 + 迷你切歌控制（`v0.9.0` 新增）**：
  - 通过 Windows 原生 SMTC 接口读取正在播放的音乐（支持网易云音乐、QQ 音乐、Spotify、Edge/Chrome 网页视频、PotPlayer 等）；
  - 放歌时角色随节拍轻轻摇摆并飘出 `♪ ♫ ♬` 音符粒子，首页时钟气泡浮现正在播放歌名角标，在「桌面小助手 → 🎵 音乐」或托盘/MCP 可直接 **⏮ 上一首 / ⏯ 播放暂停 / ⏭ 下一首**。
- **1:1 复刻桌宠交互体验**：透明悬浮、持续呼吸动效、按下/抬起分离弹跳与 5 种音效、跨屏中线自动镜像翻转、底角吸附、底角藏入只露头部（底边/侧边深度独立可调）、始终置顶、鼠标穿透、大小/不透明度实时拖动预览、简体中文 / English 双语界面。
- **双内置专属形象 + 自定义形象库（`v0.8.0` 新增）**：
  - **星喵-脆皮**：高清透明坐姿 + 专属 4 帧站立迈步动画 + 莓果星光气泡配色。
  - **银龙女仆**：高清透明托腮坐姿 + 专属 4 帧站立迈步动画（保留白银长发、龙角、哥特女仆装、小龙翼与龙尾细节）+ 冰紫星蓝气泡配色；可在系统托盘或「设置 → 外观设置 → 形象库」一键切换。
  - 支持多选导入本地 PNG / WebP / GIF / JPG 形象，重命名与删除，并自动提取主色调匹配气泡配色。
- **实时时间与天气（免 API 密钥）**：
  - 气泡首页默认展示秒级跳动时钟（`HH:MM:SS`）、日期星期与实时天气卡片。
  - 接入免费免密钥的 **Open-Meteo** 实时天气，并内置 **MET Norway (`api.met.no`) / wttr.in** 自动故障切换（直连或代理网络均可稳定读取）：矢量天气图标、当前温度（支持 `°C` / `°F` 切换）、今日温差、湿度，以及悬停体感温度与风速提示。
  - 支持自动定位与**手动指定中英文城市**（可在「设置 → 常规设置 → 时间与天气」随时修改，挂代理时也可精准获取本地天气），并自动本地缓存支持离线查看。
- **本地对话日志统计与完成提醒**：
  - 增量扫描 `~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl`，精确统计含缓存前缀的上下文占比、今日 / 本周 / 最近一轮 token 用量，并在每轮对话完成时弹跳发声（“duang!”）。
- **对话状态与 Git 检测**：
  - 自动识别当前活跃对话（优先读取 Antigravity Hook 实时状态，无 Hook 时自动回退到最新活跃日志），也支持下拉列表手动选择最近 30 条本地对话。
  - 实时显示所属项目/工作区、真实上下文占用百分比、Git 未提交文件数与压缩次数。
- **窗口跟随与内嵌**：
  - 支持 **跟随 Antigravity 桌面端** 自动启停与 **固定在 Antigravity 窗口内** 显示（随主窗口移动、最小化与恢复）。
- **🔴 逗猫激光笔 / 追鼠标玩耍（`v0.7.0` 新增）**：
  - 按 **`Ctrl+Alt+L`**、在「星喵游乐场 → 🐾 养成」点 **🔴 逗猫**、在系统托盘切换，或通过 Antigravity MCP 一键开启：鼠标光标处立即亮起透明鼠标穿透的霓虹小红点！
  - 星喵会自动切换为 **4 帧加速小跑动画** 沿屏幕底边平滑追逐红点（加速猫爪印尾迹）；若把红点举在头顶够不着，星喵会踮脚仰望提示「🔴 放低一点喵！」；把红点放低后触发**跳跃扑抓**撒花并获得 **+3 亲密度 XP**（累计命中次数持久化保存），鼠标静止 30 秒后自动收起休息。
- **🐾 桌面自主漫步模式 + 专属 4 帧走路动画（`v0.6.1` 升级）**：
  - 支持在 **设置 → 交互与声音**、系统托盘右键菜单或 Antigravity MCP 一键开启；开启漫步后星喵会从坐姿切换为**专属 4 帧站立迈步透明动画**，严格朝实际行走方向迈步并按三档速度自适应步频、飘落 `🐾` 小猫爪印，停下休息时自动切回坐姿。
  - **礼貌避让不打扰**：鼠标移到星喵或气泡上时立刻原地停步方便点击阅读，拖动后静静停留再出发，进入打盹或窗口内模式时自动暂停；支持 `悠闲散步 / 适中溜达 / 活泼小跑` 三档速度。
- **Agent 状态联动、闲置打盹、文件吞食与桌面小助手（`v0.5.0`）**：
  - **Agent 实时状态与自动打盹**：接入 Antigravity Hook，调用工具时显示「⚡ 工作中」微晃动画，完成时欢呼撒花；离开电脑 5 分钟后自动进入「💤 打盹模式」飘出 `zZz`，动鼠标即刻醒来（可在设置开关）。
  - **拖放文件投喂（安全移入回收站）**：把桌面或文件夹里不要的文件直接拖到星喵身上，星喵会张嘴吃掉并安全移入系统回收站（`shell.trashItem`，内置系统目录保护），同时获得 `+5 XP` 亲密度。
  - **「桌面小助手」3 合 1 气泡页**：
    - **💻 电脑性能监控**：实时显示 CPU 占用、内存用量与开机时长，高负载自动弹出过热/内存提醒。
    - **🎧 专注白噪音小电台**：纯 Web Audio 实时合成 **🌧️ 雨声 / 🌊 海浪 / 🔥 壁炉 / ☕ 咖啡**（零音频体积占用），切回时钟页继续后台播放并显示小角标。
    - **📝 极速待办便签**：气泡内随手记录与勾选小任务（完成一项 `+4 XP` 撒花），配合可配置的 **喝水护眼定时提醒** 与分时段问候。
- **星喵游乐场与趣味互动（`v0.4.0`）**：
  - **今日码农运势 & 决策小玩具**：每日一签（大吉～摸鱼吉、宜/忌提示、支持改运重抽），内置 **🎲 D20 骰子**、**🪙 决策硬币** 与拯救选择困难症的 **🍜 今天吃什么**。
  - **石头剪刀布猜拳**：直接在气泡里和星喵对决，记录连胜与历史战绩，触发专属俏皮反应。
  - **摸头粒子特效、连击彩蛋与亲密度养成**：轻点星喵飘出主题配色爱心/星光粒子（可在「设置 → 交互与声音」随时开关），连续轻戳触发 `3 / 8 / 15` 连击彩蛋；可**投喂小鱼干 🐟 / 猫薄荷 🌿** 提升亲密度等级（`Lv.1–Lv.99` 及专属称号，保存在本机 `~/.antigravity-maid-widget/fun-state.json`）。
  - **专注番茄钟（`25m / 15m / 5m`）**：倒计时进度条与今日番茄计数（`🍅 × N`），切回时间天气页时自动显示迷你角标，计时结束自动弹跳撒花并提醒喝水护眼。
- **原生 Antigravity 插件（MCP + Hooks + Skill）**：
  - 内置 `plugins/antigravity-maid-widget/`，包含 `plugin.json`、`mcp_config.json`、`hooks.json`（`SessionStart` / `PreInvocation` / `PostInvocation` / `Stop`）与 `SKILL.md`。
  - 提供 **`get_widget_status`**、**`control_widget`**（`show` / `hide` / `refresh` / `bounce` / `celebrate` / `feed` / `wander` / `laser` / `settings`）以及 **`play_with_maid`** 娱乐工具，可在 Antigravity 对话中直接让星喵抽签、掷骰子、选午饭、猜拳、喂小鱼干、开番茄钟、自主漫步、逗猫激光笔或撒花庆祝。
  - 本地仅监听 `127.0.0.1` 回环地址并使用每次启动随机生成的 Bearer Token（保存在 `~/.antigravity-maid-widget/control.json`）。
- **气泡自由排序与伴侣聊天**：
  - 11 页核心气泡（**时间与天气**、**桌面小助手**、**歌词演唱**、**效率工具**、**星喵游乐场**、**专注番茄钟**、**对话状态**、**今日用量**、**本周用量**、**最近一轮**、**女仆台词**）支持拖拽排序（SortableJS）、单独隐藏与星标设启动默认页；内置可选的桌宠聊天与长期记忆管理面板。

## 快速开始

需要 **Node.js 22+**。

```bash
git clone https://github.com/markhiromi9-cyber/agent-assistant.git
cd agent-assistant
npm install
npm start
```

使用演示数据预览界面：

```bash
npm run demo
```

Windows 下完成 `npm install` 后也可以直接双击 `start.cmd` 启动挂件。

### 安装原生 Antigravity 插件（推荐）

```bash
npm run install:plugin
```

（Windows 也可直接双击 `install-plugin.cmd`。）

脚本会将插件安装到 `~/.gemini/config/plugins/antigravity-maid-widget/`，安装后即可获得：
1. Antigravity 每轮回复结束时通过 `Stop` Hook 秒级通知挂件刷新并弹跳（duang!）
2. 自动同步当前活跃对话 ID 与工作区路径，精确展示上下文和 Git 未提交文件数
3. 在 Antigravity 对话中直接调用 `get_widget_status`、`control_widget` 与 `play_with_maid` MCP 工具

卸载插件：

```bash
node scripts/install-plugin.cjs --uninstall
```

## 常用操作与快捷键

| 操作 | 方式 |
| --- | --- |
| 移动位置 | 拖动角色或气泡 |
| 刷新数据 | 点击气泡或刷新按钮 |
| 翻页切换 | 点击气泡底部左右箭头 |
| 弹跳互动 | 点击角色或爱心按钮；聚焦时按 `Q` 或 `Space` |
| 打开设置 | 齿轮按钮、右键角色或系统托盘 |
| 显示 / 隐藏 | `Ctrl+Alt+M` |
| 触发弹跳 | `Ctrl+Alt+Q` |
| 切换鼠标穿透 | `Ctrl+Alt+Shift+M` |
| 开关逗猫激光笔 | `Ctrl+Alt+L` |
| 区域截图取字 (Windows 原生 OCR) | `Ctrl+Alt+O` |
| 区域截图取字并极速翻译 | `Ctrl+Alt+T` |

## 测试与打包

```bash
npm test          # 运行全部单元测试
npm run probe     # 终端查看当前本机 Antigravity 真实日志快照
npm run smoke     # 运行 Electron 界面冒烟测试
npm run icons     # 从 assets/app-icon-master.png 重新生成全部 PNG 与 .ico 图标
npm run build     # 打包 Windows x64 便携版到 release/
```

## 致谢与许可

- 本项目基于 **[Feeesack/codex-maid-widget](https://github.com/Feeesack/codex-maid-widget)**（MIT 协议）进行 1:1 Antigravity 移植与改造，代码沿用 MIT 协议，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
- 角色素材说明见 [ARTWORK_LICENSE.md](ARTWORK_LICENSE.md)。
- 社区开源项目，与 Google 无官方关联。
