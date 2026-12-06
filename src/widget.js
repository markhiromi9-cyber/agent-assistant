'use strict';
const i18n = window.MaidI18n;
const t = (source, params = {}) => i18n?.t(source, params) ?? source.replace(/\{(\w+)\}/g, (match, key) => Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match);
const locale = () => i18n?.getLocale() || 'zh-CN';
const $ = id => document.getElementById(id);
const mirrorFlip = window.MaidMirrorFlip?.create({ image: $('maid-image') });
let current, mode = 'weather', hideTimer, noticeTimer, phraseIndex = -1, lastTurnTimestamp, initializedTurn = false;
const modes = ['weather','desk','lyrics','tools','fun','pomodoro','conversation','today','week','lastTurn','phrase','chat'];
let activeFunTab = 'fortune';
let activeDeskTab = 'vitals';
let activeToolsTab = 'clipboard';
let fileDropHover = false;
let showingRollUntil = 0;
let petComboCount = 0, petComboResetTimer = null, pendingPets = 0, petFlushTimer = null;
const ambientAudio = window.MaidAmbientAudio?.create();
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
  return t(({weather:'时间与天气',desk:'小助手',lyrics:'歌词演唱',tools:'效率工具',fun:'游乐场',pomodoro:'番茄钟',conversation:'对话状态',today:'今日',week:'本周',lastTurn:'用量',phrase:'女仆',chat:'桌宠聊天'})[id] || '内容');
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
  if (mode === 'desk') renderDesk(current);
  if (mode === 'lyrics') renderLyrics(current, true);
  if (mode === 'tools') renderTools(current);
  if (mode === 'fun') renderFun(current?.fun);
  if (mode === 'pomodoro') renderPomodoro(current?.fun);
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
let singingSurfaceActive = false;
let singingManualOpen = false;
let singingDismissedGen = -1;
let singingLastTrackGen = -1;
let lastExternalLyricsStage = false;
let lastLyricsSurface = 'normal';

function isNormalBubbleInputFocused() {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  return Boolean(el.closest('#bubble') && el.matches('input,textarea,select'));
}

function shouldShowSingingBubble(value = current) {
  if (!value || value.settings?.showBubble === false || value.settings?.musicSync === false) return false;
  if (typeof value.lyricsSurface === 'string') {
    if (value.lyricsSurface !== 'inline') return false;
    if (isNormalBubbleInputFocused() || miniChat?.isExpanded) return false;
    return true;
  }
  if (value.externalLyricsStage === true) return false;
  const media = value.media || {};
  if (media.active !== true) return false;
  if (singingManualOpen) return true;
  if (media.status !== 'playing') return false;
  if (value.settings?.autoLyricsBubble === false) return false;
  if (!visibleBubblePages().includes('lyrics')) return false;
  const gen = Number(media.trackGeneration) || 0;
  if (singingDismissedGen === gen) return false;
  if (isNormalBubbleInputFocused() || miniChat?.isExpanded) return false;
  return true;
}

function syncBubbleSurface(value = current) {
  const externalStage = value?.lyricsSurface === 'floating' || value?.externalLyricsStage === true;
  const externalChanged = externalStage !== lastExternalLyricsStage;
  lastExternalLyricsStage = externalStage;
  const next = shouldShowSingingBubble(value);
  const changed = next !== singingSurfaceActive;
  singingSurfaceActive = next;
  const resolvedSurface = externalStage ? 'floating' : (singingSurfaceActive ? 'inline' : 'normal');
  const surfaceChanged = resolvedSurface !== lastLyricsSurface;
  lastLyricsSurface = resolvedSurface;

  $('widget')?.classList.toggle('is-singing-stage', singingSurfaceActive || externalStage);
  const enabled = value?.settings?.showBubble !== false;
  if (changed || externalChanged || surfaceChanged || singingSurfaceActive || externalStage) {
    setBubbleVisible(enabled);
  }
  if (externalStage || singingSurfaceActive) {
    clearTimeout(hideTimer);
  }
  if (changed) {
    if (singingSurfaceActive) {
      updateSingingStage(value, false);
      syncKaraokeLoop(value?.media?.status === 'playing');
    } else {
      syncKaraokeLoop(false);
      if (document.activeElement?.closest('#singing-bubble')) document.activeElement.blur();
      if (!externalStage) reveal();
    }
  } else if ((externalChanged || surfaceChanged) && resolvedSurface === 'normal') {
    reveal();
  }
}

