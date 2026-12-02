'use strict';
const i18n = window.MaidI18n;
const t = (source, params = {}) => i18n?.t(source, params) ?? source.replace(/\{(\w+)\}/g, (match, key) => Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match);
const locale = () => i18n?.getLocale() || 'zh-CN';
const $ = id => document.getElementById(id);
const mirrorFlip = window.MaidMirrorFlip?.create({ image: $('maid-image') });
let current, mode = 'weather', hideTimer, noticeTimer, phraseIndex = -1, lastTurnTimestamp, initializedTurn = false;
const modes = ['weather','conversation','today','week','lastTurn','phrase','chat'];
let miniChat;
let conversationVisible = false, conversationRequest = 0, conversationPending = false;
let conversationSelectionMode = 'auto';
let lastConversationResult = null, lastConversationLoading = false, lastConversationChoices = null;
let modeWriteGeneration = 0, modeWritePending = 0, lastSettingsRevision = -1;
let noticeGeneration = 0;
function clearBounceMotion(keepPressed = false) { for (const id of ['character', 'bubble-motion']) { $(id).classList.remove('bounce', 'account-alarm-bounce'); if (!keepPressed) $(id).classList.remove('interaction-pressed'); } if (!keepPressed) $('widget').classList.remove('drag-interaction'); }
function clearBounce() { interactionHeld = false; interactionSound?.stop(); clearBounceMotion(); }
const themeCache = new Map();
let themeRequest = 0;
function applyTheme(palette, source, characterId) {
  for (const [key, color] of Object.entries(palette)) $('widget').style.setProperty(key, color);
  $('widget').dataset.themeSource = source;
  $('widget').dataset.themeCharacter = characterId;
}
async function matchCharacterTheme(value) {
  const request = ++themeRequest, id = value.activeCharacterId || '', url = value.characterUrl;
  const preset = CharacterTheme.builtinTheme(id);
  if (preset) { applyTheme(preset, 'builtin', id); return; }
  if (themeCache.has(url)) { applyTheme(themeCache.get(url), 'image', id); return; }
  applyTheme(CharacterTheme.builtinTheme('starcat-fragile'), 'fallback', id);
  try {
    const image = new Image(); image.decoding = 'async'; image.src = url;
    await image.decode();
    if (request !== themeRequest) return;
    // Sample a small thumbnail once per saved image; transparent pixels and skin
    // are filtered by the palette helper so hair/accessories determine the theme.
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 48;
    const context = canvas.getContext('2d', {willReadFrequently:true});
    context.drawImage(image, 0, 0, 48, 48);
    const palette = CharacterTheme.themeFromPixels(context.getImageData(0, 0, 48, 48).data);
    if (request !== themeRequest) return;
    themeCache.set(url, palette); applyTheme(palette, 'image', id);
  } catch { /* A missing or undecodable image keeps the readable fallback palette. */ }
}
function fitTokenLabels() {
  for (const id of ['today-tokens','week-tokens','last-tokens']) {
    const label = $(id);
    if (label.parentElement.hidden) continue;
    label.style.fontSize = '';
    const available = label.parentElement.clientWidth - 2;
    if (available > 0 && label.scrollWidth > available) label.style.fontSize = `${36 * available / label.scrollWidth}px`;
  }
}
function fitPhraseText() {
  const view = $('phrase-view'), label = $('phrase');
  if (view.hidden || !label.textContent || !view.clientWidth || !view.clientHeight) return;
  const style = getComputedStyle(view), gap = parseFloat(style.rowGap) || 0;
  const fixedHeight = [...view.children].filter(child => child !== label).reduce((height, child) => height + child.offsetHeight, 0);
  const availableHeight = view.clientHeight - fixedHeight - gap * (view.children.length - 1) - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
  if (availableHeight <= 0) return;
  const maxHeight = parseFloat(getComputedStyle(label).maxHeight);
  const heightLimit = Number.isFinite(maxHeight) ? Math.min(maxHeight, availableHeight) : availableHeight;
  const fits = size => {
    label.style.fontSize = `${size}px`;
    // A glyph can extend past its rounded natural line box at some display
    // scales. Compare with the space reserved for the whole paragraph instead.
    return label.scrollHeight <= Math.ceil(heightLimit) && label.scrollWidth <= label.clientWidth;
  };
  // Always start at the large reading size, including after a longer line. Use
  // layout measurements so CJK, mixed text and unbroken words share one rule.
  if (fits(24)) return;
  let low = 0, high = 24;
  for (let attempt = 0; attempt < 10; attempt++) {
    const size = (low + high) / 2;
    if (fits(size)) low = size; else high = size;
  }
  label.style.fontSize = `${Math.floor(low * 10) / 10}px`;
}
function applyVisualPose(value = current) {
  const scale = innerWidth / 380 || 1;
  const percentage = (key, fallback) => {
    const amount = value?.settings?.[key];
    return typeof amount === 'number' && Number.isFinite(amount) ? Math.round(Math.max(0, Math.min(200, amount))) / 100 : fallback / 100;
  };
  const side = percentage('peekSidePercent', 100), bottom = percentage('peekBottomPercent', 50);
  const corner = value?.cornerDock?.peeking === true ? value.cornerDock.corner : null;
  const fallback = corner === 'left' || corner === 'right'
    ? { x: side === 0 ? 0 : (corner === 'left' ? -48 : 48) * side, y: 56 * bottom } : { x: 0, y: 0 };
  const pose = value?.visualPose;
  const offset = pose?.offset;
  const x = offset && Number.isFinite(offset.x) ? offset.x / scale : fallback.x;
  const y = offset && Number.isFinite(offset.y) ? offset.y / scale : fallback.y;
  $('widget').style.setProperty('--visual-offset-x', `${x}px`);
  $('widget').style.setProperty('--visual-offset-y', `${y}px`);
  $('widget').classList.toggle('is-moving', pose?.moving === true);
  if (pose?.moving === true) clearBounceMotion(true);
}
function fit() { $('widget').style.transform = `scale(${innerWidth / 380})`; applyVisualPose(); fitTokenLabels(); fitPhraseText(); }
fit(); window.addEventListener('resize', fit);
const phraseResizeObserver = new ResizeObserver(fitPhraseText);
for (const element of [$('phrase-view'), ...$('phrase-view').children].filter(element => element.id !== 'phrase')) phraseResizeObserver.observe(element);
document.fonts.ready.then(fitPhraseText);
document.fonts.addEventListener('loadingdone', fitPhraseText);
let tokenCompact = new Intl.NumberFormat('zh-CN', { notation: 'compact', minimumSignificantDigits: 5, maximumSignificantDigits: 5 });
let tokenInteger = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
function compact(n) { return typeof n === 'number' && Number.isFinite(n) ? (Math.abs(n) >= (locale() === 'en' ? 1000 : 10000) ? tokenCompact : tokenInteger).format(n) : '--'; }
function renderTokens(id, value) {
  $(id).textContent = compact(value)+' tokens';
  $(id).title = typeof value === 'number' && Number.isFinite(value) ? tokenInteger.format(value)+' tokens' : t('暂未取得用量数据');
}
function renderClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  $('clock-time').textContent = `${hh}:${mm}`;
  $('clock-seconds').textContent = `:${ss}`;
  const loc = locale();
  try {
    if (loc === 'en') {
      $('clock-date').textContent = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(now);
    } else {
      const m = now.getMonth() + 1;
      const d = now.getDate();
      const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      $('clock-date').textContent = `${m}月${d}日 ${weekdays[now.getDay()]}`;
    }
  } catch {
    $('clock-date').textContent = now.toLocaleDateString();
  }
}

