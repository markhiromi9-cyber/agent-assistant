'use strict';

// Offline entertainment engine & persistent companion affection store for Antigravity Maid Widget.
// Handles daily coding fortune, dice/coin/meal oracle, Rock-Paper-Scissors vs Starcat,
// petting combos, fish-snack feeding, affection leveling, and Pomodoro focus timer state.
const fs = require('node:fs');
const path = require('node:path');

const MAX_STATE_BYTES = 65536;

const AFFECTION_TITLES = [
  { minLevel: 1, zh: '初遇铲屎官', en: 'New Friend' },
  { minLevel: 3, zh: '贴贴搭子', en: 'Desk Buddy' },
  { minLevel: 6, zh: '星喵挚友', en: 'Starcat Pal' },
  { minLevel: 10, zh: '首席投喂官', en: 'Snack Captain' },
  { minLevel: 15, zh: '星海守护者', en: 'Starlight Keeper' },
  { minLevel: 25, zh: '宇宙级猫奴', en: 'Cosmic Cat Devotee' },
];

const FORTUNE_TIERS = [
  { id: 'da-ji', zh: '大吉', en: 'Great Luck', color: '#c44b8f', weight: 22 },
  { id: 'shang-ji', zh: '上吉', en: 'High Luck', color: '#7a52c7', weight: 28 },
  { id: 'zhong-ji', zh: '中吉', en: 'Good Luck', color: '#5072b8', weight: 26 },
  { id: 'xiao-ji', zh: '小吉', en: 'Cozy Luck', color: '#3b8c74', weight: 16 },
  { id: 'moyu-ji', zh: '摸鱼吉', en: 'Break Luck', color: '#c07a2c', weight: 8 },
];

const FORTUNE_DOS = [
  { zh: '写单元测试', en: 'Write unit tests' },
  { zh: '重构旧模块', en: 'Refactor legacy code' },
  { zh: '准点下班', en: 'Log off on time' },
  { zh: '喝杯冰美式', en: 'Grab an iced coffee' },
  { zh: '提交小步 Commit', en: 'Make tiny commits' },
  { zh: '清理 TODO 列表', en: 'Clear old TODOs' },
  { zh: '给函数起好名字', en: 'Name variables cleanly' },
  { zh: '午休二十分钟', en: 'Take a 20m power nap' },
  { zh: '升级依赖前备份', en: 'Backup before upgrading' },
  { zh: '听 Lo-Fi 写代码', en: 'Code with lo-fi beats' },
  { zh: '夸夸今天的自己', en: 'Celebrate small wins' },
  { zh: '摸摸星喵攒欧气', en: 'Pet Starcat for luck' },
];

const FORTUNE_DONTS = [
  { zh: '周五晚推生产', en: 'Deploy Friday night' },
  { zh: '不看 Diff 直接合', en: 'Merge without diff' },
  { zh: '熬夜硬刚幽灵 Bug', en: 'Debug past midnight' },
  { zh: '手改线上配置', en: 'Edit prod config live' },
  { zh: '跳过类型检查', en: 'Skip type checks' },
  { zh: '久坐忘记喝水', en: 'Forget to hydrate' },
  { zh: '一次改五十个文件', en: 'Touch 50 files at once' },
  { zh: '空腹开长会', en: 'Join meetings hungry' },
  { zh: '删库不留快照', en: 'Drop tables unbacked' },
  { zh: '把警告全折叠', en: 'Ignore every warning' },
];

const FORTUNE_BLESSINGS = [
  { zh: '今天构建一次绿，报错全退散喵！', en: 'First-try green builds all day, meow!' },
  { zh: '灵感像流星雨一样掉进编辑器啦～', en: 'Fresh ideas incoming like shooting stars!' },
  { zh: '稳住节奏，先喝口水再攻克难题喵。', en: 'Steady pace — sip water, then crush it.' },
  { zh: '星喵把今日欧气全分给你一半！', en: 'Starcat shares half her lucky stars with you!' },
  { zh: '适合摸鱼五分钟，摸完思路更清晰～', en: 'A 5-minute breather unlocks the cleanest fix.' },
  { zh: '今日与递归和正则有缘，一写就通！', en: 'Regex and recursion bend to your will today!' },
  { zh: '代码优雅度 +20%，同事看完直呼内行。', en: 'Code elegance +20% — reviewers will smile.' },
  { zh: '脆皮护体，今天不会遇到玄学复现！', en: 'Zero flaky bugs under Starcat’s shield!' },
];

