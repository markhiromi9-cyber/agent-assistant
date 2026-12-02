'use strict';

// Free, zero-API-key live weather & geolocation service.
// Races Open-Meteo and MET Norway (api.met.no) in parallel with wttr.in fallback
// so weather loads reliably across direct and proxied networks.
// Uses Electron's net.fetch when available (automatically honoring OS proxy settings),
// falling back to Node's built-in fetch in tests.
const fs = require('node:fs');
const path = require('node:path');

const CACHE_MAX_AGE_MS = 6 * 3600 * 1000;
const STALE_AFTER_MS = 2 * 3600 * 1000;
const MET_NO_UA = 'AntigravityMaidWidget/0.3 (+https://github.com/markhiromi9-cyber/antigravity-maid-widget)';

const WMO_TABLE = Object.freeze({
  0: { icon: 'clear', zh: '晴', en: 'Clear' },
  1: { icon: 'mostly-clear', zh: '晴朗', en: 'Mostly clear' },
  2: { icon: 'partly-cloudy', zh: '多云', en: 'Partly cloudy' },
  3: { icon: 'cloudy', zh: '阴', en: 'Overcast' },
  45: { icon: 'fog', zh: '雾', en: 'Fog' },
  48: { icon: 'fog', zh: '冻雾', en: 'Rime fog' },
  51: { icon: 'drizzle', zh: '小毛雨', en: 'Light drizzle' },
  53: { icon: 'drizzle', zh: '毛毛雨', en: 'Drizzle' },
  55: { icon: 'drizzle', zh: '浓毛雨', en: 'Dense drizzle' },
  56: { icon: 'drizzle', zh: '冻毛雨', en: 'Freezing drizzle' },
  57: { icon: 'drizzle', zh: '强冻雨', en: 'Freezing drizzle' },
  61: { icon: 'rain', zh: '小雨', en: 'Light rain' },
  63: { icon: 'rain', zh: '中雨', en: 'Rain' },
  65: { icon: 'rain', zh: '大雨', en: 'Heavy rain' },
  66: { icon: 'rain', zh: '冻雨', en: 'Freezing rain' },
  67: { icon: 'rain', zh: '大冻雨', en: 'Heavy freezing rain' },
  71: { icon: 'snow', zh: '小雪', en: 'Light snow' },
  73: { icon: 'snow', zh: '中雪', en: 'Snow' },
  75: { icon: 'snow', zh: '大雪', en: 'Heavy snow' },
  77: { icon: 'snow', zh: '雪粒', en: 'Snow grains' },
  80: { icon: 'rain', zh: '小阵雨', en: 'Light showers' },
  81: { icon: 'rain', zh: '阵雨', en: 'Showers' },
  82: { icon: 'rain', zh: '强阵雨', en: 'Heavy showers' },
  85: { icon: 'snow', zh: '阵雪', en: 'Snow showers' },
  86: { icon: 'snow', zh: '大阵雪', en: 'Heavy snow showers' },
  95: { icon: 'thunder', zh: '雷阵雨', en: 'Thunderstorm' },
  96: { icon: 'thunder', zh: '雷雨冰雹', en: 'Thunderstorm & hail' },
  99: { icon: 'thunder', zh: '强雷暴', en: 'Severe thunderstorm' },
});

function describeWeatherCode(code, isDay = true) {
  const num = Number(code);
  const entry = WMO_TABLE[num] || { icon: 'partly-cloudy', zh: '多云', en: 'Cloudy' };
  const icon = !isDay && (entry.icon === 'clear' || entry.icon === 'mostly-clear') ? 'clear-night'
    : !isDay && entry.icon === 'partly-cloudy' ? 'partly-cloudy-night'
    : entry.icon;
  return { code: Number.isFinite(num) ? num : -1, icon, zh: entry.zh, en: entry.en };
}