const WEATHER_ICON_PATHS = {
  'clear': '<circle cx="12" cy="12" r="4.5" fill="currentColor" opacity="0.22"/><circle cx="12" cy="12" r="4.5" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2.2M12 19.3v2.2M4.7 4.7l1.6 1.6M17.7 17.7l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.7 19.3l1.6-1.6M17.7 6.3l1.6-1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  'mostly-clear': '<circle cx="12" cy="12" r="4.5" fill="currentColor" opacity="0.22"/><circle cx="12" cy="12" r="4.5" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2.2M12 19.3v2.2M4.7 4.7l1.6 1.6M17.7 17.7l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.7 19.3l1.6-1.6M17.7 6.3l1.6-1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  'clear-night': '<path d="M19.2 14.8A7.5 7.5 0 0 1 9.2 4.8a7.5 7.5 0 1 0 10 10Z" fill="currentColor" opacity="0.22" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  'partly-cloudy': '<circle cx="9.2" cy="9.2" r="3.2" fill="currentColor" opacity="0.22" stroke="currentColor" stroke-width="1.6"/><path d="M9.2 3.4v1.4M3.4 9.2h1.4M5.1 5.1l1 1M13.3 5.1l-1 1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M8.5 18.5h8.2a3.3 3.3 0 0 0 .5-6.56A4.7 4.7 0 0 0 8.2 11a3.7 3.7 0 0 0 .3 7.5Z" fill="currentColor" opacity="0.16" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
  'partly-cloudy-night': '<path d="M12.2 7.8a4.2 4.2 0 0 1-5-4.9 4.5 4.5 0 0 0-2.6 4.7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M8.5 18.5h8.2a3.3 3.3 0 0 0 .5-6.56A4.7 4.7 0 0 0 8.2 11a3.7 3.7 0 0 0 .3 7.5Z" fill="currentColor" opacity="0.16" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
  'cloudy': '<path d="M7.5 18.5h9.4a3.6 3.6 0 0 0 .6-7.15A5.3 5.3 0 0 0 7.2 10a4.2 4.2 0 0 0 .3 8.5Z" fill="currentColor" opacity="0.18" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  'fog': '<path d="M7.2 13.5h9.6a3 3 0 0 0 .4-5.97A4.5 4.5 0 0 0 8.4 6.8a3.4 3.4 0 0 0-1.2 6.7Z" fill="currentColor" opacity="0.16" stroke="currentColor" stroke-width="1.6"/><path d="M4.5 16.8h15M6.5 19.8h11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  'drizzle': '<path d="M7.2 14.5h9.4a3.2 3.2 0 0 0 .5-6.36A4.8 4.8 0 0 0 7.7 7.2a3.7 3.7 0 0 0-.5 7.3Z" fill="currentColor" opacity="0.16" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 17.5l-.8 2M12.3 17.5l-.8 2M16 17.5l-.8 2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  'rain': '<path d="M7.2 14.2h9.4a3.2 3.2 0 0 0 .5-6.36A4.8 4.8 0 0 0 7.7 6.9a3.7 3.7 0 0 0-.5 7.3Z" fill="currentColor" opacity="0.18" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 16.8l-1.2 3.4M12.5 16.8l-1.2 3.4M16.5 16.8l-1.2 3.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  'snow': '<path d="M7.2 14.2h9.4a3.2 3.2 0 0 0 .5-6.36A4.8 4.8 0 0 0 7.7 6.9a3.7 3.7 0 0 0-.5 7.3Z" fill="currentColor" opacity="0.16" stroke="currentColor" stroke-width="1.7"/><circle cx="8.5" cy="18" r="1.1" fill="currentColor"/><circle cx="12.2" cy="19.3" r="1.1" fill="currentColor"/><circle cx="15.8" cy="18" r="1.1" fill="currentColor"/>',
  'thunder': '<path d="M7.2 14h9.4a3.2 3.2 0 0 0 .5-6.36A4.8 4.8 0 0 0 7.7 6.7a3.7 3.7 0 0 0-.5 7.3Z" fill="currentColor" opacity="0.18" stroke="currentColor" stroke-width="1.7"/><path d="M12.8 14.5l-2.3 3.6h2.2l-1.2 3.2 3.6-4.4h-2.2l1.1-2.4" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
};