const MEAL_OPTIONS = [
  { zh: '热腾腾拉面 🍜', en: 'Steaming Ramen 🍜' },
  { zh: '香辣麻辣烫 🍲', en: 'Spicy Hotpot Bowl 🍲' },
  { zh: '元气轻食沙拉 🥗', en: 'Fresh Power Salad 🥗' },
  { zh: '脆皮烤肉拌饭 🍚', en: 'Crispy BBQ Rice Bowl 🍚' },
  { zh: '招牌牛肉面 🥢', en: 'Braised Beef Noodles 🥢' },
  { zh: '多汁汉堡薯条 🍔', en: 'Juicy Burger & Fries 🍔' },
  { zh: '三文鱼寿司拼盘 🍣', en: 'Salmon Sushi Box 🍣' },
  { zh: '嫩滑黄焖鸡米饭 🍗', en: 'Braised Chicken Rice 🍗' },
  { zh: '芝士焗饭配奶茶 🧋', en: 'Baked Cheese Rice & Tea 🧋' },
  { zh: '鲜虾云吞面 🥟', en: 'Shrimp Wonton Noodles 🥟' },
  { zh: '墨西哥卷饼塔可 🌮', en: 'Crunchy Street Tacos 🌮' },
  { zh: '手冲咖啡配可颂 🥐', en: 'Pour-Over & Croissant 🥐' },
];

const RPS_CHOICES = ['rock', 'paper', 'scissors'];

function localDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function hashString(text) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function levelFromXp(xp) {
  const safe = Math.max(0, Math.floor(Number(xp) || 0));
  // Smooth curve: Lv1 starts at 0, Lv2 at 30, Lv3 at 75, Lv4 at 135...
  let level = 1;
  let threshold = 0;
  let step = 30;
  while (level < 99 && safe >= threshold + step) {
    threshold += step;
    level += 1;
    step = Math.min(200, step + 15);
  }
  const current = safe - threshold;
  const needed = level >= 99 ? step : step;
  let title = AFFECTION_TITLES[0];
  for (const item of AFFECTION_TITLES) {
    if (level >= item.minLevel) title = item;
  }
  return {
    level,
    xp: safe,
    levelXp: current,
    nextLevelXp: needed,
    progressPercent: Math.min(100, Math.round((current / needed) * 100)),
    titleZh: title.zh,
    titleEn: title.en,
  };
}

function drawFortune({ dateKey = localDateKey(), reroll = 0 } = {}) {
  const seed = hashString(`starcat-fortune::${dateKey}::${reroll}`);
  const totalWeight = FORTUNE_TIERS.reduce((sum, item) => sum + item.weight, 0);
  let pick = seed % totalWeight;
  let tier = FORTUNE_TIERS[0];
  for (const item of FORTUNE_TIERS) {
    if (pick < item.weight) { tier = item; break; }
    pick -= item.weight;
  }
  const doItem = FORTUNE_DOS[hashString(`${seed}:do`) % FORTUNE_DOS.length];
  const dontItem = FORTUNE_DONTS[hashString(`${seed}:dont`) % FORTUNE_DONTS.length];
  const blessing = FORTUNE_BLESSINGS[hashString(`${seed}:bless`) % FORTUNE_BLESSINGS.length];
  return {
    dateKey,
    reroll,
    tierId: tier.id,
    tierZh: tier.zh,
    tierEn: tier.en,
    tierColor: tier.color,
    doZh: doItem.zh,
    doEn: doItem.en,
    dontZh: dontItem.zh,
    dontEn: dontItem.en,
    blessingZh: blessing.zh,
    blessingEn: blessing.en,
  };
}

function judgeRps(playerChoice, maidChoice) {
  if (!RPS_CHOICES.includes(playerChoice)) throw new Error('INVALID_RPS_CHOICE');
  if (playerChoice === maidChoice) return 'draw';
  if (
    (playerChoice === 'rock' && maidChoice === 'scissors') ||
    (playerChoice === 'paper' && maidChoice === 'rock') ||
    (playerChoice === 'scissors' && maidChoice === 'paper')
  ) {
    return 'win';
  }
  return 'lose';
}

