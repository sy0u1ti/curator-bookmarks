import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

function installOfflineWeather() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Weather Readings') throw new Error('Expected isolated weather QA extension')
  const endpoints = ['https://api.open-meteo.com/*', 'https://geocoding-api.open-meteo.com/*']
  for (const method of ['contains', 'request']) {
    const original = chrome.permissions[method].bind(chrome.permissions)
    chrome.permissions[method] = (query, callback) => {
      if (query.origins?.length !== 2 || !endpoints.every(origin => query.origins.includes(origin))) {
        if (method === 'request') throw new Error('Unexpected permission request: ' + JSON.stringify(query))
        return callback ? original(query, callback) : original(query)
      }
      if (!callback) return Promise.resolve(true)
      queueMicrotask(() => callback(true))
    }
  }
  const realFetch = window.fetch.bind(window)
  const fixture = window.qaWeather = { calls: 0, current: { temperature_2m: 19.5 } }
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    if (url.origin === 'https://geocoding-api.open-meteo.com') throw new Error('Unexpected geocoding request')
    if (url.origin !== 'https://api.open-meteo.com') return realFetch(input, init)
    if (url.pathname !== '/v1/forecast') throw new Error('Unexpected forecast path: ' + url.pathname)
    fixture.calls++
    return Promise.resolve(Response.json({ current: fixture.current }))
  }
}

const root = '#newtab-weather-module'
const cacheKey = 'curatorBookmarkNewTabWeatherCache'
const refresh = root + ' button[aria-label="刷新天气"]'
const switchFrom = unit => root + ' button[aria-label^="当前' + unit + '度"]'
const calls = page => page.evaluate(() => window.qaWeather.calls)
const readCache = page => page.evaluate(async key => (await chrome.storage.local.get(key))[key], cacheKey)

async function expectReadings(page, temperature, apparent, humidity, wind) {
  await page.waitForFunction(({ root, temperature, labels }) => {
    const card = document.querySelector(root)
    const degree = card?.querySelector('span.tabular-nums')
    const metrics = [...(card?.querySelectorAll('span') ?? [])].filter(span => /^(体感|湿度|风速) /.test(span.textContent))
    return degree?.parentElement.textContent.trim() === temperature && metrics.length === 3 && metrics.every((metric, index) =>
      metric.textContent === labels[index] && metric.getClientRects().length && metric.clientWidth >= metric.scrollWidth)
  }, { root, temperature, labels: ['体感 ' + apparent, '湿度 ' + humidity, '风速 ' + wind] }).catch(async error => {
    const actual = await page.evaluate(root => ({ card: document.querySelector(root)?.innerText, calls: window.qaWeather?.calls }), root)
    throw new Error('Expected ' + [temperature, apparent, humidity, wind].join(' / ') + '; got ' + JSON.stringify(actual), { cause: error })
  })
}

export async function checkWeatherReadings(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  try {
    const first = await task.newPage()
    const base = 'chrome-extension://' + id
    const tabUrl = base + '/src/newtab/newtab.html'
    await first.goto(base + '/qa-weather-seed.html')
    await first.evaluate(() => chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkNewTabModuleSettings: { version: 2, weather: true },
      curatorBookmarkNewTabWeatherPrefs: { location: { name: '上海', latitude: 31.2304, longitude: 121.4737 }, unit: 'c' }
    }))
    await first.goto(tabUrl)
    await expectReadings(first, '20°C', '—', '—', '—')
    await first.waitForFunction(async key => {
      const cache = (await chrome.storage.local.get(key))[key]
      return cache?.temperatureC === 19.5 && cache.apparentTemperatureC === null && cache.humidity === null && cache.windSpeedKmh === null
    }, cacheKey)
    const savedPartial = await readCache(first)
    await first.click(switchFrom('摄氏'))
    await expectReadings(first, '67°F', '—', '—', '—')
    await first.waitForFunction(async () => (await chrome.storage.local.get('curatorBookmarkNewTabWeatherPrefs')).curatorBookmarkNewTabWeatherPrefs.unit === 'f')
    assert.deepEqual(await readCache(first), savedPartial)
    assert.equal(await calls(first), 1)

    const reopened = await task.newPage()
    await reopened.goto(tabUrl)
    const widths = [1440, 768, 390]
    for (const width of widths) {
      await reopened.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await reopened.waitForFunction(width => innerWidth === width, width)
      await expectReadings(reopened, '67°F', '—', '—', '—')
      assert.equal(await reopened.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
      if (config.screenshots) await reopened.screenshot({ path: path.join(config.screenshots, 'missing-' + width + '.png') })
    }
    assert.equal(await calls(reopened), 0, 'fresh partial cache should not trigger a forecast request')
    const cases = [
      [{ temperature_2m: 0, relative_humidity_2m: 0, wind_speed_10m: 0 }, ['32°F', '—', '0%', '0 km/h']],
      [{ temperature_2m: 0, apparent_temperature: 0, wind_speed_10m: 3.6 }, ['32°F', '32°F', '—', '4 km/h']],
      [{ temperature_2m: 0, apparent_temperature: 0, relative_humidity_2m: 61 }, ['32°F', '32°F', '61%', '—']],
      [{ temperature_2m: 0, apparent_temperature: 0, relative_humidity_2m: 0, wind_speed_10m: 0 }, ['32°F', '32°F', '0%', '0 km/h']]
    ]
    let refreshes = 0
    for (const [current, labels] of cases) {
      await reopened.evaluate(current => { window.qaWeather.current = current }, current)
      await reopened.click(refresh)
      await expectReadings(reopened, ...labels)
      assert.equal(await calls(reopened), ++refreshes)
    }
    await reopened.click(switchFrom('华氏'))
    await expectReadings(reopened, '0°C', '0°C', '0%', '0 km/h')
    if (config.screenshots) await reopened.screenshot({ path: path.join(config.screenshots, 'zero-390.png') })
    await reopened.waitForFunction(async key => {
      const cache = (await chrome.storage.local.get(key))[key]
      return cache?.temperatureC === 0 && cache.apparentTemperatureC === 0 && cache.humidity === 0 && cache.windSpeedKmh === 0
    }, cacheKey)
    const lastGood = await readCache(reopened)
    await reopened.evaluate(() => { window.qaWeather.current = { relative_humidity_2m: 45 } })
    await reopened.click(refresh)
    await reopened.waitForFunction(root => document.querySelector(root + ' [role="alert"]')?.innerText.includes('天气服务缺少实时温度数据'), root)
    assert.deepEqual(await readCache(reopened), lastGood)
    assert.equal(await calls(reopened), refreshes + 1)
    assert.equal(await calls(first), 1)
    for (const page of [first, reopened]) assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
    return { widths, coldRequests: 1, reopenRequests: 0, refreshes: refreshes + 1, missingPrimaryKeptCache: true }
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'weather-readings-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Weather Readings', root, entries: ['newtab'] })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + installOfflineWeather.toString() + ')();\n')
  await writeFile(path.join(extension, 'qa-weather-seed.html'), '<!doctype html><title>QA weather seed</title>')
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r6-4-views') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Weather Readings',
    scenarioFile: process.argv[1], exportName: 'checkWeatherReadings', config: { extension, screenshots } })
}