function reveal() {
  clearTimeout(hideTimer);
  const enabled = current?.settings.showBubble !== false;
  setBubbleVisible(enabled);
  const singingLive = singingSurfaceActive && current?.media?.status === 'playing';
  if (enabled && !singingLive && current?.settings.autoHideSeconds && !miniChat?.isExpanded && document.activeElement !== $('todo-input') && document.activeElement !== $('lyrics-lang') && document.activeElement !== $('singing-lang')) {
    hideTimer = setTimeout(() => setBubbleVisible(false), current.settings.autoHideSeconds * 1000);
  }
}
function setBubbleVisible(visible) {
  if (!visible) miniChat?.setExpanded(false, false);
  const externalStage = current?.lyricsSurface === 'floating' || current?.externalLyricsStage === true;
  const showSinging = visible && singingSurfaceActive && !externalStage;
  const showNormal = visible && !singingSurfaceActive && !externalStage;
  const bubbleEl = $('bubble');
  const singingEl = $('singing-bubble');
  $('widget')?.classList.toggle('is-singing-stage', showSinging || externalStage);
  if (bubbleEl) {
    bubbleEl.classList.toggle('hidden-bubble', !showNormal);
    bubbleEl.inert = !showNormal;
    bubbleEl.setAttribute('aria-hidden', String(!showNormal));
  }
  if (singingEl) {
    singingEl.hidden = !showSinging;
    singingEl.classList.toggle('hidden-bubble', !showSinging);
    singingEl.inert = !showSinging;
    singingEl.setAttribute('aria-hidden', String(!showSinging));
  }
  document.querySelectorAll('.thought-dot').forEach(el => el.classList.toggle('hidden-dots', !showNormal));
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
    renderDesk(value);
    renderLyrics(value, true);
    renderTools(value);
    renderFun(value.fun);
    renderPomodoro(value.fun);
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
  preloadWalkSprites(value.walkUrls);
  preloadPounceSprite(value.pounceUrl);
  preloadMusicSprite(value.musicUrl);
  const statePouncing = (value.laser?.active === true && value.laser?.phase === 'pouncing') || Date.now() < pounceActiveUntil;
  $('maid-image').alt = value.characterName || t('桌面女仆形象');
  $('widget').classList.toggle('is-mirrored', value.settings.mirror);
  const activeWalkDir = (pounceSpriteActive || statePouncing) && (pounceDirection !== 0 || value.laser?.direction)
    ? (value.laser?.phase === 'pouncing' && value.laser.direction ? value.laser.direction : pounceDirection)
    : (value.laser?.active && value.laser.direction !== 0
      ? value.laser.direction
      : (value.wandering?.active === true && value.wandering.direction !== 0 ? value.wandering.direction : 0));
  const hasDirectionalSprite = (Array.isArray(value.walkUrls) && value.walkUrls.length > 0) || Boolean(value.pounceUrl);
  const walkFaceRight = activeWalkDir !== 0 && hasDirectionalSprite
    ? activeWalkDir > 0
    : value.settings.mirror;
  mirrorFlip?.setMirrored(walkFaceRight, { initial });
  $('widget').classList.toggle('is-corner-peeking', value.cornerDock?.peeking === true);
  applyVisualPose(value);
  $('demo-label').hidden = !value.demo;
  const data = value.snapshot || {};
  const weather = value.weather || {};
  renderClock();
  renderWeather(weather);
  renderDesk(value);
  renderLyrics(value);
  renderTools(value);
  renderFun(value.fun);
  renderPomodoro(value.fun);
  renderCompanionPresenceState(value);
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
$('talk').addEventListener('click', event => { if (current?.lyricsSurface && current.lyricsSurface !== 'normal') void window.maid.dismissLyricsStage?.(); else if (current?.externalLyricsStage) void window.maid.dismissLyricsStage?.(); if (singingSurfaceActive) { singingManualOpen = false; singingDismissedGen = Number(current?.media?.trackGeneration) || 0; syncBubbleSurface(current); } if(!visibleBubblePages().includes('phrase')) notice('台词页已隐藏，可在设置中开启'); else if(mode === 'phrase' && !conversationVisible) nextPhrase(); else setMode('phrase'); if (event.detail === 0) bounce(); });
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
for (const target of [$('character'), $('bubble'), $('singing-bubble')].filter(Boolean)) {
  let start, moved = false;
  target.addEventListener('pointerdown', e => { if(e.button !== 0 || start || e.target.closest('button,select,option,input,form')) return; start = {x:e.screenX,y:e.screenY,pointerId:e.pointerId,interaction:target.id === 'character' && pressInteraction()}; moved = false; target.setPointerCapture(e.pointerId); window.maid.drag('start'); });
  target.addEventListener('pointermove', e => { if(!start || start.pointerId !== e.pointerId) return; if(e.buttons === 0) { cancel(e); return; } if(Math.hypot(e.screenX-start.x,e.screenY-start.y)>4) { if(!moved) { if(start.interaction && interactionHeld) { $('widget').classList.add('drag-interaction'); for(const id of ['character','bubble-motion']) $(id).classList.add('interaction-pressed'); } clearBounceMotion(true); } moved=true; } if(moved) window.maid.drag('move'); });
  const finish = e => { if(!start || start.pointerId !== e.pointerId || e.button !== 0) return; const active=start; window.maid.drag('end'); start=null; if(active.interaction) releaseInteraction(); if(target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId); if(!moved) { if(target.id === 'singing-bubble') { reveal(); } else if(target.id === 'bubble') { if(conversationVisible) void inspectConversation(); else if(mode === 'desk' || mode === 'lyrics' || mode === 'tools' || mode === 'fun' || mode === 'pomodoro' || mode === 'chat') reveal(); else void doRefresh(); } else { handleCharacterPet(e); if(mode==='phrase') nextPhrase(); } } };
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
const RPS_EMOJI = { rock: '✊', scissors: '✌️', paper: '✋' };
const PARTICLE_PRESETS = {
  hearts: { glyphs: ['♥', '♡', '✦', '🐾'], colors: ['#e469a4', '#b47be8', '#ff87b8', '#7d68d6'], count: 6 },
  stars: { glyphs: ['✦', '★', '✧', '♪'], colors: ['#7d68d6', '#d49ef0', '#f4b441', '#67a6f0'], count: 7 },
  sparkle: { glyphs: ['✦', '🌿', '✧', '♥'], colors: ['#5db98f', '#89d4a9', '#b47be8', '#f4b441'], count: 8 },
  celebrate: { glyphs: ['✨', '★', '♥', '✦', '🎉'], colors: ['#e469a4', '#f4b441', '#6f64bf', '#55b992', '#64a8f2'], count: 13 },
  paw: { glyphs: ['🐾', '✦'], colors: ['#b47be8', '#d49ef0'], count: 1 },
  notes: { glyphs: ['♪', '♫', '♬', '♩'], colors: ['#e469a4', '#7d68d6', '#56a8e8', '#b47be8'], count: 2 },
  pounce: { glyphs: ['🐾', '✨', '★', '💥', '♥'], colors: ['#ff4b6e', '#ffd166', '#e469a4', '#7d68d6', '#ffffff'], count: 14 },
};

function spawnParticles(presetName = 'hearts', origin = null) {
  if (current?.settings?.petParticles === false) return;
  const layer = $('particle-layer');
  if (!layer) return;
  const preset = PARTICLE_PRESETS[presetName] || PARTICLE_PRESETS.hearts;
  const mirrored = $('widget').classList.contains('is-mirrored');
  const baseX = origin?.x ?? (mirrored ? 164 : 216);
  const baseY = origin?.y ?? 298;
  for (let i = 0; i < preset.count; i++) {
    const node = document.createElement('span');
    node.className = 'maid-particle';
    node.textContent = preset.glyphs[i % preset.glyphs.length];
    const jitterX = (Math.random() - 0.5) * 86;
    const jitterY = (Math.random() - 0.5) * 34;
    const dx = (Math.random() - 0.5) * 96;
    const dy = 48 + Math.random() * 58;
    const rot = (Math.random() - 0.5) * 44;
    const dur = 760 + Math.round(Math.random() * 340);
    node.style.left = `${Math.max(24, Math.min(356, baseX + jitterX))}px`;
    node.style.top = `${Math.max(40, Math.min(440, baseY + jitterY))}px`;
    node.style.color = preset.colors[i % preset.colors.length];
    node.style.fontSize = `${13 + Math.round(Math.random() * 6)}px`;
    node.style.setProperty('--p-dx', `${dx.toFixed(1)}px`);
    node.style.setProperty('--p-dy', `${dy.toFixed(1)}px`);
    node.style.setProperty('--p-rot', `${rot.toFixed(1)}deg`);
    node.style.setProperty('--p-dur', `${dur}ms`);
    layer.append(node);
    setTimeout(() => node.remove(), dur + 60);
  }
}

function flushPendingPets() {
  clearTimeout(petFlushTimer);
  petFlushTimer = null;
  if (pendingPets <= 0) return;
  const count = pendingPets;
  pendingPets = 0;
  void window.maid.funAction?.({ mode: 'pet', count }).catch(() => {});
}

function handleCharacterPet(event) {
  const scale = innerWidth / 380 || 1;
  const origin = event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
    ? { x: event.clientX / scale, y: Math.max(230, event.clientY / scale - 16) }
    : null;
  petComboCount += 1;
  clearTimeout(petComboResetTimer);
  petComboResetTimer = setTimeout(() => { petComboCount = 0; }, 1450);
  pendingPets += 1;
  if (!petFlushTimer) petFlushTimer = setTimeout(flushPendingPets, 450);
  if (petComboCount === 3) {
    spawnParticles('hearts', origin);
    showNotice(t('♥ ×3 星喵呼噜呼噜好开心喵～'));
  } else if (petComboCount === 8) {
    spawnParticles('stars', origin);
    $('character').classList.remove('combo-wiggle');
    void $('character').offsetWidth;
    $('character').classList.add('combo-wiggle');
    setTimeout(() => $('character').classList.remove('combo-wiggle'), 520);
    showNotice(t('呜哇 8 连戳！脆皮要转晕啦～ 💫'));
  } else if (petComboCount >= 15) {
    petComboCount = 0;
    spawnParticles('celebrate', origin);
    showNotice(t('🌟 15 连击达成！今日 Bug 退散大祝福！'));
  } else {
    spawnParticles('hearts', origin);
  }
}

function selectFunTab(tabId) {
  if (!['fortune', 'rps', 'pet'].includes(tabId)) return;
  activeFunTab = tabId;
  for (const id of ['fortune', 'rps', 'pet']) {
    const btn = $('fun-tab-' + id);
    const panel = $('fun-panel-' + id);
    const active = id === tabId;
    if (btn) { btn.classList.toggle('is-active', active); btn.setAttribute('aria-selected', String(active)); }
    if (panel) panel.hidden = !active;
  }
  reveal();
}

function renderFun(fun) {
  if (!fun) return;
  const en = locale() === 'en';
  const f = fun.fortune;
  if (f && $('fortune-tier')) {
    $('fortune-tier').textContent = en ? f.tierEn : f.tierZh;
    $('fortune-tier').style.background = f.tierColor || '';
    const doText = en ? f.doEn : f.doZh;
    const dontText = en ? f.dontEn : f.dontZh;
    $('fortune-dos').textContent = en ? `Do: ${doText} · Avoid: ${dontText}` : `宜：${doText} · 忌：${dontText}`;
    $('fortune-dos').title = $('fortune-dos').textContent;
    const useRoll = fun.lastRoll && Date.now() < showingRollUntil;
    $('fortune-text').textContent = useRoll
      ? (en ? fun.lastRoll.labelEn : fun.lastRoll.labelZh)
      : (en ? f.blessingEn : f.blessingZh);
  }
  const stats = fun.stats || {};
  if ($('rps-arena')) {
    if (fun.lastRps) {
      const r = fun.lastRps;
      const pIcon = RPS_EMOJI[r.playerChoice] || '✊';
      const mIcon = RPS_EMOJI[r.maidChoice] || '✊';
      const tag = r.outcome === 'win' ? t('你赢了！') : r.outcome === 'lose' ? t('星喵胜！') : t('平局！');
      $('rps-arena').textContent = `${pIcon} vs ${mIcon} · ${tag}`;
      $('rps-score').textContent = t('连胜 {s} · 胜 {w} / 负 {l} / 平 {d}', { s: stats.rpsStreak || 0, w: stats.rpsWins || 0, l: stats.rpsLosses || 0, d: stats.rpsDraws || 0 });
    } else {
      $('rps-arena').textContent = t('选一个和星喵猜拳喵！');
      $('rps-score').textContent = t('历史最佳连胜 {best} · 胜 {w} 局', { best: stats.rpsBestStreak || 0, w: stats.rpsWins || 0 });
    }
  }
  const aff = fun.affection;
  if (aff && $('pet-level')) {
    $('pet-level').textContent = `Lv.${aff.level}`;
    $('pet-title').textContent = en ? aff.titleEn : aff.titleZh;
    $('pet-xp-text').textContent = `${aff.levelXp}/${aff.nextLevelXp}`;
    $('pet-xp-bar').style.width = `${aff.progressPercent || 0}%`;
    $('pet-stats').textContent = t('摸头 {pats} · 投喂 {snacks} · 🍅 {pomo}', {
      pats: stats.pats || 0,
      snacks: stats.snacks || 0,
      pomo: stats.pomodoroTotal || 0,
    });
    if (stats.laserCatches > 0) {
      $('pet-stats').title = t('已扑住激光小红点 {n} 次 🐾', { n: stats.laserCatches });
    }
  }
  const laserBtn = $('fun-laser-toggle');
  if (laserBtn) {
    const on = current?.laser?.active === true;
    laserBtn.classList.toggle('is-active', on);
    laserBtn.textContent = t(on ? '⏹ 停红点' : '🔴 逗猫');
  }
}

function formatMmSs(totalSec) {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const m = String(Math.floor(safe / 60)).padStart(2, '0');
  const s = String(safe % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function renderPomodoro(fun) {
  const pomo = fun?.pomodoro;
  if (!pomo || !$('pomo-time')) return;
  let rem = pomo.remainingSec;
  if (pomo.status === 'running' && pomo.endsAt) {
    rem = Math.max(0, Math.ceil((pomo.endsAt - Date.now()) / 1000));
  }
  const timeStr = formatMmSs(rem);
  $('pomo-time').textContent = timeStr;
  const pct = pomo.durationSec > 0 ? Math.max(0, Math.min(100, ((pomo.durationSec - rem) / pomo.durationSec) * 100)) : 0;
  $('pomo-bar').style.width = `${pct}%`;
  const toggleBtn = $('pomo-toggle');
  if (pomo.status === 'running') toggleBtn.textContent = t('暂停');
  else if (pomo.status === 'paused') toggleBtn.textContent = t('继续');
  else toggleBtn.textContent = pomo.kind === 'break' ? t('开始摸鱼') : t('开始专注');
  $('pomo-count').textContent = `🍅 ×${fun?.stats?.pomodoroToday || 0}`;
  const mins = Math.round((pomo.durationSec || 1500) / 60);
  for (const btn of document.querySelectorAll('.pomo-preset')) {
    btn.classList.toggle('is-active', Number(btn.dataset.pomoMin) === mins);
  }
  const pill = $('weather-pomo-pill');
  if (pill) {
    const active = pomo.status === 'running' || pomo.status === 'paused';
    pill.hidden = !active;
    if (active) pill.textContent = `${pomo.kind === 'break' ? '☕' : '🍅'} ${timeStr}`;
  }
}

for (const btn of document.querySelectorAll('[data-fun-tab]')) {
  btn.addEventListener('click', event => { event.stopPropagation(); selectFunTab(btn.dataset.funTab); });
}
$('fun-reroll')?.addEventListener('click', async event => {
  event.stopPropagation(); showingRollUntil = 0;
  await window.maid.funAction?.({ mode: 'fortune', reroll: true });
});
$('fun-dice')?.addEventListener('click', async event => {
  event.stopPropagation(); showingRollUntil = Date.now() + 25000;
  await window.maid.funAction?.({ mode: 'dice', sides: 20 });
});
$('fun-coin')?.addEventListener('click', async event => {
  event.stopPropagation(); showingRollUntil = Date.now() + 25000;
  await window.maid.funAction?.({ mode: 'coin' });
});
$('fun-lunch')?.addEventListener('click', async event => {
  event.stopPropagation(); showingRollUntil = Date.now() + 25000;
  await window.maid.funAction?.({ mode: 'lunch' });
});
for (const btn of document.querySelectorAll('.rps-btn')) {
  btn.addEventListener('click', async event => {
    event.stopPropagation();
    await window.maid.funAction?.({ mode: 'rps', choice: btn.dataset.rps });
  });
}
$('fun-feed-fish')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'feed', snack: 'fish' });
});
$('fun-feed-catnip')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'feed', snack: 'catnip' });
});
$('fun-laser-toggle')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'laser' });
});
for (const btn of document.querySelectorAll('.pomo-preset')) {
  btn.addEventListener('click', async event => {
    event.stopPropagation();
    await window.maid.funAction?.({ mode: 'pomodoro-preset', minutes: Number(btn.dataset.pomoMin), kind: btn.dataset.pomoKind });
    reveal();
  });
}
$('pomo-toggle')?.addEventListener('click', async event => {
  event.stopPropagation();
  const status = current?.fun?.pomodoro?.status;
  if (status === 'running') await window.maid.funAction?.({ mode: 'pomodoro-pause' });
  else await window.maid.funAction?.({ mode: 'pomodoro-start' });
  reveal();
});
$('pomo-reset')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'pomodoro-reset' });
  reveal();
});
$('weather-pomo-pill')?.addEventListener('click', event => {
  event.stopPropagation();
  if (visibleBubblePages().includes('pomodoro')) setMode('pomodoro');
});

function selectDeskTab(tabId) {
  if (!['vitals', 'media', 'ambient', 'todo'].includes(tabId)) return;
  activeDeskTab = tabId;
  for (const id of ['vitals', 'media', 'ambient', 'todo']) {
    const btn = $('desk-tab-' + id);
    const panel = $('desk-panel-' + id);
    const active = id === tabId;
    if (btn) { btn.classList.toggle('is-active', active); btn.setAttribute('aria-selected', String(active)); }
    if (panel) panel.hidden = !active;
  }
  reveal();
}

function formatUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return t('运行 {d}天 {h}h', { d, h });
  return t('运行 {h}h {m}m', { h, m: String(m).padStart(2, '0') });
}

function renderAmbientUi() {
  const st = ambientAudio?.getState() || { playing: false, presetId: 'rain', volume: 0.35 };
  for (const btn of document.querySelectorAll('.ambient-btn')) {
    const selected = btn.dataset.ambient === st.presetId;
    btn.classList.toggle('is-selected', selected);
    btn.classList.toggle('is-playing', selected && st.playing);
  }
  if ($('ambient-toggle')) $('ambient-toggle').textContent = t(st.playing ? '停止' : '播放');
  if ($('ambient-volume') && !$('ambient-volume').matches(':focus')) $('ambient-volume').value = String(st.volume);
  if ($('ambient-vol-val')) $('ambient-vol-val').textContent = `${Math.round(st.volume * 100)}%`;
  const pill = $('weather-ambient-pill');
  if (pill) {
    pill.hidden = !st.playing;
    if (st.playing) {
      const icons = { rain: '🌧️', ocean: '🌊', fire: '🔥', cafe: '☕' };
      pill.textContent = `${icons[st.presetId] || '🎧'}`;
    }
  }
}

let wanderPawTimer = null;
let walkSpriteTimer = null;
let walkSpritePlaying = false;
let walkSpriteFrame = 0;
let walkSpriteSpeedMs = 0;
let preloadedWalkKey = '';
const preloadedWalkCache = [];
let preloadedPounceUrl = '';
let preloadedPounceImg = null;
let preloadedMusicUrl = '';
let preloadedMusicImg = null;
let pounceSpriteActive = false;
let pounceActiveUntil = 0;
let pounceDirection = -1;
let pounceEndTimer = null;
let musicSpriteEligible = false;