function defaultPersisted(nowMs = Date.now()) {
  const today = localDateKey(nowMs);
  return {
    version: 1,
    xp: 0,
    pats: 0,
    snacks: 0,
    filesEaten: 0,
    laserCatches: 0,
    rpsWins: 0,
    rpsLosses: 0,
    rpsDraws: 0,
    rpsStreak: 0,
    rpsBestStreak: 0,
    pomodoroTotal: 0,
    pomodoroToday: 0,
    pomodoroTodayDate: today,
    fortuneDate: today,
    fortuneReroll: 0,
    lastFeedAt: 0,
    todos: [],
  };
}

function sanitizePersisted(raw, nowMs = Date.now()) {
  const base = defaultPersisted(nowMs);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const num = (v, max = 1e8) => Number.isFinite(Number(v)) ? Math.max(0, Math.min(max, Math.floor(Number(v)))) : 0;
  base.xp = num(raw.xp);
  base.pats = num(raw.pats);
  base.snacks = num(raw.snacks);
  base.filesEaten = num(raw.filesEaten);
  base.laserCatches = num(raw.laserCatches);
  base.rpsWins = num(raw.rpsWins);
  base.rpsLosses = num(raw.rpsLosses);
  base.rpsDraws = num(raw.rpsDraws);
  base.rpsStreak = num(raw.rpsStreak, 9999);
  base.rpsBestStreak = Math.max(base.rpsStreak, num(raw.rpsBestStreak, 9999));
  base.pomodoroTotal = num(raw.pomodoroTotal);
  const today = localDateKey(nowMs);
  if (raw.pomodoroTodayDate === today) {
    base.pomodoroToday = num(raw.pomodoroToday, 999);
    base.pomodoroTodayDate = today;
  }
  if (raw.fortuneDate === today) {
    base.fortuneDate = today;
    base.fortuneReroll = num(raw.fortuneReroll, 999);
  }
  base.lastFeedAt = num(raw.lastFeedAt, Number.MAX_SAFE_INTEGER);
  if (Array.isArray(raw.todos)) {
    base.todos = raw.todos
      .filter(item => item && typeof item.id === 'string' && typeof item.text === 'string' && item.text.trim())
      .slice(0, 12)
      .map(item => ({ id: item.id.slice(0, 32), text: item.text.trim().slice(0, 60), done: item.done === true }));
  }
  return base;
}

function timeGreeting(nowMs = Date.now()) {
  const h = new Date(nowMs).getHours();
  if (h >= 5 && h < 11) return { period: 'morning', zh: '早安喵！今天也要写出优雅代码 ☀️', en: 'Good morning! Let’s write clean code today ☀️' };
  if (h >= 11 && h < 14) return { period: 'noon', zh: '午安～记得好好吃饭午休一会喵 🍱', en: 'Lunchtime~ Don’t forget to eat & recharge 🍱' };
  if (h >= 14 && h < 18) return { period: 'afternoon', zh: '下午茶时间到，喝口水伸个懒腰喵 ☕', en: 'Afternoon break — sip water & stretch ☕' };
  if (h >= 18 && h < 23) return { period: 'evening', zh: '晚上好喵！收工前记得提交代码 🌆', en: 'Good evening! Remember to commit before wrapping up 🌆' };
  return { period: 'night', zh: '夜深啦，早点休息别硬刚 Bug 喵 🌙', en: 'It’s late! Rest up — bugs can wait till morning 🌙' };
}

class FunEngine {
  constructor({ dataDir = null, now = () => Date.now(), random = Math.random, onUpdate = null, onPomodoroComplete = null } = {}) {
    this.dataDir = dataDir;
    this.file = dataDir ? path.join(dataDir, 'fun-state.json') : null;
    this.now = now;
    this.random = random;
    this.onUpdate = typeof onUpdate === 'function' ? onUpdate : null;
    this.onPomodoroComplete = typeof onPomodoroComplete === 'function' ? onPomodoroComplete : null;
    this.data = this._load();
    this.pomodoro = {
      status: 'idle', // 'idle' | 'running' | 'paused' | 'done'
      kind: 'focus', // 'focus' | 'break'
      durationSec: 25 * 60,
      remainingSec: 25 * 60,
      endsAt: null,
    };
    this.lastRps = null;
    this.lastRoll = null;
    this.pomodoroTimer = null;
    this.closed = false;
  }

