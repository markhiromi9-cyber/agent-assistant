'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WeatherService, describeWeatherCode, formatTemp, demoWeather } = require('../src/weather-service.cjs');
const { sanitize, MODES } = require('../src/settings.cjs');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('describeWeatherCode and formatTemp map WMO weather codes and units accurately', () => {
  assert.equal(describeWeatherCode(0, true).icon, 'clear');
  assert.equal(describeWeatherCode(0, false).icon, 'clear-night');
  assert.equal(describeWeatherCode(2, true).zh, '多云');
  assert.equal(describeWeatherCode(61, true).icon, 'rain');
  assert.equal(describeWeatherCode(95, true).icon, 'thunder');
  assert.equal(formatTemp(20, 'C'), 20);
  assert.equal(formatTemp(20, 'F'), 68);
  assert.equal(demoWeather('F').temperature, 72);
});

test('WeatherService resolves custom city, fetches Open-Meteo forecast, caches locally, and converts units', async () => {
  const dataDir = tmpDir('ag-weather-');
  let settings = { weatherCity: '北京', weatherUnit: 'C', language: 'zh-CN' };
  const calls = [];
  const fakeFetch = async url => {
    calls.push(url);
    if (url.includes('geocoding-api.open-meteo.com')) {
      return {
        ok: true,
        async json() {
          return { results: [{ name: '北京市', latitude: 39.9042, longitude: 116.4074 }] };
        },
      };
    }
    if (url.includes('api.open-meteo.com/v1/forecast')) {
      return {
        ok: true,
        async json() {
          return {
            current: { temperature_2m: 18.4, apparent_temperature: 17.1, relative_humidity_2m: 44, weather_code: 2, wind_speed_10m: 11.2, is_day: 1 },
            daily: { temperature_2m_min: [11.6], temperature_2m_max: [21.3] },
          };
        },
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const svc = new WeatherService({ dataDir, getSettings: () => settings, fetchImpl: fakeFetch });
  const live = await svc.refresh({ force: true });
  assert.equal(live.status, 'live');
  assert.equal(live.city, '北京市');
  assert.equal(live.temperature, 18);
  assert.equal(live.tempMin, 12);
  assert.equal(live.tempMax, 21);
  assert.equal(live.humidity, 44);
  assert.equal(live.conditionZh, '多云');
  assert.equal(live.icon, 'partly-cloudy');
  assert.ok(fs.existsSync(path.join(dataDir, 'weather-cache.json')));

  // Switching unit to Fahrenheit updates temperature without re-fetching
  settings = { ...settings, weatherUnit: 'F' };
  const snappedF = svc.snapshot();
  assert.equal(snappedF.unit, 'F');
  assert.equal(snappedF.temperature, 65);

  // Offline reload reads persisted cache cleanly
  const svcOffline = new WeatherService({
    dataDir,
    getSettings: () => settings,
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const cached = svcOffline.snapshot();
  assert.equal(cached.city, '北京市');
  assert.equal(cached.temperature, 65);
  const failed = await svcOffline.refresh({ force: true });
  assert.equal(failed.stale, true);
  assert.equal(failed.city, '北京市');
  svc.close();
  svcOffline.close();
});

test('WeatherService auto-locates when weatherCity is empty', async () => {
  const dataDir = tmpDir('ag-weather-auto-');
  const fakeFetch = async url => {
    if (url.includes('ipwho.is')) {
      return { ok: true, async json() { return { success: true, city: 'Shanghai', latitude: 31.23, longitude: 121.47 }; } };
    }
    if (url.includes('api.open-meteo.com/v1/forecast')) {
      return {
        ok: true,
        async json() {
          return {
            current: { temperature_2m: 23, apparent_temperature: 23, relative_humidity_2m: 55, weather_code: 0, wind_speed_10m: 8, is_day: 1 },
            daily: { temperature_2m_min: [18], temperature_2m_max: [26] },
          };
        },
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const svc = new WeatherService({ dataDir, getSettings: () => ({ weatherCity: '', weatherUnit: 'C', language: 'en' }), fetchImpl: fakeFetch });
  const live = await svc.refresh({ force: true });
  assert.equal(live.status, 'live');
  assert.equal(live.autoLocated, true);
  assert.equal(live.city, 'Shanghai');
  assert.equal(live.conditionEn, 'Clear');
  svc.close();
});

test('settings migrate legacy quota pages to weather and persist weather preferences', () => {
  assert.equal(MODES.includes('quota'), false);
  assert.equal(MODES.includes('accounts'), false);
  assert.equal(MODES.includes('resetForecast'), false);
  assert.equal(MODES[0], 'weather');

  const migrated = sanitize({
    mode: 'quota',
    defaultBubblePage: 'quota',
    bubblePageOrder: ['quota', 'conversation', 'accounts', 'today', 'resetForecast'],
    weatherCity: '  杭州  ',
    weatherUnit: 'F',
  });
  assert.equal(migrated.mode, 'weather');
  assert.equal(migrated.defaultBubblePage, 'weather');
  assert.equal(migrated.bubblePageOrder[0], 'weather');
  assert.equal(migrated.bubblePageOrder.includes('quota'), false);
  assert.equal(migrated.weatherCity, '杭州');
  assert.equal(migrated.weatherUnit, 'F');
});

test('WeatherService fails over to MET Norway when Open-Meteo is unreachable, then wttr.in', async () => {
  const dataDir = tmpDir('ag-weather-fallback-');
  const metFetch = async url => {
    if (url.includes('geocoding-api.open-meteo.com')) {
      return { ok: true, async json() { return { results: [{ name: '北京', latitude: 39.9075, longitude: 116.3972 }] }; } };
    }
    if (url.includes('api.open-meteo.com')) throw new Error('timeout');
    if (url.includes('api.met.no')) {
      return {
        ok: true,
        async json() {
          return {
            properties: {
              timeseries: [
                {
                  time: '2026-12-02T03:00:00Z',
                  data: {
                    instant: { details: { air_temperature: 5.6, relative_humidity: 46.4, wind_speed: 2.2 } },
                    next_1_hours: { summary: { symbol_code: 'partlycloudy_day' } },
                  },
                },
                {
                  time: '2026-12-02T06:00:00Z',
                  data: { instant: { details: { air_temperature: 9.2 } } },
                },
                {
                  time: '2026-12-02T18:00:00Z',
                  data: { instant: { details: { air_temperature: 1.4 } } },
                },
              ],
            },
          };
        },
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const svcMet = new WeatherService({ dataDir, getSettings: () => ({ weatherCity: '北京', weatherUnit: 'C', language: 'zh-CN' }), fetchImpl: metFetch });
  const rMet = await svcMet.refresh({ force: true });
  assert.equal(rMet.status, 'live');
  assert.equal(rMet.provider, 'met.no');
  assert.equal(rMet.temperature, 6);
  assert.equal(rMet.tempMin, 1);
  assert.equal(rMet.tempMax, 9);
  assert.equal(rMet.conditionZh, '多云');
  assert.equal(rMet.icon, 'partly-cloudy');
  svcMet.close();

  const wttrFetch = async url => {
    if (url.includes('geocoding-api.open-meteo.com')) {
      return { ok: true, async json() { return { results: [{ name: '北京', latitude: 39.9075, longitude: 116.3972 }] }; } };
    }
    if (url.includes('api.open-meteo.com') || url.includes('api.met.no')) throw new Error('blocked');
    if (url.includes('wttr.in')) {
      return {
        ok: true,
        async json() {
          return {
            current_condition: [{ temp_C: '7', FeelsLikeC: '5', humidity: '50', windspeedKmph: '10', weatherCode: '113' }],
            weather: [{ mintempC: '1', maxtempC: '10' }],
          };
        },
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const svcWttr = new WeatherService({ dataDir: tmpDir('ag-weather-wttr-'), getSettings: () => ({ weatherCity: '北京', weatherUnit: 'C', language: 'zh-CN' }), fetchImpl: wttrFetch });
  const rWttr = await svcWttr.refresh({ force: true });
  assert.equal(rWttr.status, 'live');
  assert.equal(rWttr.provider, 'wttr.in');
  assert.equal(rWttr.temperature, 7);
  assert.equal(rWttr.tempMin, 1);
  assert.equal(rWttr.tempMax, 10);
  assert.equal(rWttr.conditionZh, '晴');
  svcWttr.close();
});