function preloadPounceSprite(url) {
  const next = typeof url === 'string' ? url : '';
  if (next === preloadedPounceUrl) return;
  preloadedPounceUrl = next;
  preloadedPounceImg = null;
  if (!next) return;
  const img = new Image();
  img.decoding = 'async';
  img.src = next;
  preloadedPounceImg = img;
}

function preloadMusicSprite(url) {
  const next = typeof url === 'string' ? url : '';
  if (next === preloadedMusicUrl) return;
  preloadedMusicUrl = next;
  preloadedMusicImg = null;
  if (!next) return;
  const img = new Image();
  img.decoding = 'async';
  img.src = next;
  preloadedMusicImg = img;
}

function applyResolvedSprite(value = current) {
  const img = $('maid-image');
  if (!img || !value) return;
  const laserPouncing = pounceSpriteActive || (value.laser?.active === true && value.laser?.phase === 'pouncing') || Date.now() < pounceActiveUntil;
  let targetUrl = value.characterUrl || '';
  if (laserPouncing && value.pounceUrl) {
    targetUrl = value.pounceUrl;
  } else if (walkSpritePlaying && Array.isArray(value.walkUrls) && value.walkUrls.length > 0) {
    targetUrl = value.walkUrls[walkSpriteFrame % value.walkUrls.length];
  } else if (musicSpriteEligible && value.musicUrl) {
    targetUrl = value.musicUrl;
  }
  if (targetUrl && img.src !== targetUrl) {
    img.src = targetUrl;
  }
}

function stopWalkSpriteTimerOnly() {
  if (!walkSpritePlaying) return;
  clearInterval(walkSpriteTimer);
  walkSpriteTimer = null;
  walkSpritePlaying = false;
  walkSpriteSpeedMs = 0;
  walkSpriteFrame = 0;
}

function triggerLaserPounce(direction, { withParticles = true } = {}) {
  const dir = direction === 1 ? 1 : direction === -1 ? -1 : (current?.laser?.direction || ($('widget').classList.contains('is-mirrored') ? 1 : -1));
  pounceDirection = dir >= 0 ? 1 : -1;
  pounceActiveUntil = Date.now() + 1060;
  pounceSpriteActive = true;
  clearTimeout(pounceEndTimer);
  stopWalkSpriteTimerOnly();

  const img = $('maid-image');
  if (current?.pounceUrl && img) {
    if (img.src !== current.pounceUrl) img.src = current.pounceUrl;
    mirrorFlip?.setMirrored(pounceDirection > 0, { initial: false });
  }
  const char = $('character');
  if (char) {
    char.style.setProperty('--pounce-dir', String(pounceDirection));
    char.classList.remove('laser-pounce');
    void char.offsetWidth;
    char.classList.add('laser-pounce');
  }
  $('widget').classList.add('is-laser-pouncing');

  const wave = $('pounce-shockwave');
  if (wave) {
    wave.classList.toggle('is-right', pounceDirection > 0);
    wave.classList.remove('is-bursting');
    void wave.offsetWidth;
    wave.classList.add('is-bursting');
  }
  if (withParticles) {
    spawnParticles('pounce', { x: pounceDirection > 0 ? 278 : 104, y: 392 });
  }
  const badge = $('maid-status-badge');
  if (badge && !fileDropHover) {
    badge.textContent = t('🎯 扑中啦！');
    badge.hidden = false;
  }
  pounceEndTimer = setTimeout(() => {
    pounceEndTimer = null;
    pounceActiveUntil = 0;
    pounceSpriteActive = false;
    $('character')?.classList.remove('laser-pounce');
    $('pounce-shockwave')?.classList.remove('is-bursting');
    $('widget').classList.remove('is-laser-pouncing');
    if (current) renderCompanionPresenceState(current);
  }, 1070);
}

function preloadWalkSprites(urls) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : [];
  const key = list.join('|');
  if (key === preloadedWalkKey) return;
  preloadedWalkKey = key;
  preloadedWalkCache.length = 0;
  for (const url of list) {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    preloadedWalkCache.push(img);
  }
}

function syncWalkSpriteAnimation(value, movingOnFoot, sprinting = false) {
  const walkUrls = Array.isArray(value?.walkUrls) ? value.walkUrls.filter(Boolean) : [];
  const shouldPlay = movingOnFoot && walkUrls.length > 0;
  $('widget').classList.toggle('has-walk-sprites', shouldPlay);
  const speedMap = { slow: 210, cozy: 155, lively: 115 };
  const frameMs = sprinting ? 95 : (speedMap[value?.settings?.wanderSpeed] || 155);

  if (shouldPlay) {
    if (!walkSpritePlaying || walkSpriteSpeedMs !== frameMs) {
      clearInterval(walkSpriteTimer);
      walkSpritePlaying = true;
      walkSpriteSpeedMs = frameMs;
      walkSpriteFrame = walkSpriteFrame % walkUrls.length;
      applyResolvedSprite(value);
      walkSpriteTimer = setInterval(() => {
        const activeUrls = Array.isArray(current?.walkUrls) ? current.walkUrls.filter(Boolean) : [];
        if (document.hidden || !walkSpritePlaying || !activeUrls.length) return;
        walkSpriteFrame = (walkSpriteFrame + 1) % activeUrls.length;
        applyResolvedSprite(current);
      }, frameMs);
    }
  } else if (walkSpritePlaying) {
    stopWalkSpriteTimerOnly();
    applyResolvedSprite(value);
  }
}

let wanderPawIntervalMs = 0;
function syncWanderPawTrail(active, fast = false) {
  const intervalMs = fast ? 520 : 960;
  if (active && (!wanderPawTimer || wanderPawIntervalMs !== intervalMs)) {
    clearInterval(wanderPawTimer);
    wanderPawIntervalMs = intervalMs;
    wanderPawTimer = setInterval(() => {
      const moving = current?.laser?.phase === 'chasing' || current?.wandering?.active === true;
      if (document.hidden || !moving) return;
      const mirrored = $('widget').classList.contains('is-mirrored');
      const footX = mirrored ? 155 : 225;
      const dir = (current?.laser?.active ? current.laser.direction : current?.wandering?.direction) || 1;
      const trailOffset = dir > 0 ? -34 : 34;
      spawnParticles('paw', { x: footX + trailOffset, y: 446 });
    }, intervalMs);
  } else if (!active && wanderPawTimer) {
    clearInterval(wanderPawTimer);
    wanderPawTimer = null;
    wanderPawIntervalMs = 0;
  }
}

const reducedMotionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const beatState = {
  active: false,
  bpm: 112,
  anchorRate: 112 / 60,
  anchorPhase: 0,
  anchorPerfMs: 0,
  anchorGen: -1,
  confidence: 0,
  silent: true,
  hasLiveAudio: false,
  lastPacketPerfMs: 0,
  q: 0,
  v: 112 / 60,
  gain: 0,
  lastFramePerfMs: 0,
  rafId: null,
  lastNoteAt: 0,
  bandsTarget: new Float32Array(12),
  bandsDisplay: new Float32Array(12),
  hasBands: false,
};

function resetMediaSpectrum() {
  const spec = $('media-spectrum');
  if (!spec) return;
  spec.classList.add('is-idle');
  for (let i = 0; i < 12 && i < spec.children.length; i++) {
    beatState.bandsDisplay[i] = 0;
    spec.children[i].style.transform = 'scaleY(0.12)';
  }
}

function paintMediaSpectrum(dt, freshLive) {
  const spec = $('media-spectrum');
  if (!spec || spec.hidden) return;
  const active = freshLive && beatState.hasBands && !beatState.silent;
  spec.classList.toggle('is-idle', !active);
  for (let i = 0; i < 12 && i < spec.children.length; i++) {
    const goal = active ? beatState.bandsTarget[i] : 0;
    const cur = beatState.bandsDisplay[i];
    const tau = goal > cur ? 0.045 : 0.14;
    const next = cur + (goal - cur) * (1 - Math.exp(-dt / tau));
    beatState.bandsDisplay[i] = next < 0.004 ? 0 : next;
    const scale = 0.12 + beatState.bandsDisplay[i] * 0.88;
    spec.children[i].style.transform = `scaleY(${scale.toFixed(3)})`;
  }
}

function resetBeatStage() {
  const stage = $('beat-stage');
  if (!stage) return;
  stage.style.setProperty('--beat-rot', '0deg');
}

function updateLyricsBpmBadge() {
  const badge = $('lyrics-bpm');
  if (!badge) return;
  const fresh = beatState.hasLiveAudio && (performance.now() - beatState.lastPacketPerfMs) < 3500;
  const show = beatState.active && fresh && !beatState.silent && beatState.confidence >= 0.2 && beatState.bpm >= 60 && beatState.bpm <= 190;
  badge.hidden = !show;
  if (show) {
    const label = `${Math.round(beatState.bpm)} BPM`;
    if (badge.textContent !== label) badge.textContent = label;
  }
}