  _load() {
    if (!this.file) return defaultPersisted(this.now());
    try {
      const stat = fs.statSync(this.file);
      if (stat.size > MAX_STATE_BYTES) return defaultPersisted(this.now());
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return sanitizePersisted(parsed, this.now());
    } catch {
      return defaultPersisted(this.now());
    }
  }

  _save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  _rollDateIfNeeded() {
    const today = localDateKey(this.now());
    if (this.data.pomodoroTodayDate !== today) {
      this.data.pomodoroToday = 0;
      this.data.pomodoroTodayDate = today;
    }
    if (this.data.fortuneDate !== today) {
      this.data.fortuneDate = today;
      this.data.fortuneReroll = 0;
    }
  }

  _emit() {
    if (!this.closed && this.onUpdate) this.onUpdate(this.snapshot());
  }

  _clearPomodoroTimer() {
    if (this.pomodoroTimer) {
      clearTimeout(this.pomodoroTimer);
      this.pomodoroTimer = null;
    }
  }

  _syncPomodoroNow() {
    if (this.pomodoro.status !== 'running' || !this.pomodoro.endsAt) return false;
    const remMs = this.pomodoro.endsAt - this.now();
    if (remMs <= 0) {
      this._finishPomodoro();
      return true;
    }
    this.pomodoro.remainingSec = Math.max(1, Math.ceil(remMs / 1000));
    return false;
  }

  _finishPomodoro() {
    this._clearPomodoroTimer();
    const completedKind = this.pomodoro.kind;
    this.pomodoro = {
      ...this.pomodoro,
      status: 'done',
      remainingSec: 0,
      endsAt: null,
    };
    this._rollDateIfNeeded();
    if (completedKind === 'focus') {
      this.data.pomodoroTotal += 1;
      this.data.pomodoroToday += 1;
      this.data.xp += 15;
      this._save();
    }
    const snap = this.snapshot();
    this._emit();
    if (!this.closed && this.onPomodoroComplete) {
      this.onPomodoroComplete({ kind: completedKind, state: snap });
    }
  }

  snapshot() {
    this._rollDateIfNeeded();
    this._syncPomodoroNow();
    const affection = levelFromXp(this.data.xp);
    const fortune = drawFortune({ dateKey: this.data.fortuneDate, reroll: this.data.fortuneReroll });
    return {
      affection,
      stats: {
        pats: this.data.pats,
        snacks: this.data.snacks,
        filesEaten: this.data.filesEaten,
        laserCatches: this.data.laserCatches,
        rpsWins: this.data.rpsWins,
        rpsLosses: this.data.rpsLosses,
        rpsDraws: this.data.rpsDraws,
        rpsStreak: this.data.rpsStreak,
        rpsBestStreak: this.data.rpsBestStreak,
        pomodoroTotal: this.data.pomodoroTotal,
        pomodoroToday: this.data.pomodoroToday,
      },
      todos: this.data.todos.map(item => ({ ...item })),
      greeting: timeGreeting(this.now()),
      fortune,
      pomodoro: { ...this.pomodoro },
      lastRps: this.lastRps ? { ...this.lastRps } : null,
      lastRoll: this.lastRoll ? { ...this.lastRoll } : null,
    };
  }

  pet({ count = 1 } = {}) {
    const n = Math.max(1, Math.min(20, Math.floor(Number(count) || 1)));
    this._rollDateIfNeeded();
    this.data.pats += n;
    this.data.xp += n * 2;
    this._save();
    const snap = this.snapshot();
    this._emit();
    return snap;
  }

  feed({ snack = 'fish' } = {}) {
    this._rollDateIfNeeded();
    const kind = snack === 'catnip' ? 'catnip' : 'fish';
    const gain = kind === 'catnip' ? 12 : 10;
    this.data.snacks += 1;
    this.data.xp += gain;
    this.data.lastFeedAt = this.now();
    this._save();
    const snap = this.snapshot();
    this._emit();
    return {
      snack: kind,
      xpGain: gain,
      messageZh: kind === 'catnip' ? '薄荷香香的！星喵开心得打滚啦 🌿 +12' : '咔嚓咔嚓～脆皮最爱小鱼干啦 🐟 +10',
      messageEn: kind === 'catnip' ? 'Fresh catnip! Starcat is rolling with joy 🌿 +12' : 'Crunch crunch~ Starcat loves dried fish 🐟 +10',
      state: snap,
    };
  }