let lastWeatherIconKey = null;
function renderWeatherIcon(iconKey) {
  const key = WEATHER_ICON_PATHS[iconKey] ? iconKey : 'partly-cloudy';
  if (key === lastWeatherIconKey && $('weather-icon').childElementCount > 0) return;
  lastWeatherIconKey = key;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = WEATHER_ICON_PATHS[key];
  $('weather-icon').replaceChildren(svg);
}

function renderWeather(weather) {
  const card = $('weather-card');
  const loc = locale();
  const data = weather || {};
  renderWeatherIcon(data.icon || 'partly-cloudy');
  const hasTemp = typeof data.temperature === 'number' && Number.isFinite(data.temperature);
  card.classList.toggle('is-offline', !hasTemp);
  const unit = data.unit === 'F' ? '°F' : '°';
  $('weather-temp').textContent = hasTemp ? `${data.temperature}${unit}` : '--°';
  const condition = loc === 'en' ? (data.conditionEn || t('天气读取中…')) : (data.conditionZh || t('天气读取中…'));
  const city = loc === 'en' && data.cityEn ? data.cityEn : (data.city || '');
  $('weather-condition').textContent = city ? `${condition} · ${city}` : condition;
  if (hasTemp) {
    const parts = [];
    if (Number.isFinite(data.tempMin) && Number.isFinite(data.tempMax)) {
      parts.push(`${data.tempMin}°~${data.tempMax}°`);
    }
    if (Number.isFinite(data.humidity)) {
      parts.push(t('湿度 {n}%', { n: data.humidity }));
    }
    $('weather-details').textContent = parts.join(' · ') || t('点击刷新天气');
  } else {
    $('weather-details').textContent = data.status === 'loading' ? t('正在获取天气…') : t('点击气泡刷新天气');
  }
  const tipLines = [];
  if (hasTemp) {
    const feels = Number.isFinite(data.feelsLike) ? t('体感 {t}{u}', { t: data.feelsLike, u: unit }) : '';
    const wind = Number.isFinite(data.windKmh) ? t('风速 {w} km/h', { w: data.windKmh }) : '';
    const extra = [feels, wind].filter(Boolean).join(' · ');
    if (extra) tipLines.push(extra);
    if (data.updatedAt) {
      const updated = new Date(data.updatedAt).toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
      tipLines.push(t('天气更新于 {time}', { time: updated }));
    }
  } else if (data.error) {
    tipLines.push(t(data.error));
  }
  card.title = tipLines.join('\n');
}