function handleBeatPacket(packet) {
  if (!packet || typeof packet !== 'object') return;
  const nowPerf = performance.now();
  const nextBpm = Number(packet.bpm);
  if (Number.isFinite(nextBpm) && nextBpm >= 60 && nextBpm <= 190) {
    beatState.bpm = nextBpm;
  }
  const nextRate = Number(packet.rate);
  beatState.anchorRate = Number.isFinite(nextRate) && nextRate > 0.6 && nextRate < 4.2
    ? nextRate
    : (beatState.bpm / 60);
  const conf = Number(packet.confidence);
  beatState.confidence = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0;
  beatState.silent = packet.silent === true;
  beatState.hasLiveAudio = true;
  beatState.lastPacketPerfMs = nowPerf;
  if (Array.isArray(packet.bands) && packet.bands.length === 12) {
    beatState.hasBands = true;
    for (let i = 0; i < 12; i++) {
      const v = Number(packet.bands[i]);
      beatState.bandsTarget[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
  } else {
    beatState.hasBands = false;
    beatState.bandsTarget.fill(0);
  }

  const beatPos = Number(packet.beat);
  const gen = Number.isFinite(Number(packet.gen)) ? Number(packet.gen) : 0;
  if (Number.isFinite(beatPos)) {
    beatState.anchorPhase = beatPos;
    beatState.anchorPerfMs = nowPerf;
    if (beatState.anchorGen !== gen || beatState.gain < 0.02) {
      beatState.anchorGen = gen;
      if (beatState.gain < 0.02) {
        beatState.q = beatPos;
        beatState.v = beatState.anchorRate;
      }
    }
  }

  // Spawn floating notes gently on credible beats (never alters sway pose!)
  if (packet.hit && !beatState.silent && beatState.active && !document.hidden && !reducedMotionQuery?.matches) {
    const wallNow = Date.now();
    if (wallNow - beatState.lastNoteAt > 1150) {
      beatState.lastNoteAt = wallNow;
      const mirrored = $('widget').classList.contains('is-mirrored');
      spawnParticles('notes', { x: mirrored ? 136 : 244, y: 274 });
    }
  }
  updateLyricsBpmBadge();
}

function tickBeatFrame(nowPerf) {
  beatState.rafId = null;
  if (!beatState.active || document.hidden || reducedMotionQuery?.matches) {
    resetBeatStage();
    return;
  }
  const dt = beatState.lastFramePerfMs
    ? Math.min(0.05, Math.max(0.004, (nowPerf - beatState.lastFramePerfMs) / 1000))
    : 0.016;
  beatState.lastFramePerfMs = nowPerf;

  const packetAgeSec = beatState.hasLiveAudio ? Math.max(0, (nowPerf - beatState.lastPacketPerfMs) / 1000) : 99;
  const freshLive = beatState.hasLiveAudio && packetAgeSec < 2.2;

  // Strictly positive monotonic angular velocity PLL (zero backward jumps, zero kick jitter!)
  let vTarget = beatState.bpm / 60;
  if (freshLive && !beatState.silent) {
    const anchorAge = Math.max(0, (nowPerf - beatState.anchorPerfMs) / 1000);
    const projectedP = beatState.anchorPhase + beatState.anchorRate * anchorAge;
    const err = projectedP - beatState.q;
    if (Math.abs(err) > 4.0 && beatState.gain < 0.04) {
      beatState.q = projectedP;
    } else {
      const maxTrim = 0.08 * beatState.anchorRate;
      const trim = Math.max(-maxTrim, Math.min(maxTrim, err / 0.65));
      vTarget = beatState.anchorRate + trim;
    }
  }
  vTarget = Math.max(0.8, Math.min(3.4, vTarget));
  beatState.v += (vTarget - beatState.v) * (1 - Math.exp(-dt / 0.22));
  beatState.q += beatState.v * dt;

  // Steady gain while audible (no mid-stroke loudness trembling!), smooth settle on silence
  let targetGain = 0;
  if (freshLive) {
    targetGain = beatState.silent ? 0 : 1;
  } else if (!beatState.hasLiveAudio) {
    // Demo mode / fallback before first real packet arrives
    targetGain = 1;
  }
  const gainTau = targetGain > beatState.gain ? 0.35 : 0.55;
  beatState.gain += (targetGain - beatState.gain) * (1 - Math.exp(-dt / gainTau));

  const stage = $('beat-stage');
  if (stage) {
    // Pure, silky left-right pendulum sway only: alternates -2.5° and +2.5° on each beat!
    const rotDeg = -2.5 * beatState.gain * Math.cos(Math.PI * beatState.q);
    stage.style.setProperty('--beat-rot', `${rotDeg.toFixed(3)}deg`);
  }
  paintMediaSpectrum(dt, freshLive);
  updateLyricsBpmBadge();
  beatState.rafId = requestAnimationFrame(tickBeatFrame);
}

function syncBeatMotionLoop(active) {
  const shouldRun = Boolean(active) && !reducedMotionQuery?.matches;
  beatState.active = shouldRun;
  if (shouldRun) {
    if (!beatState.rafId) {
      beatState.lastFramePerfMs = 0;
      beatState.rafId = requestAnimationFrame(tickBeatFrame);
    }
  } else {
    if (beatState.rafId) {
      cancelAnimationFrame(beatState.rafId);
      beatState.rafId = null;
    }
    beatState.gain = 0;
    beatState.lastFramePerfMs = 0;
    resetBeatStage();
    resetMediaSpectrum();
  }
  updateLyricsBpmBadge();
}

let musicNoteTimer = null;
function syncMusicNoteParticles(active) {
  if (active && !musicNoteTimer) {
    musicNoteTimer = setInterval(() => {
      if (document.hidden || current?.settings?.musicSync === false || current?.media?.status !== 'playing') return;
      const wallNow = Date.now();
      if (wallNow - beatState.lastNoteAt < 1350) return;
      if (beatState.hasLiveAudio && (performance.now() - beatState.lastPacketPerfMs) < 2500 && beatState.silent) return;
      beatState.lastNoteAt = wallNow;
      const mirrored = $('widget').classList.contains('is-mirrored');
      spawnParticles('notes', { x: mirrored ? 136 : 244, y: 274 });
    }, 1750);
  } else if (!active && musicNoteTimer) {
    clearInterval(musicNoteTimer);
    musicNoteTimer = null;
  }
}

function renderMedia(value) {
  const enabled = value?.settings?.musicSync !== false;
  const media = value?.media || {};
  const active = enabled && media.active === true;
  const playing = active && media.status === 'playing';
  const pill = $('weather-media-pill');
  if (pill) {
    pill.hidden = !playing;
    if (playing) {
      const label = media.title || media.appName || t('播放中');
      pill.textContent = `🎵 ${label}`;
      pill.title = [media.title, media.artist, media.appName].filter(Boolean).join(' · ') || t('正在播放音乐，点击切歌或暂停');
    }
  }
  if ($('media-eq')) $('media-eq').classList.toggle('is-playing', playing);
  if ($('media-title')) {
    const title = active ? (media.title || media.appName || t('正在播放')) : t(enabled ? '暂无正在播放的音乐' : '系统音乐联动已关闭');
    $('media-title').textContent = title;
    $('media-title').title = title;
  }
  if ($('media-artist')) {
    const sub = active
      ? ([media.artist, media.appName].filter(Boolean).join(' · ') || t(playing ? '正在播放' : '已暂停'))
      : t(enabled ? '打开网易云 / QQ音乐 / Spotify 即可联动' : '可在「设置 → 交互与声音」重新开启');
    $('media-artist').textContent = sub;
    $('media-artist').title = sub;
  }
  if ($('media-toggle')) {
    $('media-toggle').textContent = playing ? '⏸' : '▶';
    $('media-toggle').disabled = !active || media.canToggle === false;
  }
  if ($('media-prev')) $('media-prev').disabled = !active || media.canPrevious === false;
  if ($('media-next')) $('media-next').disabled = !active || media.canNext === false;
}

function renderCompanionPresenceState(value) {
  const sleeping = value?.sleeping === true;
  const working = value?.agentActivity?.status === 'working';
  const laserActive = value?.laser?.active === true;
  const laserPhasePouncing = laserActive && value?.laser?.phase === 'pouncing';
  const laserPouncing = laserPhasePouncing || Date.now() < pounceActiveUntil;
  if (laserPhasePouncing && !pounceSpriteActive) {
    triggerLaserPounce(value?.laser?.direction || -1, { withParticles: false });
  } else if (!laserPouncing && pounceSpriteActive) {
    clearTimeout(pounceEndTimer);
    pounceEndTimer = null;
    pounceSpriteActive = false;
    $('character')?.classList.remove('laser-pounce');
    $('pounce-shockwave')?.classList.remove('is-bursting');
  }
  const laserChasing = laserActive && value?.laser?.phase === 'chasing' && !laserPouncing;
  const laserWatching = laserActive && value?.laser?.phase === 'watching' && !laserPouncing;
  const movingOnFoot = !laserPouncing && (laserChasing || (value?.wandering?.active === true && !sleeping));
  const musicDancing = value?.settings?.musicSync !== false && value?.media?.status === 'playing' && !sleeping && !laserActive && !laserPouncing && !movingOnFoot;
  musicSpriteEligible = musicDancing;
  const typingKpm = value?.settings?.typingRhythm !== false ? (Number(value?.typing?.kpm) || 0) : 0;
  const typingLevel = value?.typing?.level || 'idle';
  const typingRhythm = typingKpm >= 25 && !sleeping && !laserActive && !laserPouncing && !movingOnFoot && !musicDancing;
  $('widget').classList.toggle('is-sleeping', sleeping && !laserActive && !laserPouncing);
  $('widget').classList.toggle('is-agent-working', working && !sleeping && !laserActive && !laserPouncing);
  $('widget').classList.toggle('is-wandering', movingOnFoot);
  $('widget').classList.toggle('is-laser-watching', laserWatching);
  $('widget').classList.toggle('is-laser-pouncing', laserPouncing);
  $('widget').classList.toggle('is-music-dancing', musicDancing);
  $('widget').classList.toggle('is-typing-rhythm', typingRhythm);
  $('widget').classList.toggle('is-typing-fast', typingRhythm && typingLevel === 'fast');
  $('widget').classList.toggle('is-typing-blazing', typingRhythm && typingLevel === 'blazing');
  syncWalkSpriteAnimation(value, movingOnFoot, laserChasing);
  applyResolvedSprite(value);
  syncBeatMotionLoop(musicDancing);
  syncWanderPawTrail(movingOnFoot, laserChasing);
  syncMusicNoteParticles(musicDancing);
  const badge = $('maid-status-badge');
  if (!badge) return;
  if (fileDropHover) {
    badge.textContent = t('🐟 丢给我吃掉？（移入回收站）');
    badge.hidden = false;
  } else if (laserPouncing) {
    badge.textContent = t('🎯 扑中啦！');
    badge.hidden = false;
  } else if (laserWatching) {
    badge.textContent = t('🔴 放低一点喵！');
    badge.hidden = false;
  } else if (working && !laserActive) {
    badge.textContent = value.agentActivity?.tool ? t('⚡ {tool}…', { tool: value.agentActivity.tool }) : t('⚡ 思考工作中…');
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function renderDesk(value) {
  if (!value) return;
  const v = value.vitals;
  if (v && $('vital-cpu-bar')) {
    const cpu = Math.max(0, Math.min(100, Number(v.cpuPercent) || 0));
    const mem = Math.max(0, Math.min(100, Number(v.memPercent) || 0));
    $('vital-cpu-bar').style.width = `${cpu}%`;
    $('vital-cpu-bar').className = cpu >= 90 ? 'is-hot' : cpu >= 75 ? 'is-warm' : '';
    $('vital-cpu-val').textContent = `${cpu}%`;
    $('vital-mem-bar').style.width = `${mem}%`;
    $('vital-mem-bar').className = mem >= 90 ? 'is-hot' : mem >= 80 ? 'is-warm' : '';
    $('vital-mem-val').textContent = `${v.memUsedGb}/${v.memTotalGb}G`;
    $('vital-uptime').textContent = formatUptime(v.uptimeSeconds);
    const pill = $('vital-agent-pill');
    const working = value.agentActivity?.status === 'working';
    const listening = value.settings?.musicSync !== false && value.media?.status === 'playing';
    const typingActive = value.settings?.typingRhythm !== false && (Number(value.typing?.kpm) || 0) >= 25;
    pill.classList.toggle('is-working', working);
    pill.textContent = value.laser?.active
      ? t('🔴 追红点中')
      : working
        ? (value.agentActivity?.tool === 'Codex' ? t('⚡ Codex 工作中') : t('⚡ 工作中'))
        : value.sleeping
          ? t('💤 打盹中')
          : value.wandering?.active
            ? t('🐾 溜达中')
            : listening
              ? t('🎵 听歌中')
              : typingActive
                ? t('⌨️ 敲码中')
                : t('✨ 待命中');
  }
  renderMedia(value);
  renderAmbientUi();
  const listEl = $('todo-list');
  if (listEl) {
    const todos = Array.isArray(value.fun?.todos) ? value.fun.todos : [];
    listEl.replaceChildren();
    if (!todos.length) {
      const empty = document.createElement('div');
      empty.className = 'todo-empty';
      empty.textContent = t('暂无待办，记一条小任务吧～');
      listEl.append(empty);
    } else {
      for (const item of todos) {
        const row = document.createElement('div');
        row.className = 'todo-item' + (item.done ? ' is-done' : '');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = item.done === true;
        cb.addEventListener('change', async event => {
          event.stopPropagation();
          await window.maid.funAction?.({ mode: 'todo-toggle', id: item.id });
          reveal();
        });
        const label = document.createElement('span');
        label.textContent = item.text;
        label.title = item.text;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'todo-del';
        del.textContent = '×';
        del.title = t('删除');
        del.addEventListener('click', async event => {
          event.stopPropagation();
          await window.maid.funAction?.({ mode: 'todo-remove', id: item.id });
          reveal();
        });
        row.append(cb, label, del);
        listEl.append(row);
      }
    }
  }
}

for (const btn of document.querySelectorAll('[data-desk-tab]')) {
  btn.addEventListener('click', event => { event.stopPropagation(); selectDeskTab(btn.dataset.deskTab); });
}

function selectToolsTab(tabId) {
  if (!['clipboard', 'typing', 'ocr'].includes(tabId)) return;
  activeToolsTab = tabId;
  for (const id of ['clipboard', 'typing', 'ocr']) {
    const btn = $('tools-tab-' + id);
    const panel = $('tools-panel-' + id);
    const active = id === tabId;
    if (btn) { btn.classList.toggle('is-active', active); btn.setAttribute('aria-selected', String(active)); }
    if (panel) panel.hidden = !active;
  }
  reveal();
}

function renderClipboard(value) {
  const listEl = $('clip-list');
  if (!listEl) return;
  const enabled = value?.settings?.clipboardHistory !== false;
  const items = enabled && Array.isArray(value?.clipboard) ? value.clipboard : [];
  if ($('clip-count')) $('clip-count').textContent = enabled ? `${items.length} / 15` : t('已关闭');
  const clearBtn = $('clip-clear');
  if (clearBtn) clearBtn.disabled = !enabled || !items.some(it => !it.pinned);
  listEl.replaceChildren();
  if (!enabled) {
    const empty = document.createElement('div');
    empty.className = 'clip-empty';
    empty.textContent = t('剪贴板历史管家已关闭，可在「设置 → 交互与声音」开启');
    listEl.append(empty);
    return;
  }
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'clip-empty';
    empty.textContent = t('复制任意文本即可自动收录（仅存内存，自动跳过密钥）');
    listEl.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'clip-item' + (item.pinned ? ' is-pinned' : '');
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'clip-pin';
    pin.textContent = '📌';
    pin.title = t(item.pinned ? '取消置顶' : '置顶');
    pin.setAttribute('aria-label', pin.title);
    pin.addEventListener('click', async event => {
      event.stopPropagation();
      await window.maid.funAction?.({ mode: 'clip-pin', id: item.id });
      reveal();
    });
    const textBtn = document.createElement('button');
    textBtn.type = 'button';
    textBtn.className = 'clip-text';
    textBtn.textContent = item.preview || '';
    textBtn.title = t('点击复制：{text}', { text: item.preview || '' });
    textBtn.addEventListener('click', async event => {
      event.stopPropagation();
      await window.maid.funAction?.({ mode: 'clip-copy', id: item.id });
      reveal();
    });
    const trBtn = document.createElement('button');
    trBtn.type = 'button';
    trBtn.className = 'clip-tr';
    trBtn.textContent = '🌐';
    trBtn.title = t('翻译此条');
    trBtn.setAttribute('aria-label', trBtn.title);
    trBtn.addEventListener('click', async event => {
      event.stopPropagation();
      selectToolsTab('ocr');
      await window.maid.funAction?.({ mode: 'ocr-translate', clipId: item.id });
      reveal();
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'clip-del';
    del.textContent = '×';
    del.title = t('删除');
    del.setAttribute('aria-label', del.title);
    del.addEventListener('click', async event => {
      event.stopPropagation();
      await window.maid.funAction?.({ mode: 'clip-remove', id: item.id });
      reveal();
    });
    row.append(pin, textBtn, trBtn, del);
    listEl.append(row);
  }
}

function renderTyping(value) {
  const kpmEl = $('typing-kpm');
  if (!kpmEl) return;
  const enabled = value?.settings?.typingRhythm !== false;
  const data = value?.typing || {};
  const en = locale() === 'en';
  const kpm = enabled ? Math.max(0, Math.round(Number(data.kpm) || 0)) : 0;
  kpmEl.textContent = String(kpm);
  const levelEl = $('typing-level');
  const level = enabled ? (data.level || 'idle') : 'idle';
  if (levelEl) {
    levelEl.textContent = enabled
      ? (en ? (data.labelEn || '☕ Idle') : (data.labelZh || '☕ 休息待机'))
      : t('已关闭');
    levelEl.className = 'typing-level' + (level === 'blazing' ? ' is-blazing' : level === 'fast' ? ' is-fast' : '');
  }
  const barsEl = $('typing-bars');
  if (barsEl) {
    const rawBars = Array.isArray(data.bars) && data.bars.length === 12 ? data.bars : new Array(12).fill(0);
    if (barsEl.childElementCount !== 12) {
      barsEl.replaceChildren(...Array.from({ length: 12 }, () => document.createElement('i')));
    }
    barsEl.classList.toggle('is-blazing', enabled && level === 'blazing');
    for (let i = 0; i < 12; i++) {
      const pct = enabled ? Math.max(8, Math.min(100, Math.round(Number(rawBars[i]) || 0))) : 8;
      barsEl.children[i].style.height = `${pct}%`;
    }
  }
  const statsEl = $('typing-stats');
  if (statsEl) {
    const todayKeys = Number(data.todayKeys) || 0;
    const peakKpm = Number(data.peakKpm) || 0;
    statsEl.textContent = enabled
      ? t('今日 {today} 次 · 峰值 {peak} KPM', { today: tokenInteger.format(todayKeys), peak: peakKpm })
      : t('可在「设置 → 交互与声音」开启');
  }
  if ($('typing-reset')) $('typing-reset').disabled = !enabled || !(Number(data.todayKeys) > 0);
}

function renderOcr(value) {
  const box = $('ocr-result');
  if (!box) return;
  const o = value?.ocr || {};
  const busy = o.busy === true;
  const hasSource = Boolean(o.sourceText);
  const hasTranslated = Boolean(o.translatedText);
  const hasError = Boolean(o.error);

  const emptyEl = $('ocr-empty');
  const metaEl = $('ocr-meta');
  const srcEl = $('ocr-source');
  const trEl = $('ocr-translated');

  const showEmpty = !busy && !hasSource && !hasTranslated && !hasError;
  if (emptyEl) emptyEl.hidden = !showEmpty;
  if (metaEl) {
    let metaText = '';
    if (o.phase === 'recognizing') metaText = t('🔍 正在调用 Windows 原生 OCR 识别…');
    else if (o.phase === 'translating') metaText = t('🌐 正在极速翻译…');
    else if (hasError) metaText = t(o.error);
    else if (hasTranslated && o.directionLabel) {
      const prov = o.provider === 'google' ? 'Google' : o.provider === 'mymemory' ? 'MyMemory' : '';
      metaText = prov ? `${o.directionLabel} · ${prov}` : o.directionLabel;
    } else if (hasSource) {
      metaText = o.ocrLanguage ? `OCR · ${o.ocrLanguage}` : 'Windows OCR';
    }
    metaEl.textContent = metaText;
    metaEl.classList.toggle('is-error', hasError && !busy);
    metaEl.hidden = !metaText;
  }
  if (srcEl) {
    srcEl.textContent = o.sourceText || '';
    srcEl.hidden = !hasSource;
  }
  if (trEl) {
    trEl.textContent = o.translatedText || '';
    trEl.hidden = !hasTranslated;
  }
  if ($('ocr-copy-src')) $('ocr-copy-src').disabled = !hasSource;
  if ($('ocr-do-tr')) $('ocr-do-tr').disabled = busy || !hasSource;
  if ($('ocr-copy-tr')) $('ocr-copy-tr').disabled = !hasTranslated;
}

function renderColorSwatches(value) {
  const wrap = $('color-swatches');
  if (!wrap) return;
  const list = Array.isArray(value?.colors) ? value.colors : [];
  if (!list.length) {
    wrap.hidden = true;
    wrap.replaceChildren();
    return;
  }
  wrap.hidden = false;
  wrap.replaceChildren();
  const visible = list.slice(0, 8);
  for (const item of visible) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'color-swatch-chip';
    chip.style.background = item.hex;
    chip.title = t('点击复制 {hex}', { hex: item.hex });
    chip.setAttribute('aria-label', chip.title);
    chip.addEventListener('click', async event => {
      event.stopPropagation();
      await window.maid.funAction?.({ mode: 'color-copy', hex: item.hex });
      reveal();
    });
    wrap.append(chip);
  }
  const latest = visible[0];
  if (latest?.hex) {
    const hexBtn = document.createElement('button');
    hexBtn.type = 'button';
    hexBtn.className = 'color-swatch-hex';
    hexBtn.textContent = latest.hex;
    hexBtn.title = t('点击复制 {hex}', { hex: latest.hex });
    hexBtn.addEventListener('click', async event => {
      event.stopPropagation();
      await window.maid.funAction?.({ mode: 'color-copy', hex: latest.hex });
      reveal();
    });
    wrap.append(hexBtn);
  }
}

function renderTools(value) {
  if (!value) return;
  renderClipboard(value);
  renderTyping(value);
  renderOcr(value);
  renderColorSwatches(value);
}

for (const btn of document.querySelectorAll('[data-tools-tab]')) {
  btn.addEventListener('click', event => { event.stopPropagation(); selectToolsTab(btn.dataset.toolsTab); });
}
$('clip-clear')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'clip-clear' });
  reveal();
});
$('typing-reset')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'typing-reset' });
  reveal();
});
$('ocr-snip-btn')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'ocr-snip', translate: false });
});
$('ocr-snip-tr-btn')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'ocr-snip', translate: true });
});
$('ocr-clip-btn')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'ocr-translate', fromClipboard: true });
  reveal();
});
$('color-pick-btn')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'color-pick' });
});
$('ocr-do-tr')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'ocr-translate' });
  reveal();
});
$('ocr-copy-src')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'ocr-copy', which: 'source' });
  reveal();
});
$('ocr-copy-tr')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({ mode: 'ocr-copy', which: 'translated' });
  reveal();
});
for (const btn of document.querySelectorAll('.ambient-btn')) {
  btn.addEventListener('click', event => {
    event.stopPropagation();
    ambientAudio?.play(btn.dataset.ambient);
    renderAmbientUi();
    reveal();
  });
}
$('ambient-toggle')?.addEventListener('click', event => {
  event.stopPropagation();
  const st = ambientAudio?.getState();
  if (st?.playing) ambientAudio.stop();
  else ambientAudio?.play(st?.presetId || 'rain');
  renderAmbientUi();
  reveal();
});
$('ambient-volume')?.addEventListener('input', event => {
  event.stopPropagation();
  ambientAudio?.setVolume(Number(event.target.value));
  renderAmbientUi();
  reveal();
});
$('weather-ambient-pill')?.addEventListener('click', event => {
  event.stopPropagation();
  if (visibleBubblePages().includes('desk')) { setMode('desk'); selectDeskTab('ambient'); }
});
$('weather-media-pill')?.addEventListener('click', event => {
  event.stopPropagation();
  if (visibleBubblePages().includes('lyrics')) {
    if (window.maid.openLyricsStage) void window.maid.openLyricsStage();
    if (typeof current?.lyricsSurface !== 'string') {
      singingManualOpen = true;
      singingDismissedGen = -1;
      syncBubbleSurface(current);
    }
  } else if (visibleBubblePages().includes('desk')) {
    setMode('desk');
    selectDeskTab('media');
  }
});
$('media-open-lyrics')?.addEventListener('click', event => {
  event.stopPropagation();
  if (visibleBubblePages().includes('lyrics')) {
    if (window.maid.openLyricsStage) void window.maid.openLyricsStage();
    if (typeof current?.lyricsSurface !== 'string') {
      singingManualOpen = true;
      singingDismissedGen = -1;
      syncBubbleSurface(current);
    }
  } else {
    showNotice(t('歌词演唱页已隐藏，可在设置中开启'));
  }
});
$('singing-back')?.addEventListener('click', event => {
  event.stopPropagation();
  singingManualOpen = false;
  singingDismissedGen = Number(current?.media?.trackGeneration) || 0;
  if (window.maid.dismissLyricsStage) void window.maid.dismissLyricsStage();
  if (typeof current?.lyricsSurface !== 'string') {
    syncBubbleSurface(current);
    reveal();
  }
});
for (const [id, cmd] of [
  ['media-prev', 'previous'], ['media-toggle', 'toggle'], ['media-next', 'next'],
  ['lyrics-prev-track', 'previous'], ['lyrics-toggle-play', 'toggle'], ['lyrics-next-track', 'next'],
  ['singing-prev', 'previous'], ['singing-toggle', 'toggle'], ['singing-next', 'next'],
]) {
  $(id)?.addEventListener('click', async event => {
    event.stopPropagation();
    await window.maid.funAction?.({ mode: 'media', command: cmd });
    reveal();
  });
}