  fortune({ reroll = false } = {}) {
    this._rollDateIfNeeded();
    if (reroll) {
      this.data.fortuneReroll += 1;
      this.data.xp += 1;
      this._save();
    }
    const snap = this.snapshot();
    this._emit();
    return { fortune: snap.fortune, state: snap };
  }

  roll({ kind = 'dice', sides = 6 } = {}) {
    const normalized = ['dice', 'coin', 'lunch'].includes(kind) ? kind : 'dice';
    let result;
    if (normalized === 'coin') {
      const heads = this.random() < 0.5;
      result = {
        kind: 'coin',
        value: heads ? 'heads' : 'tails',
        labelZh: heads ? '正面 · 干就完了！' : '反面 · 摸鱼再想想',
        labelEn: heads ? 'Heads · Go for it!' : 'Tails · Take a breather',
      };
    } else if (normalized === 'lunch') {
      const idx = Math.floor(this.random() * MEAL_OPTIONS.length) % MEAL_OPTIONS.length;
      const pick = MEAL_OPTIONS[idx];
      result = {
        kind: 'lunch',
        value: pick.zh,
        labelZh: pick.zh,
        labelEn: pick.en,
      };
    } else {
      const s = Math.max(2, Math.min(100, Math.floor(Number(sides) || 6)));
      const num = (Math.floor(this.random() * s) % s) + 1;
      const crit = num === s ? (s >= 20 ? ' · 大成功！' : ' · 欧气爆棚！') : num === 1 ? ' · 脆皮保底' : '';
      const critEn = num === s ? (s >= 20 ? ' · Nat Max!' : ' · Lucky max!') : num === 1 ? ' · Cozy low' : '';
      result = {
        kind: 'dice',
        sides: s,
        value: num,
        labelZh: `D${s} 掷出 ${num}${crit}`,
        labelEn: `D${s} rolled ${num}${critEn}`,
      };
    }
    this.lastRoll = { ...result, at: this.now() };
    this.data.xp += 1;
    this._save();
    const snap = this.snapshot();
    this._emit();
    return { roll: this.lastRoll, state: snap };
  }

  playRps(playerChoice) {
    if (!RPS_CHOICES.includes(playerChoice)) throw new Error('INVALID_RPS_CHOICE');
    const maidChoice = RPS_CHOICES[Math.floor(this.random() * 3) % 3];
    const outcome = judgeRps(playerChoice, maidChoice);
    this._rollDateIfNeeded();
    if (outcome === 'win') {
      this.data.rpsWins += 1;
      this.data.rpsStreak += 1;
      this.data.rpsBestStreak = Math.max(this.data.rpsBestStreak, this.data.rpsStreak);
      this.data.xp += 5;
    } else if (outcome === 'lose') {
      this.data.rpsLosses += 1;
      this.data.rpsStreak = 0;
      this.data.xp += 2;
    } else {
      this.data.rpsDraws += 1;
      this.data.xp += 3;
    }
    this._save();
    const reactionZh = outcome === 'win'
      ? (this.data.rpsStreak >= 3 ? `呜哇 ${this.data.rpsStreak} 连胜！你是读心术大师喵？` : '呜呜脆皮输了，这局算你厉害喵～')
      : outcome === 'lose'
        ? '嘿嘿本喵赢啦！摸摸头算平手怎么样？'
        : '平局！和星喵心有灵犀喵～';
    const reactionEn = outcome === 'win'
      ? (this.data.rpsStreak >= 3 ? `Whoa, ${this.data.rpsStreak} in a row! Mind reader?!` : 'Aww you beat Starcat! Nice move~')
      : outcome === 'lose'
        ? 'Hehe Starcat wins! Rematch anytime~'
        : 'It’s a tie! Great minds think alike~';
    this.lastRps = {
      playerChoice,
      maidChoice,
      outcome,
      streak: this.data.rpsStreak,
      reactionZh,
      reactionEn,
      at: this.now(),
    };
    const snap = this.snapshot();
    this._emit();
    return { round: this.lastRps, state: snap };
  }

  setPomodoroPreset(minutes = 25, kind = null) {
    const mins = Math.max(1, Math.min(120, Math.round(Number(minutes) || 25)));
    const resolvedKind = kind === 'break' || kind === 'focus' ? kind : (mins <= 10 ? 'break' : 'focus');
    this._clearPomodoroTimer();
    this.pomodoro = {
      status: 'idle',
      kind: resolvedKind,
      durationSec: mins * 60,
      remainingSec: mins * 60,
      endsAt: null,
    };
    this._emit();
    return this.snapshot();
  }