function describeMetNoSymbol(symbolCode = '') {
  const raw = String(symbolCode || '').toLowerCase();
  const isNight = raw.endsWith('_night');
  const base = raw.replace(/_(day|night|polartwilight)$/, '');
  if (base === 'clearsky') return { code: 0, isDay: !isNight, icon: isNight ? 'clear-night' : 'clear', zh: '晴', en: 'Clear' };
  if (base === 'fair') return { code: 1, isDay: !isNight, icon: isNight ? 'clear-night' : 'mostly-clear', zh: '晴朗', en: 'Mostly clear' };
  if (base === 'partlycloudy') return { code: 2, isDay: !isNight, icon: isNight ? 'partly-cloudy-night' : 'partly-cloudy', zh: '多云', en: 'Partly cloudy' };
  if (base === 'cloudy') return { code: 3, isDay: !isNight, icon: 'cloudy', zh: '阴', en: 'Overcast' };
  if (base === 'fog') return { code: 45, isDay: !isNight, icon: 'fog', zh: '雾', en: 'Fog' };
  if (base.includes('thunder')) return { code: 95, isDay: !isNight, icon: 'thunder', zh: '雷阵雨', en: 'Thunderstorm' };
  if (base.includes('sleet')) return { code: 73, isDay: !isNight, icon: 'snow', zh: '雨夹雪', en: 'Sleet' };
  if (base.includes('snow')) {
    if (base.includes('light')) return { code: 71, isDay: !isNight, icon: 'snow', zh: '小雪', en: 'Light snow' };
    if (base.includes('heavy')) return { code: 75, isDay: !isNight, icon: 'snow', zh: '大雪', en: 'Heavy snow' };
    return { code: 73, isDay: !isNight, icon: 'snow', zh: '中雪', en: 'Snow' };
  }
  if (base.includes('rain')) {
    if (base.includes('light')) return { code: 61, isDay: !isNight, icon: 'rain', zh: '小雨', en: 'Light rain' };
    if (base.includes('heavy')) return { code: 65, isDay: !isNight, icon: 'rain', zh: '大雨', en: 'Heavy rain' };
    if (base.includes('shower')) return { code: 81, isDay: !isNight, icon: 'rain', zh: '阵雨', en: 'Showers' };
    return { code: 63, isDay: !isNight, icon: 'rain', zh: '中雨', en: 'Rain' };
  }
  return { code: 2, isDay: !isNight, icon: isNight ? 'partly-cloudy-night' : 'partly-cloudy', zh: '多云', en: 'Partly cloudy' };
}

function describeWttrCode(code, isDay = true) {
  const num = Number(code);
  if (num === 113) return { code: 0, icon: isDay ? 'clear' : 'clear-night', zh: '晴', en: 'Clear' };
  if (num === 116) return { code: 2, icon: isDay ? 'partly-cloudy' : 'partly-cloudy-night', zh: '多云', en: 'Partly cloudy' };
  if (num === 119 || num === 122) return { code: 3, icon: 'cloudy', zh: '阴', en: 'Overcast' };
  if ([143, 149, 248, 260].includes(num)) return { code: 45, icon: 'fog', zh: '雾霾', en: 'Fog / Haze' };
  if ([200, 386, 389, 392, 395].includes(num)) return { code: 95, icon: 'thunder', zh: '雷阵雨', en: 'Thunderstorm' };
  if ([179, 182, 185, 227, 230, 320, 323, 326, 329, 332, 335, 338, 368, 371, 374, 377].includes(num)) {
    return { code: 73, icon: 'snow', zh: '雪', en: 'Snow' };
  }
  if (num >= 176) return { code: 63, icon: 'rain', zh: '雨', en: 'Rain' };
  return { code: 2, icon: isDay ? 'partly-cloudy' : 'partly-cloudy-night', zh: '多云', en: 'Partly cloudy' };
}

function formatTemp(celsius, unit = 'C') {
  if (typeof celsius !== 'number' || !Number.isFinite(celsius)) return null;
  return unit === 'F' ? Math.round((celsius * 9) / 5 + 32) : Math.round(celsius);
}

function demoWeather(unit = 'C') {
  const now = new Date().toISOString();
  const c = 22, minC = 16, maxC = 25, feelsC = 21;
  return {
    status: 'demo',
    city: '星喵市',
    cityEn: 'Starcat City',
    autoLocated: false,
    unit: unit === 'F' ? 'F' : 'C',
    temperatureC: c,
    feelsLikeC: feelsC,
    tempMinC: minC,
    tempMaxC: maxC,
    temperature: formatTemp(c, unit),
    feelsLike: formatTemp(feelsC, unit),
    tempMin: formatTemp(minC, unit),
    tempMax: formatTemp(maxC, unit),
    humidity: 48,
    windKmh: 9,
    isDay: true,
    weatherCode: 0,
    icon: 'clear',
    conditionZh: '晴',
    conditionEn: 'Clear',
    updatedAt: now,
    error: null,
  };
}

function defaultFetchImpl() {
  try {
    const electron = require('electron');
    if (electron?.net && typeof electron.net.fetch === 'function') {
      return (url, opts) => electron.net.fetch(url, opts);
    }
  } catch {}
  return (url, opts) => globalThis.fetch(url, opts);
}