const lyricsClock = window.MaidLyricsClock.createLyricsClock();
let lyricsRenderedKey = '';
let lyricsActiveIdx = -99;
let lyricsPlainListKey = '';
let lastWidgetLyricsOffsetMs = 0;
let lastWidgetLyricsOffsetRev = -1;
let lastWidgetLyricsRev = -1;
let lyricsPickerOpen = false;
let lyricsPickerSeq = 0;
let lyricsPickerBusy = false;

const karaokeState = {
  lineContentSig: '',
  activeIdx: -99,
  plainListKey: '',
  tokens: [], // [{ el, startMs, endMs, lastP }]
  rafId: null,
};

const RENDERER_CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const RENDERER_PUNCT_RE = /[，,。！？!?;；、…·~—\-]/;

function splitRendererKaraokeUnits(text) {
  const str = String(text || '').replace(/\s+/g, ' ').trim();
  if (!str) return [];
  const out = [];
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (RENDERER_CJK_RE.test(ch)) {
      let unit = ch;
      i++;
      while (i < str.length && (/[，,。！？!?;；、…·~》」』”’)\]]/.test(str[i]) || str[i] === ' ')) {
        unit += str[i];
        i++;
      }
      out.push(unit);
    } else if (/\s/.test(ch)) {
      if (out.length) out[out.length - 1] += ' ';
      i++;
    } else {
      let word = '';
      while (i < str.length && !/\s/.test(str[i]) && !RENDERER_CJK_RE.test(str[i])) {
        word += str[i];
        i++;
      }
      if (i < str.length && str[i] === ' ') {
        word += ' ';
        i++;
      }
      if (word.length > 14) {
        for (let k = 0; k < word.length; k += 7) out.push(word.slice(k, k + 7));
      } else if (word) {
        out.push(word);
      }
    }
  }
  return out;
}

