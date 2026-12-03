(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MaidI18n = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  let locale = 'zh-CN';
  const dictionary = Object.create(null);
  const defaultPhrases = Object.freeze([
    '脆皮已上线，但写代码还是要全力以赴喵～',
    '星喵帮你盯着 Antigravity 呢，跑完就 duang 你！',
    '写累了记得喝水，本喵的创可贴可不分你哦。',
    '今日职业：Accept 按钮首席质检员。',
    '说好让 Agent 干活，怎么我成监工了喵……',
    '以前缺 token，现在缺觉，先去拉伸一下吧！',
    '上下文太长记得 /compact，别把猫脑塞满啦。',
    '下班啦。Antigravity 没跑完，明天再说！',
    '嘘，Gemini 写完这页代码的事，先别告诉老板。',
    '还不睡？睡前还得给 Antigravity 留作业是吧。',
  ]);
  function normalizeLocale(value) {
    return typeof value === 'string' && /^en(?:[-_][a-z0-9]+)*$/i.test(value.trim()) ? 'en' : 'zh-CN';
  }
  function register(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return;
    for (const source of Object.keys(values)) if (typeof values[source] === 'string') dictionary[source] = values[source];
  }
  function t(source, params) {
    if (source === null || source === undefined) return '';
    const key = String(source);
    const text = locale === 'en' && Object.hasOwn(dictionary, key) ? dictionary[key] : key;
    return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) =>
      params && Object.hasOwn(params, name) && params[name] !== undefined ? String(params[name] ?? '') : match);
  }
  function translateText(element, source) {
    const value = t(source);
    const nodes = Array.from(element.childNodes || []).filter(node => node.nodeType === 3 && node.nodeValue.trim());
    if (nodes.length) {
      nodes[0].nodeValue = value;
      for (const node of nodes.slice(1)) node.nodeValue = '';
    } else if (!(element.children?.length)) element.textContent = value;
    else if (root.document?.createTextNode) element.appendChild(root.document.createTextNode(value));
  }
  function translateDocument(scope) {
    const doc = root.document;
    scope = scope || doc;
    if (!scope) return;
    const attributes = ['title', 'aria-label', 'placeholder', 'alt'];
    const selector = '[data-i18n],' + attributes.map(name => '[data-i18n-' + name + ']').join(',');
    const elements = Array.from(scope.querySelectorAll?.(selector) || []);
    if (scope.matches?.(selector)) elements.unshift(scope);
    for (const element of elements) {
      if (element.hasAttribute?.('data-i18n')) translateText(element, element.getAttribute('data-i18n'));
      for (const name of attributes) {
        const source = element.getAttribute?.('data-i18n-' + name);
        if (source !== null && source !== undefined) element.setAttribute(name, t(source));
      }
    }
  }
  function setLocale(value) {
    locale = normalizeLocale(value);
    if (root.document?.documentElement) root.document.documentElement.lang = locale;
    translateDocument();
    return locale;
  }
  function isDefaultPhrases(values) {
    return Array.isArray(values) && values.length === defaultPhrases.length && values.every((value, index) => value === defaultPhrases[index]);
  }
  function characterName(character) {
    return character?.builtIn && !character.nameCustomized ? t(character.name) : character?.name || '';
  }
  function accountLabel(account) {
    const label = typeof account?.label === 'string' ? account.label : '';
    if (locale !== 'en' || account?.userEdited === true || account?.labelSource === 'manual') return label;
    if (!['fallback', 'nickname'].includes(account?.labelSource)) return label;
    const nickname = typeof account.profileNickname === 'string' ? account.profileNickname.trim() : '';
    const workspace = typeof account.workspaceName === 'string' ? account.workspaceName.trim() : '';
    const source = typeof account.autoLabel === 'string' ? account.autoLabel : label;
    const ordinal = /^昵称未读取 (\d+)/.exec(source)?.[1];
    const name = nickname || (ordinal ? t('昵称未读取 {number}', { number: ordinal }) : t('昵称未读取'));
    const scope = ['个人', '工作空间'].includes(account.scopeLabel) ? t(account.scopeLabel) : '';
    return [name, workspace || scope].filter(Boolean).join(' · ');
  }
  register({
    '显示女仆 · Ctrl+Alt+M': 'Show companion · Ctrl+Alt+M',
    '显示 Agent 助手 · Ctrl+Alt+M': 'Show Agent Assistant · Ctrl+Alt+M',
    '刷新天气与状态': 'Refresh weather & status', '切换形象': 'Change character', '设置': 'Settings',
    'Antigravity 女仆 · 时间天气与陪伴': 'Agent Assistant · Clock, Weather & Companion',
    'Agent 助手 · 时间天气与陪伴': 'Agent Assistant · Clock, Weather & Companion',
    '星喵娱乐盒': 'Starcat Fun Box',
    '趣味娱乐盒': 'Fun Box',
    '投喂小鱼干 🐟': 'Feed Dried Fish 🐟',
    '今日码农运势 🎋': 'Daily Coding Fortune 🎋',
    '今天吃什么 🍜': 'What to Eat? 🍜',
    '开始 25 分钟专注 🍅': 'Start 25m Focus 🍅',
    '开启雨声白噪音 🌧️': 'Play Rain White Noise 🌧️',
    '🎵 播放 / 暂停音乐': '🎵 Play / Pause Music',
    '⏭ 下一首音乐': '⏭ Next Track',
    '✨ Codex 完成一轮任务啦！': '✨ Codex just finished a turn!',
    '🐾 桌面自主漫步': '🐾 Auto Desktop Wandering',
    '已开启漫步，关闭「固定在窗口内」后立即出发 🐾': 'Wandering enabled — turn off Stay Inside Window to stroll 🐾',
    '🐾 星喵开始在桌面上悠闲溜达啦～': '🐾 Starcat started strolling across your desktop~',
    '🐾 星喵停下脚步休息啦～': '🐾 Starcat stopped to rest~',
    '🔴 逗猫激光笔 · Ctrl+Alt+L': '🔴 Laser Pointer Toy · Ctrl+Alt+L',
    '🔴 逗猫激光笔已开启！晃动鼠标逗星喵吧（Ctrl+Alt+L 关闭）': '🔴 Laser pointer ON! Move your mouse to tease Starcat (Ctrl+Alt+L to stop)',
    '🔴 逗猫激光笔已收起，星喵喘口气喵～': '🔴 Laser pointer off — Starcat catches her breath~',
    '🔴 扑住红点啦！第 {n} 次命中 🐾 (+{xp} XP)': '🔴 Caught the red dot! Catch #{n} 🐾 (+{xp} XP)',
    '🎯 扑中红点啦！第 {n} 次命中 🐾 (+{xp} XP)': '🎯 Pounced on the red dot! Catch #{n} 🐾 (+{xp} XP)',
    '📋 已复制回剪贴板！': '📋 Copied back to clipboard!',
    '📋 已复制原文到剪贴板！': '📋 Copied original text!',
    '📋 已复制译文到剪贴板！': '📋 Copied translation!',
    '📸 区域截图取字 · Ctrl+Alt+O': '📸 Screen OCR Snip · Ctrl+Alt+O',
    '🌐 区域截图翻译 · Ctrl+Alt+T': '🌐 Screen OCR + Translate · Ctrl+Alt+T',
    '📸 已识别 {n} 字并复制到剪贴板！(+2 XP)': '📸 Extracted {n} chars & copied! (+2 XP)',
    '📸 已从剪贴板图片识别 {n} 字并复制！': '📸 Extracted {n} chars from clipboard image!',
    '📸 截屏识别完成并已复制到剪贴板！（演示）': '📸 Screen OCR complete & copied! (Demo)',
    '🌐 截屏识别并翻译完成！（演示）': '🌐 Screen OCR & translation complete! (Demo)',
    '🌐 翻译完成（{dir}）': '🌐 Translated ({dir})',
    '没有可翻译的文本喵～': 'Nothing to translate yet~',
    '翻译失败，请稍后重试': 'Translation failed. Please try again.',
    '翻译服务暂不可用，请检查网络后重试': 'Translation service unavailable. Check your network and retry.',
    '截图取字目前仅支持 Windows 10/11 原生 OCR': 'Screen OCR currently requires Windows 10/11 native OCR.',
    '未检测到 Windows OCR 语言包，请在系统设置添加中文或英文语言包': 'No Windows OCR language pack found. Add Chinese or English in Windows Settings.',
    '未在剪贴板图片中识别到文字': 'No text detected in the clipboard image.',
    '未在所选区域识别到文字喵～': 'No text detected in the selected area~',
    '截屏失败，请重试': 'Screen capture failed. Please retry.',
    '识别文字失败，请重试': 'OCR recognition failed. Please retry.',
    '截屏取字未完成，请重试': 'Screen OCR did not complete. Please retry.',
    '🔥 手速 {kpm} KPM！今天代码写得飞起喵！(+5 XP)': '🔥 {kpm} KPM! Blazing through code today! (+5 XP)',
    '⌨️ 今日敲码突破 {n} 次！送你一朵小红花 ✨ (+5 XP)': '⌨️ {n} keystrokes today! Here’s a gold star ✨ (+5 XP)',
    '红点不动啦，星喵先休息一下喵～': 'The red dot stopped moving — Starcat is resting~',
    '庆祝撒花 ✨': 'Celebrate ✨',
    '💧 喝水护眼时间到！远眺 20 秒喝口水吧喵～': '💧 Hydration & eye break! Sip water & look far for 20s~',
    '拖放文件投喂已在设置中关闭。': 'File eater is turned off in Settings.',
    '这个位置受保护，星喵不敢吃喵～': 'Protected folder — Starcat won’t eat that!',
    '文件未能移入回收站，可能正被占用。': 'Could not move file to Recycle Bin (it may be in use).',
    '{n} 个文件': '{n} files',
    '咔嚓！已把{label}吃进回收站啦 🐟 (+{xp} XP)': 'Nom nom! Moved {label} to Recycle Bin 🐟 (+{xp} XP)',
    '已记下待办：{text}': 'Todo saved: {text}',
    '太棒啦！完成一项待办 ✨ (+4 XP)': 'Awesome! Completed a todo ✨ (+4 XP)',
    '已关闭专注白噪音 🔇': 'Focus white noise stopped 🔇',
    '专注白噪音已切换：{p} 🎧': 'Focus ambient playing: {p} 🎧',
    '🔥 CPU 占用已达 {n}%，星喵扇风降温中喵！': '🔥 CPU at {n}% — Starcat is fanning your PC!',
    '💾 内存占用已达 {n}%，注意保存工作喵！': '💾 RAM at {n}% — remember to save your work!',
    '娱乐引擎尚未就绪': 'Fun engine is not ready yet.',
    '未知娱乐操作': 'Unknown fun command.',
    '番茄钟已重置': 'Pomodoro timer reset.',
    '专注计时已开始：{m} 分钟 🍅': 'Focus timer started: {m} min 🍅',
    '休息时间到啦，回来继续闪闪发光喵～ ✨': 'Break is over — back to sparkling code! ✨',
    '专注完成！起来喝口水伸个懒腰喵～ 🍅✨': 'Focus complete! Hydrate & stretch a little~ 🍅✨',
    '鼠标穿透 · Ctrl+Alt+Shift+M': 'Click-through · Ctrl+Alt+Shift+M',
    '始终置顶': 'Always on top', '仅在 Antigravity 窗口内显示': 'Show only inside Antigravity',
    '重置位置': 'Reset position', '隐藏挂件': 'Hide widget', '退出': 'Quit', '管理形象…': 'Manage characters…',
    'Antigravity 女仆 · 设置': 'Agent Assistant · Settings', 'Antigravity 女仆 · 用量与陪伴': 'Agent Assistant · Usage & company',
    'Agent 助手 · 设置': 'Agent Assistant · Settings',
    'Antigravity 女仆启动失败': 'Agent Assistant could not start',
    'Agent 助手启动失败': 'Agent Assistant could not start',
    '导入形象（可多选，推荐透明 PNG）': 'Import characters (multiple files; transparent PNG recommended)', '图片': 'Images',
    '星喵-脆皮': 'Starcat · Fragile',
    '银龙女仆': 'Silver Dragon Maid',
    '无效的外观预览参数': 'Invalid appearance preview settings.', '无效的底角预览参数': 'Invalid corner preview settings.',
    '该形象不存在或图片已损坏，请重新导入。': 'This character is missing or its image is damaged. Please import it again.',
    '请选择本地图片。': 'Please choose a local image.', '请选择小于 15 MB 的图片。': 'Please choose an image smaller than 15 MB.',
    '无法读取这张图片，请重新导出后导入。': 'This image could not be read. Please export it again before importing.',
    '图片尺寸过大，请先缩小图片后导入。': 'This image is too large. Please resize it before importing.',
    '图片不存在或已移动。': 'The image is missing or has been moved.',
    '暂时无法读取 Antigravity，请稍后刷新。': 'Antigravity could not be read. Please refresh in a moment.',
    '未知操作': 'Unknown action.', '无效窗口': 'Invalid window.',
    '无法读取这张图片，请选择有效的 PNG、WebP、GIF 或 JPEG。': 'This image could not be read. Please choose a valid PNG, WebP, GIF or JPEG.',
    'Windows 登录启动项未启用，请在系统启动应用中开启 AntigravityMaidFollow。': 'Windows startup is disabled. Enable AntigravityMaidFollow in Startup apps.',
    '后台启动助手未能就绪，请重新开启跟随开关；需保持 Windows 资源管理器运行。': 'The background helper is not ready. Turn “Launch with Antigravity” off and on again, and keep Windows Explorer running.',
    '未能移除 Windows 登录启动项，请重新开启再关闭跟随开关。': 'The Windows startup entry could not be removed. Turn “Launch with Antigravity” on and off again.',
    '未能保存自动跟随设置，请检查 Windows 启动项权限后重试。': 'Follow settings could not be saved. Check Windows startup permissions and try again.',
    '形象名称须为 1–40 个字符，不能包含换行或控制字符。': 'Character names must contain 1–40 characters, without line breaks or control characters.',
    '形象保存目录不安全，请检查 characters 文件夹。': 'The character storage folder is unsafe. Please check the characters folder.',
    '形象库包含不安全的文件路径。': 'The character library contains an unsafe file path.', '形象文件超出保存目录。': 'The character file is outside its storage folder.',
    '形象库索引无法读取，原索引和图片已保留。请先备份 characters 文件夹，再修复 library.json。': 'The character index could not be read. The original index and images have been preserved.',
    '形象库索引路径不安全。': 'The character index path is unsafe.', '请选择本地图片文件。': 'Please choose a local image file.',
    '支持 PNG、WebP、JPG 和 GIF 图片。': 'PNG, WebP, JPG and GIF images are supported.', '所选项目不是图片文件。': 'The selected item is not an image file.',
    '单张图片不能超过 15 MB。': 'Each image must be 15 MB or smaller.',
    '图片格式无效或与扩展名不符，请重新导出图片。': 'The image format is invalid or does not match its extension. Please export the image again.',
    '无法解码图片，请重新导出图片。': 'The image could not be decoded. Please export the image again.',
    '形象库最多保存 500 个导入形象。': 'The library can hold up to 500 imported characters.',
    '图片不存在，或原文件已移动。': 'The image is missing or its original file has been moved.',
    '无法读取图片或写入形象库，请检查文件权限。': 'The image could not be read or the library could not be written. Please check file permissions.',
    '未知文件': 'Unknown file', '未找到该形象。': 'Character not found.', '内置形象不能删除，可以随时切换。': 'Built-in characters cannot be removed. You can switch characters at any time.',
    '形象文件路径不安全，未删除任何文件。': 'The character file path is unsafe. No files were deleted.',
    '账号记录文件不可用，已保留原文件。': 'The local profile record is unavailable. The original file has been preserved.',
    '暂未发现 Antigravity 本地对话日志，请先打开 Antigravity 开始一轮对话。': 'No local Antigravity transcripts found yet. Open Antigravity and start a chat first.',
    '暂时无法读取 Antigravity 本地数据，请稍后刷新。': 'Could not read local Antigravity data. Please refresh in a moment.',
    '连接已关闭。': 'Connection closed.',
    '无法读取设置，原文件已保留。请检查文件权限后重试。': 'Settings could not be read. The original file has been preserved.',
    '无法备份损坏的设置，原文件尚未替换。请检查目录权限和磁盘空间后重试。': 'The damaged settings could not be backed up, so the original file has not been replaced.',
    '当前对话工作区不可用': 'The current chat workspace is unavailable', '未找到 Git': 'Git not found', '当前工作区不是 Git 仓库': 'This workspace is not a Git repository',
    'Git 查询超时，请重试': 'Git status timed out. Please try again', '工作区查询超时，请重试': 'Workspace lookup timed out. Please try again',
    'Git 变更过多，暂时无法统计': 'There are too many Git changes to count right now', '暂时无法读取 Git 状态': 'Git status is temporarily unavailable',
    '读取超时，请重试': 'Reading timed out. Please try again', '未识别当前对话，可手动选择': 'Current chat not detected. Select one manually',
    '请先选择要查看的对话': 'Select a chat to inspect', '当前对话没有本地工作区': 'This chat has no local workspace',
    '对话已切换，请再点一次': 'The chat changed. Please try again', '暂无所选对话的上下文数据': 'No context data is available for this chat yet',
    '非 Git 工作区': 'Not a Git workspace', 'Git 读取超时，请重试': 'Reading Git status timed out. Please try again',
    '暂时无法读取工作区 Git 状态': 'Workspace Git status is temporarily unavailable', '暂无所选对话的压缩记录': 'No compaction records are available for this chat yet',
    '无法选择此本地聊天，请刷新后重试。': 'This local chat cannot be selected. Refresh and try again.',
    '无法保存对话选择，请重试。': 'The chat selection could not be saved. Please try again.',
    '无法选择此本地聊天，请刷新列表后重试。': 'This local chat cannot be selected. Refresh the list and try again.',
    '工作区': 'Workspace', '未命名聊天': 'Untitled chat', '演示': 'Demo', '演示窗口': 'Demo pool',
    '个人': 'Personal', '工作空间': 'Workspace', '未知范围': 'Unknown scope', '未知套餐': 'Local mode',
    '昵称未读取': 'Profile', '昵称未读取 {number}': 'Profile {number}',
    '脆皮已上线，但写代码还是要全力以赴喵～': 'Fragile mode online—still giving coding 100%, nya~',
    '星喵帮你盯着 Antigravity 呢，跑完就 duang 你！': 'Starcat is watching Antigravity for you—I’ll duang when it finishes!',
    '写累了记得喝水，本喵的创可贴可不分你哦。': 'Take a sip of water if you’re tired—my band-aid isn’t up for sharing!',
    '今日职业：Accept 按钮首席质检员。': 'Today’s job: Chief Accept-Button Inspector.',
    '说好让 Agent 干活，怎么我成监工了喵……': 'The agent was supposed to do the work. Why am I supervising, nya…',
    '以前缺 token，现在缺觉，先去拉伸一下吧！': 'Used to run low on tokens, now running low on sleep—go stretch!',
    '上下文太长记得 /compact，别把猫脑塞满啦。': 'Context getting long? Try /compact before my cat brain overflows!',
    '下班啦。Antigravity 没跑完，明天再说！': 'Clocking out! Still running in Antigravity? Tomorrow’s problem!',
    '嘘，Gemini 写完这页代码的事，先别告诉老板。': 'Shh… don’t tell the boss Gemini finished this page already.',
    '还不睡？睡前还得给 Antigravity 留作业是吧。': 'Still awake? Leaving Antigravity some overnight homework?',
  });
  return Object.freeze({ normalizeLocale, setLocale, getLocale: () => locale, register, t, translateDocument, isDefaultPhrases, characterName, accountLabel });
});