async function fetchJson(fetchFn, url, timeoutMs = 6500, extraHeaders = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        'Accept': 'application/json',
        'User-Agent': MET_NO_UA,
        ...(extraHeaders || {}),
      },
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 'ERR'}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

class WeatherService {
  constructor({
    dataDir = null,
    getSettings = () => ({}),
    fetchImpl = null,
    now = () => Date.now(),
    refreshIntervalMs = 20 * 60 * 1000,
    onUpdate = null,
  } = {}) {
    this.dataDir = dataDir;
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => ({});
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.now = now;
    this.refreshIntervalMs = refreshIntervalMs;
    this.onUpdate = typeof onUpdate === 'function' ? onUpdate : null;
    this.cacheFile = dataDir ? path.join(dataDir, 'weather-cache.json') : null;
    this.geoCache = new Map();
    this.last = this._loadCache();
    this.inflight = null;
    this.timer = null;
    this.closed = false;
  }

  _fetch() {
    return this.fetchImpl || defaultFetchImpl();
  }

  _loadCache() {
    if (!this.cacheFile) return null;
    try {
      const stat = fs.statSync(this.cacheFile);
      if (stat.size > 65536) return null;
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || typeof parsed.temperatureC !== 'number') return null;
      const age = this.now() - (Date.parse(parsed.updatedAt) || stat.mtimeMs);
      if (age > CACHE_MAX_AGE_MS) return null;
      return { ...parsed, stale: age > STALE_AFTER_MS };
    } catch {
      return null;
    }
  }

  _saveCache(data) {
    if (!this.cacheFile || !data) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const tmp = `${this.cacheFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.cacheFile);
    } catch {}
  }

  snapshot() {
    const unit = this.getSettings()?.weatherUnit === 'F' ? 'F' : 'C';
    if (!this.last) {
      return {
        status: 'loading',
        city: this.getSettings()?.weatherCity || '',
        unit,
        temperature: null,
        tempMin: null,
        tempMax: null,
        humidity: null,
        icon: 'partly-cloudy',
        conditionZh: '天气读取中…',
        conditionEn: 'Loading weather…',
        updatedAt: null,
        error: null,
      };
    }
    return this._applyUnit(this.last, unit);
  }

  _applyUnit(data, unit) {
    const u = unit === 'F' ? 'F' : 'C';
    return {
      ...data,
      unit: u,
      temperature: formatTemp(data.temperatureC, u),
      feelsLike: formatTemp(data.feelsLikeC, u),
      tempMin: formatTemp(data.tempMinC, u),
      tempMax: formatTemp(data.tempMaxC, u),
    };
  }

  start() {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => {
      if (!this.closed) void this.refresh();
    }, this.refreshIntervalMs);
    this.timer.unref?.();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
  }

  async _resolveCity(cityQuery, lang) {
    const key = `${cityQuery.toLowerCase()}::${lang}`;
    if (this.geoCache.has(key)) return this.geoCache.get(key);
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityQuery)}&count=1&language=${encodeURIComponent(lang)}&format=json`;
    const data = await fetchJson(this._fetch(), url, 6500);
    const hit = Array.isArray(data?.results) ? data.results[0] : null;
    if (!hit || !Number.isFinite(hit.latitude) || !Number.isFinite(hit.longitude)) {
      throw new Error('CITY_NOT_FOUND');
    }
    const resolved = {
      name: String(hit.name || cityQuery).trim(),
      latitude: hit.latitude,
      longitude: hit.longitude,
      autoLocated: false,
      query: cityQuery,
    };
    this.geoCache.set(key, resolved);
    return resolved;
  }

  async _autoLocate() {
    const fetchFn = this._fetch();
    const providers = [
      async () => {
        const data = await fetchJson(fetchFn, 'https://ipwho.is/', 5500);
        if (data?.success !== false && Number.isFinite(Number(data?.latitude)) && Number.isFinite(Number(data?.longitude))) {
          return {
            name: String(data.city || data.region || data.country || '').trim(),
            latitude: Number(data.latitude),
            longitude: Number(data.longitude),
            autoLocated: true,
          };
        }
        return null;
      },
      async () => {
        const data = await fetchJson(fetchFn, 'https://get.geojs.io/v1/ip/geo.json', 5500);
        if (Number.isFinite(Number(data?.latitude)) && Number.isFinite(Number(data?.longitude))) {
          return {
            name: String(data.city || data.region || data.country || '').trim(),
            latitude: Number(data.latitude),
            longitude: Number(data.longitude),
            autoLocated: true,
          };
        }
        return null;
      },
    ];
    for (const provider of providers) {
      try {
        const result = await provider();
        if (result) return result;
      } catch {}
    }
    throw new Error('LOCATION_UNAVAILABLE');
  }

  async _fetchOpenMeteo(loc) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(loc.latitude)}&longitude=${encodeURIComponent(loc.longitude)}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
    const forecast = await fetchJson(this._fetch(), url, 5500);
    const cur = forecast?.current || {};
    const daily = forecast?.daily || {};
    const tempC = Number(cur.temperature_2m);
    if (!Number.isFinite(tempC)) throw new Error('OPEN_METEO_INVALID');
    const feelsC = Number.isFinite(Number(cur.apparent_temperature)) ? Number(cur.apparent_temperature) : tempC;
    const minC = Number.isFinite(Number(daily.temperature_2m_min?.[0])) ? Number(daily.temperature_2m_min[0]) : null;
    const maxC = Number.isFinite(Number(daily.temperature_2m_max?.[0])) ? Number(daily.temperature_2m_max[0]) : null;
    const humidity = Number.isFinite(Number(cur.relative_humidity_2m)) ? Math.round(Number(cur.relative_humidity_2m)) : null;
    const windKmh = Number.isFinite(Number(cur.wind_speed_10m)) ? Math.round(Number(cur.wind_speed_10m)) : null;
    const isDay = cur.is_day !== 0;
    const desc = describeWeatherCode(cur.weather_code, isDay);
    return {
      provider: 'open-meteo',
      temperatureC: tempC,
      feelsLikeC: feelsC,
      tempMinC: minC,
      tempMaxC: maxC,
      humidity,
      windKmh,
      isDay,
      weatherCode: desc.code,
      icon: desc.icon,
      conditionZh: desc.zh,
      conditionEn: desc.en,
    };
  }

  async _fetchMetNo(loc) {
    const lat = Number(loc.latitude).toFixed(4);
    const lon = Number(loc.longitude).toFixed(4);
    const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`;
    const payload = await fetchJson(this._fetch(), url, 6500, { 'User-Agent': MET_NO_UA });
    const series = Array.isArray(payload?.properties?.timeseries) ? payload.properties.timeseries : [];
    const first = series[0]?.data;
    const details = first?.instant?.details;
    const tempC = Number(details?.air_temperature);
    if (!Number.isFinite(tempC)) throw new Error('MET_NO_INVALID');
    const symbol = first?.next_1_hours?.summary?.symbol_code
      || first?.next_6_hours?.summary?.symbol_code
      || first?.next_12_hours?.summary?.symbol_code
      || 'partlycloudy_day';
    const desc = describeMetNoSymbol(symbol);
    const humidity = Number.isFinite(Number(details?.relative_humidity)) ? Math.round(Number(details.relative_humidity)) : null;
    const windMs = Number(details?.wind_speed);
    const windKmh = Number.isFinite(windMs) ? Math.round(windMs * 3.6) : null;
    const windowTemps = series.slice(0, 24)
      .map(entry => Number(entry?.data?.instant?.details?.air_temperature))
      .filter(Number.isFinite);
    const minC = windowTemps.length ? Math.min(...windowTemps) : tempC;
    const maxC = windowTemps.length ? Math.max(...windowTemps) : tempC;
    return {
      provider: 'met.no',
      temperatureC: tempC,
      feelsLikeC: tempC,
      tempMinC: minC,
      tempMaxC: maxC,
      humidity,
      windKmh,
      isDay: desc.isDay,
      weatherCode: desc.code,
      icon: desc.icon,
      conditionZh: desc.zh,
      conditionEn: desc.en,
    };
  }

  async _fetchWttr(loc) {
    const lat = Number(loc.latitude).toFixed(4);
    const lon = Number(loc.longitude).toFixed(4);
    const url = `https://wttr.in/${encodeURIComponent(`${lat},${lon}`)}?format=j1`;
    const payload = await fetchJson(this._fetch(), url, 6500, { 'User-Agent': 'curl/8.0' });
    const cur = payload?.current_condition?.[0];
    const day0 = payload?.weather?.[0];
    const tempC = Number(cur?.temp_C);
    if (!Number.isFinite(tempC)) throw new Error('WTTR_INVALID');
    const feelsC = Number.isFinite(Number(cur?.FeelsLikeC)) ? Number(cur.FeelsLikeC) : tempC;
    const minC = Number.isFinite(Number(day0?.mintempC)) ? Number(day0.mintempC) : null;
    const maxC = Number.isFinite(Number(day0?.maxtempC)) ? Number(day0.maxtempC) : null;
    const humidity = Number.isFinite(Number(cur?.humidity)) ? Math.round(Number(cur.humidity)) : null;
    const windKmh = Number.isFinite(Number(cur?.windspeedKmph)) ? Math.round(Number(cur.windspeedKmph)) : null;
    const hour = new Date(this.now()).getHours();
    const isDay = hour >= 6 && hour < 19;
    const desc = describeWttrCode(cur?.weatherCode, isDay);
    return {
      provider: 'wttr.in',
      temperatureC: tempC,
      feelsLikeC: feelsC,
      tempMinC: minC,
      tempMaxC: maxC,
      humidity,
      windKmh,
      isDay,
      weatherCode: desc.code,
      icon: desc.icon,
      conditionZh: desc.zh,
      conditionEn: desc.en,
    };
  }

  async _fetchForecast(loc) {
    try {
      return await Promise.any([
        this._fetchOpenMeteo(loc),
        this._fetchMetNo(loc),
      ]);
    } catch {
      return await this._fetchWttr(loc);
    }
  }

  async refresh({ force = false } = {}) {
    if (this.closed) return this.snapshot();
    if (this.inflight) return this.inflight;

    const settings = this.getSettings() || {};
    const cityQuery = typeof settings.weatherCity === 'string' ? settings.weatherCity.trim() : '';
    const unit = settings.weatherUnit === 'F' ? 'F' : 'C';
    const lang = String(settings.language || 'zh-CN').startsWith('en') ? 'en' : 'zh';

    if (!force && this.last && !this.last.stale) {
      const sameQuery = (this.last.query || '') === cityQuery;
      const age = this.now() - (Date.parse(this.last.updatedAt) || 0);
      if (sameQuery && age < 60_000) {
        return this._applyUnit(this.last, unit);
      }
    }

    const task = (async () => {
      try {
        const loc = cityQuery
          ? await this._resolveCity(cityQuery, lang)
          : await this._autoLocate();
        const wx = await this._fetchForecast(loc);

        const next = {
          status: 'live',
          provider: wx.provider,
          city: loc.name || cityQuery || (lang === 'en' ? 'Local' : '当前位置'),
          query: cityQuery,
          autoLocated: loc.autoLocated === true,
          latitude: loc.latitude,
          longitude: loc.longitude,
          temperatureC: wx.temperatureC,
          feelsLikeC: wx.feelsLikeC,
          tempMinC: wx.tempMinC,
          tempMaxC: wx.tempMaxC,
          humidity: wx.humidity,
          windKmh: wx.windKmh,
          isDay: wx.isDay,
          weatherCode: wx.weatherCode,
          icon: wx.icon,
          conditionZh: wx.conditionZh,
          conditionEn: wx.conditionEn,
          updatedAt: new Date(this.now()).toISOString(),
          stale: false,
          error: null,
        };
        this.last = next;
        this._saveCache(next);
        const result = this._applyUnit(next, unit);
        if (!this.closed && this.onUpdate) this.onUpdate(result);
        return result;
      } catch (error) {
        const code = error?.message || 'WEATHER_ERROR';
        const message = code === 'CITY_NOT_FOUND'
          ? '未找到该城市，请检查拼写或留空自动定位。'
          : code === 'LOCATION_UNAVAILABLE'
            ? '自动定位暂不可用，可在设置中手动输入城市。'
            : '天气获取失败，点击气泡重试。';
        if (this.last && (this.last.query || '') === cityQuery) {
          this.last = { ...this.last, stale: true, error: message };
          const result = this._applyUnit(this.last, unit);
          if (!this.closed && this.onUpdate) this.onUpdate(result);
          return result;
        }
        const offline = {
          status: 'offline',
          city: cityQuery,
          query: cityQuery,
          autoLocated: !cityQuery,
          unit,
          temperature: null,
          feelsLike: null,
          tempMin: null,
          tempMax: null,
          humidity: null,
          windKmh: null,
          isDay: true,
          weatherCode: -1,
          icon: 'partly-cloudy',
          conditionZh: code === 'CITY_NOT_FOUND' ? '未找到城市' : '天气离线',
          conditionEn: code === 'CITY_NOT_FOUND' ? 'City not found' : 'Weather offline',
          updatedAt: null,
          stale: false,
          error: message,
        };
        if (!this.closed && this.onUpdate) this.onUpdate(offline);
        return offline;
      }
    })().finally(() => {
      if (this.inflight === task) this.inflight = null;
    });

    this.inflight = task;
    return task;
  }
}

module.exports = {
  WeatherService,
  describeWeatherCode,
  describeMetNoSymbol,
  describeWttrCode,
  formatTemp,
  demoWeather,
};