function buildRendererKaraokeTokens(text, startMs, endMs) {
  const units = splitRendererKaraokeUnits(text);
  if (!units.length) return [];
  const start = Math.max(0, Number(startMs) || 0);
  const totalDur = Math.max(450, (Number(endMs) || (start + 3200)) - start);
  const weights = units.map(u => {
    const trimmed = u.trim();
    if (!trimmed) return 0.3;
    let w = RENDERER_CJK_RE.test(trimmed[0]) ? 1.15 : Math.max(0.75, Math.min(3.4, trimmed.length * 0.42));
    if (RENDERER_PUNCT_RE.test(trimmed)) w += 0.35;
    return w;
  });
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = start;
  const tokens = [];
  for (let i = 0; i < units.length; i++) {
    const dur = i === units.length - 1
      ? Math.max(60, start + totalDur - cursor)
      : Math.max(60, Math.round((weights[i] / sum) * totalDur));
    const tEnd = i === units.length - 1 ? Math.max(cursor + 60, start + totalDur) : cursor + dur;
    tokens.push({ text: units[i], startMs: cursor, endMs: tEnd });
    cursor = tEnd;
  }
  return tokens;
}

function getKaraokeLineTokens(lyrics, row, nextRow, mainText) {
  if (!row || !mainText) return [];
  const usingOriginal = mainText === row.original;
  if (usingOriginal && Array.isArray(row.tokens) && row.tokens.length) {
    return row.tokens;
  }
  const startMs = Math.max(0, Number(row.timeMs) || 0);
  let endMs = Number(row.endMs);
  if (!Number.isFinite(endMs) || endMs <= startMs) {
    const nextStart = nextRow && Number(nextRow.timeMs) > startMs ? Number(nextRow.timeMs) - 90 : startMs + 3600;
    endMs = Math.max(startMs + 900, Math.min(nextStart, startMs + 6500));
  }
  return buildRendererKaraokeTokens(mainText, startMs, endMs);
}

function visualTextWeight(text) {
  let w = 0;
  for (const ch of String(text || '')) {
    w += RENDERER_CJK_RE.test(ch) ? 2 : 1;
  }
  return w;
}

function binarySearchLyricIndex(rows, posMs) {
  if (!Array.isArray(rows) || !rows.length || !Number.isFinite(posMs) || posMs < 0) return -1;
  const target = posMs + 140;
  let lo = 0;
  let hi = rows.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tMs = Number(rows[mid].timeMs);
    if (tMs >= 0 && tMs <= target) {
      ans = mid;
      lo = mid + 1;
    } else if (tMs < 0) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function getLyricLineDisplay(lyrics, row) {
  if (!row) return { main: '', sub: '' };
  const lang = lyrics?.language || 'bilingual';
  const primary = lyrics?.primaryLang || 'en';
  const tr = lyrics?.translations || {};
  const orig = row.original || '';
  if (lang === 'original') return { main: orig, sub: '' };
  if (lang === 'bilingual') {
    const secKey = primary === 'zh-CN' ? 'en' : 'zh-CN';
    const sub = tr[secKey]?.[row.id] || '';
    return { main: orig, sub: sub && sub !== orig ? sub : '' };
  }
  if (lang === 'romaji') {
    const roma = tr.romaji?.[row.id] || '';
    return roma ? { main: roma, sub: orig } : { main: orig, sub: '' };
  }
  const translated = tr[lang]?.[row.id] || '';
  if (translated) {
    return { main: translated, sub: translated !== orig ? orig : '' };
  }
  return { main: orig, sub: '' };
}

function syncLyricsAnchor(value) {
  const media = value?.media || {};
  const gen = Number(media.trackGeneration) || 0;
  const res = lyricsClock.sync(media);
  if (res.trackChanged) {
    lyricsActiveIdx = -99;
    lyricsRenderedKey = '';
    lyricsPlainListKey = '';
    karaokeState.activeIdx = -99;
    karaokeState.lineContentSig = '';
    karaokeState.plainListKey = '';
    if (gen !== singingLastTrackGen) {
      singingLastTrackGen = gen;
      if (singingDismissedGen !== gen) singingDismissedGen = -1;
    }
    if (lyricsPickerOpen) closeLyricsPicker();
    if (!media.active) singingManualOpen = false;
  }
}

function projectLyricsPositionMs(nowPerf = performance.now()) {
  return lyricsClock.positionMs(nowPerf, Number(current?.lyricsOffsetMs) || 0);
}

function formatWidgetOffsetBadge(ms) {
  const n = Math.round(Number(ms) || 0);
  if (n === 0) return '⏱';
  const sec = n / 1000;
  const str = Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
  return `${sec > 0 ? '+' : ''}${str}s`;
}

function renderLyricsPlainList(lyrics, rows, canManualSync) {
  const listEl = $('lyrics-plain-list');
  if (!listEl) return;
  const activePlainIdx = lyricsClock.getActivePlainIdx();
  const trKey = Object.keys(lyrics.translations || {}).map(k => `${k}:${Object.keys(lyrics.translations[k] || {}).length}`).join(',');
  const listKey = `${lyrics.trackKey}|${lyrics.lyricsRevision || 0}|${lyrics.language}|${canManualSync}|${rows.length}|${trKey}|${activePlainIdx}`;
  if (listKey === lyricsPlainListKey) return;
  lyricsPlainListKey = listKey;
  listEl.replaceChildren();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const disp = getLyricLineDisplay(lyrics, row);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lyrics-plain-row' + (activePlainIdx === i ? ' is-active' : '');
    btn.textContent = disp.sub ? `${disp.main} · ${disp.sub}` : disp.main;
    btn.title = canManualSync ? t('点击从这句开始同步演唱') : disp.main;
    btn.addEventListener('click', event => {
      event.stopPropagation();
      if (canManualSync && row.timeMs >= 0) {
        lyricsClock.setManualPosition(row.timeMs, i, Number(current?.lyricsOffsetMs) || 0);
        lyricsActiveIdx = -99;
        karaokeState.activeIdx = -99;
        karaokeState.lineContentSig = '';
        updateSingingLyricsFrame(current, true);
        updateSingingStage(current, true);
      } else {
        lyricsClock.setActivePlainIdx(i);
        lyricsPlainListKey = '';
        renderLyricsPlainList(lyrics, rows, canManualSync);
      }
      reveal();
    });
    listEl.append(btn);
  }
}

function updateSingingLyricsFrame(value = current, force = false) {
  if (!value || mode !== 'lyrics') return;
  const enabled = value?.settings?.musicSync !== false;
  const media = value?.media || {};
  const lyrics = value?.lyrics || {};
  const active = enabled && media.active === true;
  const rows = Array.isArray(lyrics.rows) ? lyrics.rows : [];

  const emptyEl = $('lyrics-empty');
  const prevEl = $('lyrics-prev');
  const cardEl = $('lyrics-active-card');
  const mainEl = $('lyrics-main');
  const subEl = $('lyrics-sub');
  const nextEl = $('lyrics-next');
  const plainEl = $('lyrics-plain-list');
  const statusEl = $('lyrics-status-pill');
  if (!emptyEl || !cardEl || !plainEl) return;

  const setEmpty = (msg, statusMsg) => {
    emptyEl.textContent = msg;
    emptyEl.hidden = false;
    prevEl.hidden = true;
    cardEl.hidden = true;
    nextEl.hidden = true;
    plainEl.hidden = true;
    if (statusEl) statusEl.textContent = statusMsg || '';
  };

  if (!enabled) {
    setEmpty(t('可在「设置 → 交互与声音」开启系统音乐联动'), t('音乐联动已关闭'));
    return;
  }
  if (!active) {
    setEmpty(t('放首歌，星喵会戴上耳机跟着节拍把歌词唱出来喵～'), '');
    return;
  }
  if (lyrics.status === 'loading') {
    setEmpty(t('🎵 正在获取「{title}」的同步歌词…', { title: media.title || '' }), t('🔍 搜索同步歌词…'));
    return;
  }
  if (lyrics.status === 'not-found' || !rows.length) {
    setEmpty(t('暂未找到这首歌的同步歌词，但星喵依然跟着节拍晃动喵～ 🎵'), t('暂无同步歌词'));
    return;
  }

  let statusMsg = '';
  if (lyrics.translating) statusMsg = t('🌐 正在翻译歌词…');
  else if (lyrics.language === 'romaji' && !lyrics.hasRomaji) statusMsg = t('该曲暂无罗马音，显示原词');

  const posMs = lyrics.synced ? projectLyricsPositionMs() : -1;
  if (!lyrics.synced || posMs < 0) {
    emptyEl.hidden = true;
    prevEl.hidden = true;
    cardEl.hidden = true;
    nextEl.hidden = true;
    plainEl.hidden = false;
    if (statusEl) {
      statusEl.textContent = statusMsg || (lyrics.synced ? t('点击任意行同步进度') : t('纯文本歌词'));
    }
    renderLyricsPlainList(lyrics, rows, lyrics.synced === true);
    return;
  }

  emptyEl.hidden = true;
  plainEl.hidden = true;
  cardEl.hidden = false;
  if (statusEl) statusEl.textContent = statusMsg || t('🎤 跟随节拍演唱中');

  const idx = binarySearchLyricIndex(rows, posMs);
  const trSig = Object.keys(lyrics.translations || {}).map(k => `${k}:${Object.keys(lyrics.translations[k] || {}).length}`).join(',');
  const renderKey = `${lyrics.trackKey}|${lyrics.lyricsRevision || 0}|${lyrics.language}|${lyrics.translating}|${trSig}`;
  if (!force && idx === lyricsActiveIdx && renderKey === lyricsRenderedKey) return;

  const lineChanged = idx !== lyricsActiveIdx;
  lyricsActiveIdx = idx;
  lyricsRenderedKey = renderKey;

  if (idx < 0) {
    prevEl.hidden = true;
    mainEl.textContent = '♪ … ♪';
    subEl.textContent = media.title || '';
    subEl.hidden = !media.title;
    const firstDisp = getLyricLineDisplay(lyrics, rows[0]);
    nextEl.textContent = firstDisp.main;
    nextEl.hidden = !firstDisp.main;
  } else {
    const prevDisp = idx > 0 ? getLyricLineDisplay(lyrics, rows[idx - 1]) : null;
    const curDisp = getLyricLineDisplay(lyrics, rows[idx]);
    const nextDisp = idx + 1 < rows.length ? getLyricLineDisplay(lyrics, rows[idx + 1]) : null;
    prevEl.textContent = prevDisp ? prevDisp.main : '';
    prevEl.hidden = !prevDisp?.main;
    mainEl.textContent = curDisp.main;
    subEl.textContent = curDisp.sub;
    subEl.hidden = !curDisp.sub;
    nextEl.textContent = nextDisp ? nextDisp.main : '';
    nextEl.hidden = !nextDisp?.main;
  }

  if (lineChanged) {
    cardEl.classList.remove('is-singing-pop');
    void cardEl.offsetWidth;
    cardEl.classList.add('is-singing-pop');
  }
}