function renderPhrase() {
  const list = current?.settings?.phrases || ['脆皮已上线，但写代码还是要全力以赴喵～'];
  const source = list[Math.max(0, phraseIndex)] || '';
  // A custom phrase remains user content, even if one line matches a stock phrase.
  $('phrase').textContent = i18n?.isDefaultPhrases?.(list) ? t(source) : source;
  fitPhraseText();
}
function nextPhrase() { const list = current?.settings?.phrases || ['脆皮已上线，但写代码还是要全力以赴喵～']; phraseIndex = (phraseIndex + 1) % list.length; renderPhrase(); }
function visibleBubblePages(settings = current?.settings || {}) {
  const order = [...new Set([...(Array.isArray(settings.bubblePageOrder) ? settings.bubblePageOrder : []),...modes])].filter(id => modes.includes(id));
  const visible = order.filter(id => (id !== 'chat' || settings.chatPageEnabled === true) && !settings.bubbleHiddenPages?.includes(id));
  return visible.length ? visible : ['weather'];
}
function defaultBubblePage(settings = current?.settings || {}) {
  const visible = visibleBubblePages(settings), selected = settings.defaultBubblePage || settings.mode;
  return visible.includes(selected) ? selected : visible[0];
}
function bubblePageName(id) {
  return t(({weather:'时间与天气',conversation:'对话状态',today:'今日',week:'本周',lastTurn:'用量',phrase:'女仆',chat:'桌宠聊天'})[id] || '内容');
}
function updatePageNavigation() {
  const visible = visibleBubblePages(), index = visible.indexOf(mode), disabled = visible.length < 2;
  for (const [id, direction, label] of [['previous-page', -1, '上一页'], ['next-page', 1, '下一页']]) {
    const button = $(id), target = visible[((index < 0 ? 0 : index) + direction + visible.length) % visible.length];
    button.disabled = disabled;
    button.setAttribute('aria-disabled', String(disabled));
    button.title = disabled ? t('{page}（仅一页）', {page:t(label)}) : t('{page}：{target}', {page:t(label), target:bubblePageName(target)});
    button.setAttribute('aria-label', button.title);
  }
}
function navigateBubblePage(direction) {
  const visible = visibleBubblePages();
  if (visible.length < 2) return;
  const index = visible.indexOf(mode);
  setMode(index < 0 ? defaultBubblePage() : visible[(index + direction + visible.length) % visible.length]);
}
function setMode(value, persist = true) {
  conversationRequest++; conversationPending = false;
  mode = visibleBubblePages().includes(value) ? value : defaultBubblePage();
  conversationVisible = mode === 'conversation';
  $('conversation-view').setAttribute('aria-busy', 'false');
  for (const item of modes) { const view = $(item+'-view'); if (view) view.hidden = mode !== item; }
  // Keep the page controller usable in small isolated harnesses that extract
  // this function without the optional chat mount binding.
  if (typeof miniChat !== 'undefined') miniChat?.setVisible(mode === 'chat');
  fitTokenLabels();
  $('bubble-label').textContent = bubblePageName(mode);
  $('bubble').setAttribute('aria-label', t('Antigravity {page}气泡', {page:$('bubble-label').textContent}));
  updatePageNavigation();
  if (mode === 'weather') renderClock();
  if (mode === 'phrase') nextPhrase();
  if (conversationVisible) {
    renderConversation(null);
    $('conversation-feedback').textContent = t('点击气泡读取或刷新');
    $('bubble').title = t('点击气泡刷新对话状态；使用左右箭头翻页');
  }
  if (persist) {
    const generation = ++modeWriteGeneration;
    modeWritePending = generation;
    Promise.resolve(window.maid.setSettings({mode})).then(value => {
      if (generation !== modeWriteGeneration) return;
      if (Number.isSafeInteger(value?.settingsRevision)) lastSettingsRevision = Math.max(lastSettingsRevision, value.settingsRevision);
      modeWritePending = 0;
    }).catch(() => { if (generation === modeWriteGeneration) { modeWritePending = 0; notice('页面偏好暂未保存，请重试'); } });
  }
  reveal();
  // Reading is an explicit page-entry action. Restoring a default page or
  // applying an ordinary state update must never start a background query.
  if (conversationVisible && persist) void inspectConversation();
  if (mode === 'chat') { $('bubble').title = t('桌宠聊天'); if (persist) void miniChat?.refresh(); }
}
function renderConversation(result, loading = false) {
  lastConversationResult = result; lastConversationLoading = loading;
  if (result?.selectionMode === 'auto' || result?.selectionMode === 'manual') conversationSelectionMode = result.selectionMode;
  const automatic = conversationSelectionMode === 'auto', unknown = automatic && result?.status !== 'ready';
  const heading = t(automatic ? unknown ? '对话状态' : '当前对话' : '所选对话');
  $('bubble-label').textContent = heading;
  $('bubble').setAttribute('aria-label', t('Antigravity {page}气泡', {page:heading}));
  $('context-track').setAttribute('aria-label', t('{heading}上下文使用进度', {heading}));
  const targetReady = !loading && !unknown && result?.status === 'ready';
  const targetTitle = targetReady && typeof result.targetTitle === 'string' ? result.targetTitle.trim() : '';
  const targetProject = targetReady && typeof result.targetProject === 'string' ? result.targetProject.trim() : '';
  const targetProjectDetail = targetReady && typeof result.targetProjectDetail === 'string' ? result.targetProjectDetail.trim() : '';
  const select = $('conversation-select'), automaticOption = select.querySelector('option[value="@auto"]');
  if (automaticOption) automaticOption.textContent = automatic && targetReady && targetTitle ? t('自动识别当前对话（{title}）', {title:targetTitle}) : t('自动识别当前对话');
  const project = $('conversation-project');
  project.textContent = loading ? t('项目：读取中…') : targetReady ? t('项目：{project}', {project:targetProject || t('暂无本地项目')}) : t('项目：未识别');
  project.title = targetReady ? [targetProject, targetProjectDetail].filter(Boolean).join('\n') : '';
  select.title = targetReady ? [targetTitle, targetProject ? t('项目：{project}', {project:targetProject}) : t('暂无本地项目'), targetProjectDetail].filter(Boolean).join('\n') : t('选择要查看的对话');
  const context = result?.context, git = result?.git, compaction = result?.compaction;
  const contextReady = !unknown && context?.status === 'ready' && Number.isFinite(context.percent) && context.percent >= 0 && Number.isFinite(context.usedTokens) && context.usedTokens >= 0 && Number.isFinite(context.windowTokens) && context.windowTokens > 0;
  const gitReady = !unknown && git?.status === 'ready' && Number.isSafeInteger(git.count) && git.count >= 0;
  const contextLabel = $('context-progress'), gitLabel = $('git-count'), track = $('context-track');
  contextLabel.textContent = loading ? '--' : contextReady ? `${Number(context.percent.toFixed(1))}%` : t('暂无数据');
  contextLabel.classList.toggle('unavailable', !contextReady);
  contextLabel.title = !loading && contextReady ? `${tokenInteger.format(context.usedTokens)} / ${tokenInteger.format(context.windowTokens)} tokens` : '';
  const percent = !loading && contextReady ? Math.min(100, context.percent) : 0;
  $('context-bar').style.width = `${percent}%`;
  if (!loading && contextReady) track.setAttribute('aria-valuenow', String(percent)); else track.removeAttribute('aria-valuenow');
  track.setAttribute('aria-valuetext', loading ? t('读取中') : contextReady ? t('{percent}，{tokens}', {percent:contextLabel.textContent, tokens:contextLabel.title}) : t('暂无上下文数据'));
  gitLabel.textContent = loading ? '--' : gitReady ? compact(git.count) : t(!unknown && git?.status === 'not-repository' ? '非 Git 工作区' : !unknown && git?.status === 'timeout' ? '读取超时' : '暂无数据');
  gitLabel.classList.toggle('unavailable', !gitReady);
  gitLabel.title = !loading && gitReady ? t('{count} 个未提交文件', {count:tokenInteger.format(git.count)}) : '';
  const compactionReady = !unknown && compaction?.status === 'ready' && Number.isSafeInteger(compaction.count) && compaction.count >= 0 && typeof compaction.complete === 'boolean';
  const compactionLabel = $('compaction-count');
  compactionLabel.textContent = loading ? '--' : compactionReady ? t('{count} 次', {count:`${compaction.complete ? '' : '≥'}${tokenInteger.format(compaction.count)}`}) : t('暂无数据');
  compactionLabel.classList.toggle('unavailable', !compactionReady);
  compactionLabel.title = t('当前对话本地记录；自动与手动压缩合计') + (!loading && compactionReady && !compaction.complete
    ? compaction.incompleteReason === 'legacy-records' ? '\n' + t('部分旧记录无法确认，仅显示已确认次数')
      : '\n' + t('已发现至少{count}次，历史记录尚未统计完，点击继续读取', {count:tokenInteger.format(compaction.count)}) : '');
  $('conversation-feedback').textContent = t(loading ? '读取中…' : unknown ? '未识别当前对话，可手动选择' : contextReady && (gitReady || git?.status === 'not-repository') ? '点击气泡刷新' : '暂无数据，可点击气泡重试');
  // Backend reasons are deliberately not rendered: they may contain local paths.
}
function populateConversationChoices(list) {
  lastConversationChoices = list;
  const select = $('conversation-select');
  const threads = Array.isArray(list?.threads) ? list.threads.filter(thread => typeof thread?.id === 'string' && thread.id).slice(0, 30) : [];
  const titles = threads.map(thread => typeof thread.title === 'string' && thread.title.trim() ? thread.title.trim() : t('未命名对话'));
  select.replaceChildren();
  const automatic = document.createElement('option'); automatic.value = '@auto'; automatic.textContent = t('自动识别当前对话'); select.append(automatic);
  const prompt = document.createElement('option'); prompt.value = ''; prompt.disabled = true; prompt.textContent = t(threads.length ? '请选择对话' : '暂无本地对话'); select.append(prompt);
  for (const [index, thread] of threads.entries()) {
    const option = document.createElement('option'); option.value = thread.id;
    const title = titles[index];
    const project = typeof thread.workspaceLabel === 'string' && thread.workspaceLabel.trim() ? thread.workspaceLabel.trim() : t('暂无本地项目');
    option.textContent = `${title} · ${project}`;
    option.title = option.textContent;
    select.append(option);
  }
  conversationSelectionMode = list?.selectionMode === 'manual' ? 'manual' : 'auto';
  select.value = conversationSelectionMode === 'auto' ? '@auto' : threads.some(thread => thread.id === list?.selectedId) ? list.selectedId : '';
  return select.value;
}
async function inspectConversation(selectedId) {
  if (!conversationVisible || conversationPending) return;
  reveal();
  const request = ++conversationRequest;
  conversationPending = true;
  if (selectedId === null) conversationSelectionMode = 'auto';
  else if (typeof selectedId === 'string' && selectedId) conversationSelectionMode = 'manual';
  $('bubble').title = t('点击气泡刷新对话状态；使用左右箭头翻页');
  const view = $('conversation-view');
  const select = $('conversation-select');
  view.setAttribute('aria-busy', 'true');
  select.disabled = true;
  renderConversation(null, true);
  try {
    if (selectedId === null || typeof selectedId === 'string' && selectedId) {
      await window.maid.selectConversation(selectedId);
    } else {
      const list = await window.maid.listConversations();
      if (request !== conversationRequest || !conversationVisible) return;
      selectedId = populateConversationChoices(list);
      renderConversation(null, true);
    }
    if (request !== conversationRequest || !conversationVisible) return;
    if (conversationSelectionMode === 'manual' && !selectedId) {
      renderConversation(null);
      $('conversation-feedback').textContent = t(select.options.length > 2 ? '请选择要查看的对话' : '暂无本地对话');
      return;
    }
    const result = await window.maid.inspectConversation();
    if (request === conversationRequest && conversationVisible) renderConversation(result);
  } catch {
    if (request === conversationRequest && conversationVisible) renderConversation(null);
  } finally {
    if (request === conversationRequest) {
      conversationPending = false; view.setAttribute('aria-busy', 'false'); select.disabled = false;
      if (conversationVisible) reveal();
    }
  }
}
function dismissNotices() {
  clearTimeout(noticeTimer); noticeTimer = null; noticeGeneration++;
  $('notice').hidden = true;
}
function showNotice(message) {
  clearTimeout(noticeTimer);
  const generation = ++noticeGeneration;
  $('notice').textContent = t(message); $('notice').hidden = false;
  noticeTimer = setTimeout(() => {
    if (generation !== noticeGeneration) return;
    noticeTimer = null; $('notice').hidden = true;
  }, 5000);
}
function reveal() {
  clearTimeout(hideTimer);
  const enabled = current?.settings.showBubble !== false;
  setBubbleVisible(enabled);
  if (enabled && current?.settings.autoHideSeconds && !miniChat?.isExpanded) hideTimer = setTimeout(() => setBubbleVisible(false), current.settings.autoHideSeconds * 1000);
}
function setBubbleVisible(visible) {
  if (!visible) miniChat?.setExpanded(false, false);
  $('bubble').classList.toggle('hidden-bubble', !visible);
  $('bubble').inert = !visible;
  $('bubble').setAttribute('aria-hidden', String(!visible));
  document.querySelectorAll('.thought-dot').forEach(el => el.classList.toggle('hidden-dots', !visible));
}
function notice(message) {
  showNotice(message);
}
let audio;
let interactionHeld = false, interactionPressedAt = 0, interactionWasMoving = false;
const interactionSound = window.MaidInteractionAudio.create({ samples: window.MaidInteractionAudio.withLocalSamples(window.MaidInteractionSamples, window.MaidLocalInteractionSamples), enabled: () => current?.settings.sound === true, preset: () => current?.settings.interactionSound || window.MaidInteractionSamples.defaultId });
function pressInteraction(withSound = true) {
  if (interactionHeld) return false;
  interactionHeld = true; interactionPressedAt = performance.now();
  interactionWasMoving = [$('character'), $('bubble-motion')].some(element => element.getAnimations().some(animation => animation.transitionProperty === 'transform'));
  // Transitions retarget the currently displayed pose. Never clear to the rest
  // pose on pointerdown; that used to cut every rapid click short.
  for (const id of ['character', 'bubble-motion']) $(id).classList.remove('account-alarm-bounce');
  if (current?.visualPose?.moving !== true) {
    for (const id of ['character', 'bubble-motion']) $(id).classList.add('interaction-pressed');
    void $('character').offsetWidth; void $('bubble-motion').offsetWidth;
  }
  if (withSound) interactionSound.press();
  reveal();
  return true;
}
function releaseInteraction(withSound = true) {
  if (!interactionHeld) return;
  interactionHeld = false;
  const elements = [$('character'), $('bubble-motion')];
  // Like DSH, commit a same-frame tap before returning to rest. During an
  // existing rebound retain its displayed pose instead of snapping to squish.
  if (!interactionWasMoving && performance.now() - interactionPressedAt < 32 && current?.visualPose?.moving !== true) {
    for (const element of elements) element.style.transition = 'none';
    for (const element of elements) void element.offsetWidth;
    for (const element of elements) element.style.transition = '';
    for (const element of elements) void element.offsetWidth;
  }
  for (const element of elements) element.classList.remove('interaction-pressed');
  if (withSound) interactionSound.release();
}
function bounce(withSound = true) { if (interactionHeld) { reveal(); return; } pressInteraction(withSound); releaseInteraction(withSound); }
function render(value) {
  const initial = !current;
  const revision = Number.isSafeInteger(value.settingsRevision) ? value.settingsRevision : null;
  const olderSettings = revision !== null && revision < lastSettingsRevision;
  if (olderSettings && current) value = { ...value, settings: current.settings };
  if (revision !== null) lastSettingsRevision = Math.max(lastSettingsRevision, revision);
  const characterChanged = initial || value.characterUrl !== current.characterUrl;
  const bubbleChanged = initial || value.settings.showBubble !== current.settings.showBubble || value.settings.autoHideSeconds !== current.settings.autoHideSeconds;
  const phrasesChanged = initial || value.settings.phrases.length !== current.settings.phrases.length || value.settings.phrases.some((phrase, index) => phrase !== current.settings.phrases[index]);
  const modeChanged = initial || (!modeWritePending && !olderSettings && current.settings.mode !== value.settings.mode);
  const soundChanged = initial || value.settings.interactionSound !== current.settings.interactionSound;
  const languageChanged = initial || i18n?.normalizeLocale(value.settings.language) !== locale();
  if (languageChanged) {
    i18n?.setLocale(value.settings.language);
    tokenCompact = new Intl.NumberFormat(locale(), { notation:'compact', minimumSignificantDigits:5, maximumSignificantDigits:5 });
    tokenInteger = new Intl.NumberFormat(locale(), { maximumFractionDigits:0 });
  }
  current = value;
  if (soundChanged) interactionSound.stop();
  if (!value.settings.sound) interactionSound.stop();
  else if (soundChanged) interactionSound.prepare();
  if (characterChanged) void matchCharacterTheme(value);
  if (phrasesChanged) phraseIndex = -1;
  if (modeChanged) setMode(initial ? defaultBubblePage(value.settings) : value.settings.mode, false);
  else if (!visibleBubblePages().includes(mode)) setMode(defaultBubblePage(), false);
  else if (phrasesChanged && mode === 'phrase') nextPhrase();
  if (languageChanged && !modeChanged) {
    miniChat?.retranslate();
    $('bubble-label').textContent = bubblePageName(mode);
    $('bubble').setAttribute('aria-label', t('Antigravity {page}气泡', {page:$('bubble-label').textContent}));
    if (mode === 'phrase') renderPhrase();
    if (conversationVisible) {
      if (lastConversationChoices) {
        const selected = $('conversation-select').value, selectionMode = conversationSelectionMode;
        populateConversationChoices(lastConversationChoices);
        $('conversation-select').value = selected; conversationSelectionMode = selectionMode;
      }
      renderConversation(lastConversationResult, lastConversationLoading);
      $('bubble').title = t('点击气泡刷新对话状态；使用左右箭头翻页');
    }
  }
  updatePageNavigation();
  if ($('maid-image').src !== value.characterUrl) $('maid-image').src = value.characterUrl;
  $('maid-image').alt = value.characterName || t('桌面女仆形象');
  $('widget').classList.toggle('is-mirrored', value.settings.mirror);
  mirrorFlip?.setMirrored(value.settings.mirror, { initial });
  $('widget').classList.toggle('is-corner-peeking', value.cornerDock?.peeking === true);
  applyVisualPose(value);
  $('demo-label').hidden = !value.demo;
  const data = value.snapshot || {};
  const weather = value.weather || {};
  renderClock();
  renderWeather(weather);
  const weatherLive = ['live','demo'].includes(weather.status);
  const logLive = ['live','demo'].includes(data.status);
  $('connection').className = 'connection ' + (weatherLive || logLive ? 'live' : 'offline');
  const time = weather.updatedAt ? new Date(weather.updatedAt).toLocaleTimeString(locale(),{hour:'2-digit',minute:'2-digit'}) : '';
  const statusText = value.demo
    ? t('演示数据 · 预览星喵与天气样式')
    : weather.error
      ? t(weather.error)
      : weatherLive && time
        ? t('天气更新于 {time} · 点击气泡刷新', { time })
        : t('正在获取天气与本地状态…');
  $('connection').title = statusText;
  $('connection').setAttribute('aria-label', statusText);
  if (!conversationVisible && mode !== 'chat') $('bubble').title = statusText + '\n' + t('点击刷新，按住拖动；使用左右箭头切换内容');
  renderTokens('today-tokens', data.today?.tokens);
  $('today-detail').textContent = t(data.today ? data.today.complete === false ? '本机部分记录 · 汇总各端日志' : '本机日志 · 汇总各端记录' : '暂未取得用量数据');
  renderTokens('week-tokens', data.weekly?.tokens);
  $('week-detail').textContent = t(data.weekly ? data.weekly.complete === false ? '周一至今 · 本机部分记录汇总' : '周一至今 · 本机记录汇总' : '周一至今 · 暂未取得用量数据');
  $('week-view').title = t('按本地时间周一零点至今，汇总本机 Antigravity App / IDE / CLI 的对话日志。');
  renderTokens('last-tokens', data.lastTurn?.tokens);
  fitTokenLabels();
  fitPhraseText();
  $('last-detail').textContent = t(data.lastTurn ? '本机最近一轮 · 非金额账单' : '完成对话后在这里查看');
  if (data.accountChanged) initializedTurn = false;
  if (initializedTurn && data.lastTurn?.timestamp && data.lastTurn.timestamp !== lastTurnTimestamp) { notice(t('最近一轮消耗 {tokens} tokens', {tokens:compact(data.lastTurn.tokens)})); bounce(); }
  if (data.status !== 'connecting') { lastTurnTimestamp = data.lastTurn?.timestamp || null; initializedTurn = true; }
  if (bubbleChanged || characterChanged) reveal();
}
async function doRefresh() { $('refresh').animate([{rotate:'0deg'},{rotate:'360deg'}], {duration:650}); await window.maid.refresh(); if (current?.weather?.error && mode === 'weather') notice(current.weather.error); else reveal(); }
$('refresh').addEventListener('click', doRefresh);
$('conversation-select').addEventListener('change', () => inspectConversation($('conversation-select').value === '@auto' ? null : $('conversation-select').value));
$('conversation-select').addEventListener('focus', () => clearTimeout(hideTimer));
$('conversation-select').addEventListener('blur', reveal);
for (const [id, direction] of [['previous-page', -1], ['next-page', 1]]) {
  $(id).addEventListener('click', event => { event.stopPropagation(); navigateBubblePage(direction); });
}
let talkPointer = null;
$('talk').addEventListener('pointerdown', event => { if (event.button === 0 && talkPointer === null && pressInteraction()) { talkPointer = event.pointerId; $('talk').setPointerCapture(event.pointerId); } });
$('talk').addEventListener('pointerup', event => { if (event.button === 0 && talkPointer === event.pointerId) { talkPointer = null; releaseInteraction(); } });
function cancelTalkPointer() { if (talkPointer !== null) { talkPointer = null; releaseInteraction(); clearBounceMotion(); } }
$('talk').addEventListener('pointercancel', cancelTalkPointer);
$('talk').addEventListener('lostpointercapture', cancelTalkPointer);
window.addEventListener('blur', cancelTalkPointer);
$('talk').addEventListener('click', event => { if(!visibleBubblePages().includes('phrase')) notice('台词页已隐藏，可在设置中开启'); else if(mode === 'phrase' && !conversationVisible) nextPhrase(); else setMode('phrase'); if (event.detail === 0) bounce(); });
$('settings').addEventListener('click', () => window.maid.action('settings'));
$('hide').addEventListener('click', () => window.maid.action('hide'));
document.addEventListener('contextmenu', e => { e.preventDefault(); window.maid.action('settings'); });
let interactionKey = null;
function dismissCharacterFocus() { if (document.activeElement === $('character')) $('character').blur(); }
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && e.target === $('character')) { e.preventDefault(); interactionKey = null; releaseInteraction(); clearBounceMotion(); dismissCharacterFocus(); return; }
  if(e.target.closest('select,input,textarea,button')) return;
  if(e.key.toLowerCase() === 'q' || e.key === ' ' || (e.key === 'Enter' && e.target === $('character'))) { e.preventDefault(); if (!e.repeat && interactionKey === null && pressInteraction()) interactionKey = e.key.toLowerCase(); }
});
document.addEventListener('keyup', e => { if (interactionKey !== null && e.key.toLowerCase() === interactionKey) { e.preventDefault(); interactionKey = null; releaseInteraction(); } });
window.addEventListener('blur', () => { interactionKey = null; releaseInteraction(); clearBounceMotion(); dismissCharacterFocus(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { dismissNotices(); interactionKey = null; clearBounce(); dismissCharacterFocus(); } });
window.addEventListener('beforeunload', dismissNotices);
$('character').addEventListener('transitionend', event => {
  if (event.target === $('character') && event.propertyName === 'transform' && !interactionHeld) $('widget').classList.remove('drag-interaction');
});
for (const target of [$('character'), $('bubble')]) {
  let start, moved = false;
  target.addEventListener('pointerdown', e => { if(e.button !== 0 || start || e.target.closest('button,select,option,input,form')) return; start = {x:e.screenX,y:e.screenY,pointerId:e.pointerId,interaction:target.id === 'character' && pressInteraction()}; moved = false; target.setPointerCapture(e.pointerId); window.maid.drag('start'); });
  target.addEventListener('pointermove', e => { if(!start || start.pointerId !== e.pointerId) return; if(e.buttons === 0) { cancel(e); return; } if(Math.hypot(e.screenX-start.x,e.screenY-start.y)>4) { if(!moved) { if(start.interaction && interactionHeld) { $('widget').classList.add('drag-interaction'); for(const id of ['character','bubble-motion']) $(id).classList.add('interaction-pressed'); } clearBounceMotion(true); } moved=true; } if(moved) window.maid.drag('move'); });
  const finish = e => { if(!start || start.pointerId !== e.pointerId || e.button !== 0) return; const active=start; window.maid.drag('end'); start=null; if(active.interaction) releaseInteraction(); if(target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId); if(!moved) { if(target.id === 'bubble') { if(conversationVisible) void inspectConversation(); else void doRefresh(); } else if(mode==='phrase') nextPhrase(); } };
  const cancel = e => { if(start && start.pointerId === e.pointerId) { const active=start; window.maid.drag('end'); start=null; if(active.interaction) releaseInteraction(); clearBounceMotion(); if(target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId); } };
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', cancel);
  target.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', () => { if (start) cancel({pointerId:start.pointerId}); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && start) cancel({pointerId:start.pointerId}); });
}
let toolbarHideTimer;
let toolbarPointerInside = false;
function dismissToolbar() {
  clearTimeout(toolbarHideTimer); toolbarHideTimer = null;
  toolbarPointerInside = false;
  // Focus can also reveal the toolbar through :focus-visible. Clear both
  // visibility paths so an old button focus cannot pin it after departure.
  if (document.activeElement?.closest('.toolbar')) document.activeElement.blur();
  $('widget').classList.remove('toolbar-open');
}
function updateToolbarPointer(inside) {
  toolbarPointerInside = inside;
  if (inside) {
    clearTimeout(toolbarHideTimer); toolbarHideTimer = null;
    $('widget').classList.add('toolbar-open');
  } else if (!toolbarHideTimer && ($('widget').classList.contains('toolbar-open') || document.activeElement?.closest('.toolbar'))) {
    // Repeated movement outside must not postpone dismissal indefinitely.
    toolbarHideTimer = setTimeout(dismissToolbar, 600);
  }
}
document.addEventListener('keydown', e => {
  if (e.target.closest('.toolbar')) {
    clearTimeout(toolbarHideTimer); toolbarHideTimer = null;
    // Keyboard focus now owns visibility; Tab away must not leave a stale hover.
    if (!toolbarPointerInside) $('widget').classList.remove('toolbar-open');
  }
});
window.addEventListener('blur', dismissToolbar);
document.addEventListener('visibilitychange', () => { if (document.hidden) dismissToolbar(); });
document.addEventListener('pointermove', e => {
  const el = document.elementFromPoint(e.clientX,e.clientY), inside = !!el?.closest('.interactive');
  if (!interactionHeld && !el?.closest('#character')) dismissCharacterFocus();
  updateToolbarPointer(inside); window.maid.pointerRegion(inside);
});
document.documentElement.addEventListener('pointerleave', () => { if (!interactionHeld) dismissCharacterFocus(); updateToolbarPointer(false); window.maid.pointerRegion(false); });
$('character').addEventListener('pointerenter', reveal);
const initialState = window.MaidPresence.connect(window.maid, visible => { if (!visible) { dismissNotices(); interactionKey = null; clearBounce(); dismissCharacterFocus(); dismissToolbar(); } });
window.maid.onState(render); window.maid.onBounce(bounce); initialState.then(render);
window.MaidInputFocus?.connect({ window, document, maid: window.maid });
miniChat = window.MaidChatView?.mountMini({document,maid:window.maid,t,onFocus:()=>clearTimeout(hideTimer),onBlur:reveal});
renderClock();
setInterval(renderClock, 1000);
