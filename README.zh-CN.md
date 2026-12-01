# Antigravity 女仆桌面挂件（Antigravity Maid Widget）

[English](README.md) | **简体中文**

为 **Google Antigravity**（Antigravity 2.0 桌面端 / Antigravity IDE / Antigravity CLI）打造的透明悬浮桌面陪伴挂件，1:1 复刻自 [Feeesack/codex-maid-widget](https://github.com/Feeesack/codex-maid-widget)，并定制了全新的**星喵女仆**虚拟形象与原生 Antigravity 插件（MCP + Lifecycle Hooks）。

<img src="assets/icons/app-128.png" width="76" alt="Antigravity 女仆应用图标">

## 界面预览

| 5 小时滑动窗口与星喵女仆 | 女仆台词气泡 | 设置与星喵形象库 |
| --- | --- | --- |
| [<img src="docs/screenshots/widget-quota.png" width="240" alt="星喵女仆额度气泡">](docs/screenshots/widget-quota.png) | [<img src="docs/screenshots/widget-phrase.png" width="240" alt="星喵女仆台词气泡">](docs/screenshots/widget-phrase.png) | [<img src="docs/screenshots/settings-appearance.png" width="260" alt="外观与形象库设置页">](docs/screenshots/settings-appearance.png) |

## 核心功能

- **1:1 复刻桌宠交互体验**：透明悬浮、持续呼吸动效、按下/抬起分离弹跳与 5 种音效、跨屏中线自动镜像翻转、底角吸附、底角藏入只露头部（底边/侧边深度独立可调）、始终置顶、鼠标穿透、大小/不透明度实时拖动预览、简体中文 / English 双语界面。
- **专属「星喵-脆皮」形象 + 自定义形象库**：
  - 内置专属去背透明底 **星喵-脆皮** 形象与配套圆角应用图标、莓果星光气泡配色。
  - 支持多选导入本地 PNG / WebP / GIF / JPG 形象，重命名与删除，并自动提取主色调匹配气泡配色。
- **全天候精准额度引擎（官方 `agy statusLine` 实时同步 + 自学习连续追踪）**：
  - 在设置页一键开启（或运行 `npm run install:statusline` / 双击 `install-statusline.cmd`），即可接入 Antigravity CLI（`agy`）官方 `statusLine` JSON 钩子（保留原有 CLI 状态栏，自动修复 Windows 引号与旧版 `agentMode` 配置），直接同步 100% 真实的 Gemini 与 Claude/GPT（`3p`）5 小时 / 周剩余比例与精确重置倒计时。
  - **关闭 `agy` 后依然精准**：结合官方快照历史（`quota-history.json`）与窗口内本地对话日志自动学习你账号的真实 5h / 周配额容量，关闭 `agy` 后在 Antigravity 2.0 桌面端继续对话也能实时平滑扣减，并在 5 小时 / 每周倒计时归零后自动滚动进入新周期。
  - 增量扫描 `~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl`，精确统计含缓存前缀的上下文占比、今日 / 本周 / 最近一轮 token 用量，并在每轮对话完成时弹跳发声（“duang”）。
- **对话状态与 Git 检测**：
  - 自动识别当前活跃对话（优先读取 Antigravity Hook 实时状态，无 Hook 时自动回退到最新活跃日志），也支持下拉列表手动选择最近 30 条本地对话。
  - 实时显示所属项目/工作区、真实上下文占用百分比（`input_tokens / 模型上下文窗口`）、Git 未提交文件数与压缩次数。
- **窗口跟随与内嵌**：
  - 支持 **跟随 Antigravity 桌面端** 自动启停与 **固定在 Antigravity 窗口内** 显示（随主窗口移动、最小化与恢复）。
- **原生 Antigravity 插件（MCP + Hooks + Skill）**：
  - 内置 `plugins/antigravity-maid-widget/`，包含 `plugin.json`、`mcp_config.json`、`hooks.json`（`SessionStart` / `PreInvocation` / `PostInvocation` / `Stop`）与 `SKILL.md`。
  - 本地仅监听 `127.0.0.1` 回环地址并使用每次启动随机生成的 Bearer Token（保存在 `~/.antigravity-maid-widget/control.json`）。
- **气泡自由排序与伴侣聊天**：
  - 8 页气泡支持拖拽排序（SortableJS）、单独隐藏与星标设启动默认页；内置 7 页桌宠聊天与长期记忆管理面板。

## 快速开始

需要 **Node.js 22+**。

```bash
git clone https://github.com/markhiromi9-cyber/antigravity-maid-widget.git
cd antigravity-maid-widget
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
3. 在 Antigravity 对话中直接调用 `get_widget_status` 与 `control_widget` MCP 工具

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