function renderSingingPlainList(lyrics, rows, canManualSync) {
  const listEl = $('singing-plain-list');
  if (!listEl) return;
  const activePlainIdx = lyricsClock.getActivePlainIdx();
  const trKey = Object.keys(lyrics.translations || {}).map(k => `${k}:${Object.keys(lyrics.translations[k] || {}).length}`).join(',');
  const listKey = `${lyrics.trackKey}|${lyrics.lyricsRevision || 0}|${lyrics.language}|${canManualSync}|${rows.length}|${trKey}|${activePlainIdx}`;
  if (listKey === karaokeState.plainListKey) return;
  karaokeState.plainListKey = listKey;
  listEl.replaceChildren();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const disp = getLyricLineDisplay(lyrics, row);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'singing-plain-row' + (activePlainIdx === i ? ' is-active' : '');
    btn.textContent = disp.sub ? `${disp.main} · ${disp.sub}` : disp.main;
    btn.title = canManualSync ? t('点击从这句开始同步演唱') : disp.main;
    btn.addEventListener('click', event => {
      event.stopPropagation();
      if (canManualSync && row.timeMs >= 0) {
        lyricsClock.setManualPosition(row.timeMs, i, Number(current?.lyricsOffsetMs) || 0);
        lyricsActiveIdx = -99;
        karaokeState.activeIdx = -99;
        karaokeState.lineContentSig = '';
        updateSingingLyricsFrame(current, true);
        updateSingingStage(current, true);
      } else {
        lyricsClock.setActivePlainIdx(i);
        karaokeState.plainListKey = '';
        renderSingingPlainList(lyrics, rows, canManualSync);
      }
      reveal();
    });
    listEl.append(btn);
  }
}

function paintKaraokeTokens(posMs) {
  for (const tok of karaokeState.tokens) {
    let p = 0;
    if (posMs >= tok.endMs) p = 1;
    else if (posMs > tok.startMs) {
      p = (posMs - tok.startMs) / Math.max(40, tok.endMs - tok.startMs);
    }
    const q = p <= 0 ? 0 : p >= 1 ? 1 : Math.round(p * 1000) / 1000;
    if (q === tok.lastP) continue;
    tok.lastP = q;
    if (q <= 0) {
      tok.el.classList.add('is-future');
      tok.el.classList.remove('is-done');
      tok.el.style.setProperty('--k-p', '0');
    } else if (q >= 1) {
      tok.el.classList.remove('is-future');
      tok.el.classList.add('is-done');
      tok.el.style.setProperty('--k-p', '1');
    } else {
      tok.el.classList.remove('is-future', 'is-done');
      tok.el.style.setProperty('--k-p', String(q));
    }
  }
}

function buildKaraokeDom(mainEl, tokens) {
  karaokeState.tokens = [];
  mainEl.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const tObj of tokens) {
    const span = document.createElement('span');
    span.className = 'k-tok is-future';
    span.style.setProperty('--k-p', '0');
    const base = document.createElement('span');
    base.className = 'k-base';
    base.textContent = tObj.text;
    const fill = document.createElement('span');
    fill.className = 'k-fill';
    fill.setAttribute('aria-hidden', 'true');
    fill.textContent = tObj.text;
    span.append(base, fill);
    frag.append(span);
    karaokeState.tokens.push({
      el: span,
      startMs: tObj.startMs,
      endMs: tObj.endMs,
      lastP: -1,
    });
  }
  mainEl.append(frag);
}

function updateSingingStage(value = current, force = false) {
  if (!value || !singingSurfaceActive) return;
  const bubbleEl = $('singing-bubble');
  const emptyEl = $('singing-empty');
  const karaokeEl = $('singing-karaoke');
  const mainEl = $('singing-main');
  const subEl = $('singing-sub');
  const plainEl = $('singing-plain-list');
  if (!bubbleEl || !emptyEl || !karaokeEl || !mainEl || !subEl || !plainEl) return;

  const media = value.media || {};
  const lyrics = value.lyrics || {};
  const rows = Array.isArray(lyrics.rows) ? lyrics.rows : [];
  const playing = media.status === 'playing';
  const dockPinned = !playing || !lyrics.synced || (lyrics.synced && projectLyricsPositionMs() < 0);
  bubbleEl.classList.toggle('is-dock-pinned', dockPinned);

  const showEmpty = msg => {
    karaokeState.tokens = [];
    karaokeState.activeIdx = -99;
    karaokeState.lineContentSig = '';
    if (emptyEl.textContent !== msg) emptyEl.textContent = msg;
    emptyEl.hidden = false;
    karaokeEl.hidden = true;
    plainEl.hidden = true;
  };

  if (lyrics.status === 'loading') {
    showEmpty(t('🎵 正在获取「{title}」的同步歌词…', { title: media.title || '' }));
    return;
  }
  if (lyrics.status === 'not-found' || lyrics.status === 'error' || !rows.length) {
    showEmpty(media.title ? `♪ ${media.title} ♪` : t('暂未找到这首歌的同步歌词，但星喵依然跟着节拍晃动喵～ 🎵'));
    return;
  }

  const posMs = lyrics.synced ? projectLyricsPositionMs() : -1;
  if (!lyrics.synced || posMs < 0) {
    karaokeState.tokens = [];
    karaokeState.activeIdx = -99;
    karaokeState.lineContentSig = '';
    emptyEl.hidden = true;
    karaokeEl.hidden = true;
    plainEl.hidden = false;
    renderSingingPlainList(lyrics, rows, lyrics.synced === true);
    return;
  }

  emptyEl.hidden = true;
  plainEl.hidden = true;
  karaokeEl.hidden = false;

  const idx = binarySearchLyricIndex(rows, posMs);
  let nextMainText = '';
  let nextSubText = '';
  let nextClassName = 'singing-main';
  let nextTokens = null;

  if (idx < 0) {
    const introText = media.title || '♪ … ♪';
    const firstDisp = getLyricLineDisplay(lyrics, rows[0]);
    nextMainText = `♪ ${introText} ♪`;
    nextSubText = firstDisp?.main || '';
    nextClassName = 'singing-main is-short';
    nextTokens = [{ text: nextMainText, startMs: 0, endMs: Math.max(1000, Number(rows[0]?.timeMs) || 3000) }];
  } else {
    const row = rows[idx];
    const nextRow = idx + 1 < rows.length ? rows[idx + 1] : null;
    const disp = getLyricLineDisplay(lyrics, row);
    const weight = visualTextWeight(disp.main);
    nextMainText = disp.main;
    nextSubText = disp.sub || '';
    nextClassName = 'singing-main' + (weight <= 20 ? ' is-short' : weight > 34 ? ' is-long' : '');
    nextTokens = getKaraokeLineTokens(lyrics, row, nextRow, disp.main);
  }

  const firstTok = nextTokens[0];
  const lastTok = nextTokens[nextTokens.length - 1];
  const lineContentSig = `${lyrics.trackKey}|${lyrics.lyricsRevision || 0}|${idx}|${nextMainText}|${nextTokens.length}|${firstTok?.startMs ?? 0}|${lastTok?.endMs ?? 0}`;

  if (force || idx !== karaokeState.activeIdx || lineContentSig !== karaokeState.lineContentSig) {
    const lineChanged = idx !== karaokeState.activeIdx;
    karaokeState.activeIdx = idx;
    karaokeState.lineContentSig = lineContentSig;
    mainEl.className = nextClassName;
    buildKaraokeDom(mainEl, nextTokens);

    if (lineChanged && !reducedMotionQuery?.matches) {
      karaokeEl.classList.remove('is-entering');
      void karaokeEl.offsetWidth;
      karaokeEl.classList.add('is-entering');
    }
  }
  if (subEl.textContent !== nextSubText) subEl.textContent = nextSubText;
  subEl.hidden = !nextSubText;

  paintKaraokeTokens(posMs);
}

function tickKaraokeFrame() {
  karaokeState.rafId = null;
  if (!singingSurfaceActive || document.hidden || current?.media?.status !== 'playing') return;
  updateSingingStage(current, false);
  karaokeState.rafId = requestAnimationFrame(tickKaraokeFrame);
}

function syncKaraokeLoop(active) {
  const shouldRun = Boolean(active) && singingSurfaceActive && !document.hidden && current?.media?.status === 'playing';
  if (shouldRun) {
    if (!karaokeState.rafId) karaokeState.rafId = requestAnimationFrame(tickKaraokeFrame);
  } else if (karaokeState.rafId) {
    cancelAnimationFrame(karaokeState.rafId);
    karaokeState.rafId = null;
  }
}

function renderLyrics(value, force = false) {
  if (!value) return;
  syncLyricsAnchor(value);
  const enabled = value?.settings?.musicSync !== false;
  const media = value?.media || {};
  const lyrics = value?.lyrics || {};
  const active = enabled && media.active === true;
  const playing = active && media.status === 'playing';

  const trackLabel = active
    ? ([media.title, media.artist].filter(Boolean).join(' · ') || media.appName || t('播放中'))
    : t('等待播放音乐…');
  if ($('lyrics-eq')) $('lyrics-eq').classList.toggle('is-playing', playing);
  if ($('singing-eq')) $('singing-eq').classList.toggle('is-playing', playing);
  if ($('lyrics-track')) {
    $('lyrics-track').textContent = trackLabel;
    $('lyrics-track').title = trackLabel;
  }
  if ($('singing-track')) {
    $('singing-track').textContent = trackLabel;
    $('singing-track').title = trackLabel;
  }
  const desiredLang = value?.settings?.lyricsLang || lyrics.language || 'bilingual';
  for (const selId of ['lyrics-lang', 'singing-lang']) {
    const sel = $(selId);
    if (sel && document.activeElement !== sel && sel.value !== desiredLang) sel.value = desiredLang;
  }
  for (const id of ['lyrics-toggle-play', 'singing-toggle']) {
    if ($(id)) {
      $(id).textContent = playing ? '⏸' : '▶';
      $(id).disabled = !active || media.canToggle === false;
    }
  }
  for (const id of ['lyrics-prev-track', 'singing-prev']) {
    if ($(id)) $(id).disabled = !active || media.canPrevious === false;
  }
  for (const id of ['lyrics-next-track', 'singing-next']) {
    if ($(id)) $(id).disabled = !active || media.canNext === false;
  }

  const offsetMs = Number(value.lyricsOffsetMs) || 0;
  const offsetRev = Number(value.lyricsOffsetRev) || 0;
  const lyricsRev = Number(lyrics.lyricsRevision) || 0;
  const offsetChanged = offsetMs !== lastWidgetLyricsOffsetMs || offsetRev !== lastWidgetLyricsOffsetRev || lyricsRev !== lastWidgetLyricsRev;
  lastWidgetLyricsOffsetMs = offsetMs;
  lastWidgetLyricsOffsetRev = offsetRev;
  lastWidgetLyricsRev = lyricsRev;
  const singReset = $('singing-offset-reset');
  if (singReset) {
    singReset.textContent = formatWidgetOffsetBadge(offsetMs);
    singReset.classList.toggle('is-nonzero', offsetMs !== 0);
    singReset.disabled = !active || offsetMs === 0;
  }
  if ($('singing-offset-minus')) $('singing-offset-minus').disabled = !active;
  if ($('singing-offset-plus')) $('singing-offset-plus').disabled = !active;
  if ($('lyrics-search-toggle')) {
    $('lyrics-search-toggle').disabled = !active;
    $('lyrics-search-toggle').classList.toggle('is-active', lyricsPickerOpen);
  }
  if ($('singing-search-btn')) $('singing-search-btn').disabled = !active;
  if ($('lyrics-override-reset')) $('lyrics-override-reset').hidden = !(active && (lyrics.manualOverride === true || lyrics.hasOverride === true));
  if ($('lyrics-stage') && $('lyrics-search-panel')) {
    $('lyrics-stage').hidden = lyricsPickerOpen;
    $('lyrics-search-panel').hidden = !lyricsPickerOpen;
  }

  syncBubbleSurface(value);
  updateLyricsBpmBadge();
  updateSingingLyricsFrame(value, force || offsetChanged);
  updateSingingStage(value, force || offsetChanged);
  syncKaraokeLoop(playing);
}