  startPomodoro({ minutes = null, kind = null } = {}) {
    if (minutes !== null && minutes !== undefined) {
      const mins = Math.max(1, Math.min(120, Math.round(Number(minutes) || 25)));
      const resolvedKind = kind === 'break' || kind === 'focus' ? kind : (mins <= 10 ? 'break' : 'focus');
      this.pomodoro = {
        status: 'idle',
        kind: resolvedKind,
        durationSec: mins * 60,
        remainingSec: mins * 60,
        endsAt: null,
      };
    }
    const sec = this.pomodoro.status === 'paused' && this.pomodoro.remainingSec > 0
      ? this.pomodoro.remainingSec
      : this.pomodoro.durationSec;
    const endsAt = this.now() + sec * 1000;
    this.pomodoro = {
      ...this.pomodoro,
      status: 'running',
      remainingSec: sec,
      endsAt,
    };
    this._clearPomodoroTimer();
    this.pomodoroTimer = setTimeout(() => {
      if (!this.closed) this._finishPomodoro();
    }, sec * 1000);
    this.pomodoroTimer.unref?.();
    this._emit();
    return this.snapshot();
  }

  pausePomodoro() {
    if (this.pomodoro.status !== 'running') return this.snapshot();
    const remSec = Math.max(1, Math.ceil((this.pomodoro.endsAt - this.now()) / 1000));
    this._clearPomodoroTimer();
    this.pomodoro = {
      ...this.pomodoro,
      status: 'paused',
      remainingSec: remSec,
      endsAt: null,
    };
    this._emit();
    return this.snapshot();
  }

  resetPomodoro() {
    this._clearPomodoroTimer();
    this.pomodoro = {
      ...this.pomodoro,
      status: 'idle',
      remainingSec: this.pomodoro.durationSec,
      endsAt: null,
    };
    this._emit();
    return this.snapshot();
  }

  recordFileEat(count = 1) {
    const n = Math.max(1, Math.min(50, Math.floor(Number(count) || 1)));
    this._rollDateIfNeeded();
    this.data.filesEaten += n;
    this.data.xp += n * 5;
    this._save();
    const snap = this.snapshot();
    this._emit();
    return { eaten: n, xpGain: n * 5, state: snap };
  }

  recordLaserCatch() {
    this._rollDateIfNeeded();
    this.data.laserCatches += 1;
    this.data.xp += 3;
    this._save();
    const snap = this.snapshot();
    this._emit();
    return { catches: this.data.laserCatches, xpGain: 3, state: snap };
  }

  addTodo(text) {
    const clean = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
    if (!clean) throw new Error('EMPTY_TODO');
    if (this.data.todos.length >= 12) this.data.todos.shift();
    const item = { id: `t${this.now().toString(36)}${Math.floor(this.random() * 1000)}`, text: clean, done: false };
    this.data.todos.push(item);
    this._save();
    const snap = this.snapshot();
    this._emit();
    return { item, state: snap };
  }

  toggleTodo(id) {
    const item = this.data.todos.find(x => x.id === id);
    if (!item) return { item: null, completed: false, state: this.snapshot() };
    item.done = !item.done;
    if (item.done) this.data.xp += 4;
    this._save();
    const snap = this.snapshot();
    this._emit();
    return { item: { ...item }, completed: item.done, state: snap };
  }

  removeTodo(id) {
    const before = this.data.todos.length;
    this.data.todos = this.data.todos.filter(x => x.id !== id);
    if (this.data.todos.length !== before) this._save();
    const snap = this.snapshot();
    this._emit();
    return { removed: this.data.todos.length !== before, state: snap };
  }

  clearDoneTodos() {
    const before = this.data.todos.length;
    this.data.todos = this.data.todos.filter(x => !x.done);
    const cleared = before - this.data.todos.length;
    if (cleared > 0) this._save();
    const snap = this.snapshot();
    this._emit();
    return { cleared, state: snap };
  }

  close() {
    this.closed = true;
    this._clearPomodoroTimer();
  }
}

module.exports = {
  FunEngine,
  levelFromXp,
  drawFortune,
  judgeRps,
  localDateKey,
  timeGreeting,
  RPS_CHOICES,
  MEAL_OPTIONS,
};