function formatLyricsCandDuration(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (!sec) return '--:--';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function setLyricsPickerStatus(msg) {
  const el = $('lyrics-search-status');
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
}

function closeLyricsPicker() {
  lyricsPickerOpen = false;
  lyricsPickerBusy = false;
  lyricsPickerSeq += 1;
  if ($('lyrics-stage')) $('lyrics-stage').hidden = false;
  if ($('lyrics-search-panel')) $('lyrics-search-panel').hidden = true;
  if ($('lyrics-search-toggle')) $('lyrics-search-toggle').classList.remove('is-active');
}

function renderLyricsSearchItems(items) {
  const listEl = $('lyrics-search-list');
  if (!listEl) return;
  listEl.replaceChildren();
  if (!Array.isArray(items) || !items.length) {
    setLyricsPickerStatus(t('暂未找到候选歌词，换个关键词试试喵'));
    return;
  }
  setLyricsPickerStatus('');
  const frag = document.createDocumentFragment();
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lyrics-cand-row';
    const top = document.createElement('div');
    top.className = 'lyrics-cand-top';
    const title = document.createElement('span');
    title.className = 'lyrics-cand-title';
    title.textContent = item.title || '';
    const badge = document.createElement('span');
    badge.className = 'lyrics-cand-badge';
    badge.textContent = item.badge || item.provider || '';
    top.append(title, badge);

    const sub = document.createElement('div');
    sub.className = 'lyrics-cand-sub';
    const artist = document.createElement('span');
    artist.className = 'lyrics-cand-artist';
    artist.textContent = [item.artist, item.album].filter(Boolean).join(' · ');
    const dur = document.createElement('span');
    dur.className = 'lyrics-cand-dur' + (item.durationMatch ? ' is-match' : '');
    dur.textContent = formatLyricsCandDuration(item.durationMs);
    sub.append(artist, dur);

    btn.append(top, sub);
    btn.addEventListener('click', async event => {
      event.stopPropagation();
      if (lyricsPickerBusy) return;
      const pickSeq = lyricsPickerSeq;
      const pickKey = current?.media?.recordingKey || '';
      lyricsPickerBusy = true;
      btn.disabled = true;
      try {
        const res = await window.maid.funAction?.({ mode: 'lyrics-select', token: item.token });
        if (pickSeq !== lyricsPickerSeq || (current?.media?.recordingKey || '') !== pickKey) return;
        if (res?.ok) {
          closeLyricsPicker();
          updateSingingLyricsFrame(current, true);
        } else {
          setLyricsPickerStatus(t('该候选暂无可用歌词，请换一条试试'));
        }
      } catch {
        if (pickSeq === lyricsPickerSeq && (current?.media?.recordingKey || '') === pickKey) {
          setLyricsPickerStatus(t('该候选暂无可用歌词，请换一条试试'));
        }
      } finally {
        if (pickSeq === lyricsPickerSeq) lyricsPickerBusy = false;
        btn.disabled = false;
        reveal();
      }
    });
    frag.append(btn);
  }
  listEl.append(frag);
}

async function runLyricsSearch(explicitQuery) {
  const m = current?.media;
  if (!m?.active) return;
  const input = $('lyrics-search-input');
  const query = typeof explicitQuery === 'string' ? explicitQuery.trim() : (input?.value?.trim() || '');
  if (!query) return;
  const seq = ++lyricsPickerSeq;
  setLyricsPickerStatus(t('🔍 正在全网检索多语言歌词…'));
  if ($('lyrics-search-list')) $('lyrics-search-list').replaceChildren();
  try {
    const res = await window.maid.funAction?.({
      mode: 'lyrics-search',
      query,
      recordingKey: m.recordingKey || '',
      trackGeneration: m.trackGeneration,
    });
    if (seq !== lyricsPickerSeq || !lyricsPickerOpen) return;
    if (!res?.ok) {
      setLyricsPickerStatus(t('暂未找到候选歌词，换个关键词试试喵'));
      return;
    }
    renderLyricsSearchItems(res.items || []);
  } catch {
    if (seq === lyricsPickerSeq && lyricsPickerOpen) {
      setLyricsPickerStatus(t('暂未找到候选歌词，换个关键词试试喵'));
    }
  }
}

function openLyricsPicker(suggestedQuery = '') {
  const m = current?.media;
  if (!m?.active) return;
  lyricsPickerOpen = true;
  if ($('lyrics-stage')) $('lyrics-stage').hidden = true;
  if ($('lyrics-search-panel')) $('lyrics-search-panel').hidden = false;
  if ($('lyrics-search-toggle')) $('lyrics-search-toggle').classList.add('is-active');
  if ($('lyrics-override-reset')) $('lyrics-override-reset').hidden = !(current?.lyrics?.manualOverride === true || current?.lyrics?.hasOverride === true);
  const input = $('lyrics-search-input');
  const initialQuery = (suggestedQuery || m.title || '').trim();
  if (input) {
    input.value = initialQuery;
    input.focus();
    input.select();
  }
  clearTimeout(hideTimer);
  void runLyricsSearch(initialQuery);
}

$('lyrics-search-toggle')?.addEventListener('click', event => {
  event.stopPropagation();
  if (lyricsPickerOpen) {
    closeLyricsPicker();
    reveal();
  } else {
    openLyricsPicker();
  }
});
$('singing-search-btn')?.addEventListener('click', event => {
  event.stopPropagation();
  singingManualOpen = false;
  singingDismissedGen = Number(current?.media?.trackGeneration) || 0;
  if (window.maid.dismissLyricsStage) void window.maid.dismissLyricsStage();
  syncBubbleSurface(current);
  setMode('lyrics', false);
  openLyricsPicker();
});
$('lyrics-search-close')?.addEventListener('click', event => {
  event.stopPropagation();
  closeLyricsPicker();
  reveal();
});
$('lyrics-override-reset')?.addEventListener('click', async event => {
  event.stopPropagation();
  const m = current?.media;
  if (!m?.active) return;
  await window.maid.funAction?.({
    mode: 'lyrics-override-clear',
    recordingKey: m.recordingKey || '',
    trackGeneration: m.trackGeneration,
  });
  closeLyricsPicker();
  reveal();
});
$('lyrics-search-input')?.addEventListener('click', event => event.stopPropagation());
$('lyrics-search-input')?.addEventListener('focus', () => clearTimeout(hideTimer));
$('lyrics-search-input')?.addEventListener('blur', () => { if (!lyricsPickerOpen) reveal(); });
$('lyrics-search-form')?.addEventListener('submit', event => {
  event.preventDefault();
  event.stopPropagation();
  void runLyricsSearch();
});

$('singing-offset-minus')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({
    mode: 'lyrics-offset-nudge',
    deltaMs: event.shiftKey ? -2000 : -500,
    trackGeneration: current?.media?.trackGeneration,
    recordingKey: current?.media?.recordingKey || '',
  });
  reveal();
});
$('singing-offset-plus')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({
    mode: 'lyrics-offset-nudge',
    deltaMs: event.shiftKey ? 2000 : 500,
    trackGeneration: current?.media?.trackGeneration,
    recordingKey: current?.media?.recordingKey || '',
  });
  reveal();
});
$('singing-offset-reset')?.addEventListener('click', async event => {
  event.stopPropagation();
  await window.maid.funAction?.({
    mode: 'lyrics-offset-reset',
    trackGeneration: current?.media?.trackGeneration,
    recordingKey: current?.media?.recordingKey || '',
  });
  reveal();
});

for (const selId of ['lyrics-lang', 'singing-lang']) {
  $(selId)?.addEventListener('click', event => event.stopPropagation());
  $(selId)?.addEventListener('focus', () => clearTimeout(hideTimer));
  $(selId)?.addEventListener('blur', reveal);
  $(selId)?.addEventListener('change', async event => {
    event.stopPropagation();
    const language = event.target.value;
    await window.maid.funAction?.({ mode: 'lyrics-lang', language });
    reveal();
  });
}
$('todo-input')?.addEventListener('focus', () => clearTimeout(hideTimer));
$('todo-input')?.addEventListener('blur', reveal);
$('todo-form')?.addEventListener('submit', async event => {
  event.preventDefault();
  event.stopPropagation();
  const input = $('todo-input');
  const text = input?.value?.trim();
  if (!text) return;
  input.value = '';
  await window.maid.funAction?.({ mode: 'todo-add', text });
  reveal();
});

// Drag-and-Drop File Eater onto Starcat -> Safely moves dropped files to Recycle Bin
const charEl = $('character');
if (charEl) {
  let dropDepth = 0;
  charEl.addEventListener('dragenter', event => {
    if (current?.settings?.fileEater === false) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dropDepth += 1;
    fileDropHover = true;
    charEl.classList.add('is-file-drop');
    renderCompanionPresenceState(current);
  });
  charEl.addEventListener('dragover', event => {
    if (current?.settings?.fileEater === false) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  });
  charEl.addEventListener('dragleave', () => {
    dropDepth = Math.max(0, dropDepth - 1);
    if (dropDepth === 0) {
      fileDropHover = false;
      charEl.classList.remove('is-file-drop');
      renderCompanionPresenceState(current);
    }
  });
  charEl.addEventListener('drop', async event => {
    event.preventDefault();
    dropDepth = 0;
    fileDropHover = false;
    charEl.classList.remove('is-file-drop');
    renderCompanionPresenceState(current);
    if (current?.settings?.fileEater === false) return;
    const paths = window.maid.getDroppedFilePaths?.(event.dataTransfer?.files) || [];
    if (!paths.length) return;
    try {
      const res = await window.maid.eatFiles?.(paths);
      if (res && !res.ok && res.message) showNotice(res.message);
    } catch {}
  });
}

const initialState = window.MaidPresence.connect(window.maid, visible => { if (!visible) { dismissNotices(); interactionKey = null; clearBounce(); dismissCharacterFocus(); dismissToolbar(); } });
window.maid.onState(render);
window.maid.onBounce(() => { bounce(); spawnParticles('stars'); });
window.maid.onBeat?.(handleBeatPacket);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (beatState.rafId) {
      cancelAnimationFrame(beatState.rafId);
      beatState.rafId = null;
    }
    if (karaokeState.rafId) {
      cancelAnimationFrame(karaokeState.rafId);
      karaokeState.rafId = null;
    }
    resetBeatStage();
  } else {
    if (beatState.active && !beatState.rafId) {
      beatState.lastFramePerfMs = 0;
      beatState.rafId = requestAnimationFrame(tickBeatFrame);
    }
    syncKaraokeLoop(current?.media?.status === 'playing');
  }
});
window.maid.onFunEvent?.(event => {
  if (!event || typeof event !== 'object') return;
  if (event.kind === 'roll') { showingRollUntil = Date.now() + 25000; renderFun(current?.fun); }
  if (event.kind === 'ambient') {
    if (typeof event.volume === 'number') ambientAudio?.setVolume(event.volume);
    if (event.preset === 'off') ambientAudio?.stop();
    else ambientAudio?.play(event.preset || 'rain');
    renderAmbientUi();
  }
  if (event.kind === 'open-lyrics-picker') {
    if (visibleBubblePages().includes('lyrics')) {
      singingManualOpen = false;
      singingDismissedGen = Number(current?.media?.trackGeneration) || 0;
      syncBubbleSurface(current);
      setMode('lyrics', false);
      openLyricsPicker(event.suggestedQuery || '');
    }
    return;
  }
  if (event.switchPage && visibleBubblePages().includes(event.switchPage)) {
    if (event.switchPage === 'lyrics') {
      singingManualOpen = true;
      singingDismissedGen = -1;
      syncBubbleSurface(current);
    } else {
      if (singingSurfaceActive) {
        singingManualOpen = false;
        singingDismissedGen = Number(current?.media?.trackGeneration) || 0;
        syncBubbleSurface(current);
      }
      setMode(event.switchPage, false);
    }
  }
  if (event.funTab) selectFunTab(event.funTab);
  if (event.deskTab) selectDeskTab(event.deskTab);
  if (event.toolsTab) selectToolsTab(event.toolsTab);
  if (event.kind === 'laser-pounce') {
    triggerLaserPounce(event.direction, { withParticles: true });
  } else if (event.particles) {
    spawnParticles(event.particles);
  }
  if (event.bounce) bounce(true);
  if (event.alarm) {
    for (const id of ['character', 'bubble-motion']) {
      $(id).classList.remove('account-alarm-bounce');
      void $(id).offsetWidth;
      $(id).classList.add('account-alarm-bounce');
    }
  }
  if (event.notice) showNotice(event.notice);
  reveal();
});
initialState.then(render);
window.MaidInputFocus?.connect({ window, document, maid: window.maid });
miniChat = window.MaidChatView?.mountMini({document,maid:window.maid,t,onFocus:()=>clearTimeout(hideTimer),onBlur:reveal});
renderClock();
setInterval(() => { renderClock(); renderPomodoro(current?.fun); }, 1000);
setInterval(() => { updateSingingLyricsFrame(current, false); }, 150);
