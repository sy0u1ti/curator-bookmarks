import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { getEgoExecutable } from '../testing/ego-qa-extension.mjs'
import { build as bundleFixture } from 'esbuild'

const args = process.argv.slice(2)
if (args.length && !(args.length === 2 && args[0] === '--dist')) {
  throw new Error('Usage: node src/popup/smart-classification-browser.test.mjs [--dist BUILD_DIRECTORY]')
}
const build = path.resolve(args[1] || 'dist')
const { buildId } = JSON.parse(await readFile(path.join(build, 'build-info.json'), 'utf8'))
const binary = process.env.EGO_LITE_EXECUTABLE || (process.platform === 'win32'
  ? path.join(process.env.ProgramFiles, 'Citro Labs/ego lite/Application/ego.exe') : '')
if (!binary) throw new Error('Set EGO_LITE_EXECUTABLE to the installed Ego Lite browser')
const parent = path.resolve('.tmp-test')
await mkdir(parent, { recursive: true })
const root = await mkdtemp(path.join(parent, 'smart-classification-'))
const screenshotDir = path.join(parent, 'smart-ui-review')
await mkdir(screenshotDir, { recursive: true })
const profile = path.join(root, 'profile')
const service = '--ego-server-name=curator-smart-' + randomUUID()
const env = { ...process.env, CURATOR_HEADLESS: '1', TEMP: root, TMP: root, TMPDIR: root }
const browser = spawn(binary, [service, '--headless=new', '--user-data-dir=' + profile, '--disable-sync',
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging',
  '--proxy-server=http://127.0.0.1:9', 'about:blank'], { env, stdio: 'ignore', windowsHide: true })
const closed = new Promise(resolve => { browser.once('exit', resolve); browser.once('error', resolve) })
const execute = promisify(execFile)
async function ego(script) {
  const { stdout, stderr } = await execute(getEgoExecutable(), [service, 'nodejs', '-e', script],
    { env, timeout: 120000, windowsHide: true, maxBuffer: 2 ** 20 }).catch(error => {
      if (error.stdout) process.stdout.write(error.stdout)
      if (error.stderr) process.stderr.write(error.stderr)
      throw new Error('Headless Ego scenario failed: ' + (error.code || error.message))
    })
  process.stdout.write(stdout)
  process.stderr.write(stderr)
}

try {
  await new Promise((resolve, reject) => { browser.once('spawn', resolve); browser.once('error', reject) })
  const scenario = new URL('../testing/smart-classification.fixture.mjs', import.meta.url).href
  await bundleFixture({ entryPoints: ['src/testing/qa-folder-index-worker.ts'], outfile: path.join(root, 'qa-index-body.js'), bundle: true, format: 'esm', platform: 'browser' })
  const file = path.join(root, 'run.mjs')
  await writeFile(file, 'import { runChecks } from ' + JSON.stringify(scenario) + ';\nawait runChecks(' +
    JSON.stringify({ root, profile, build, buildId, screenshotDir }) + ');\n')
  await ego('await import(' + JSON.stringify(pathToFileURL(file).href) + ')')
} finally {
  try {
    const space = await readFile(path.join(root, 'space.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (space) await ego('await (await taskSpace(' + JSON.parse(space) + ')).finish({keep:[]})')
  } finally {
    if (browser.exitCode === null) browser.kill()
    await closed
    if (path.dirname(root) !== parent) throw new Error('Unexpected Ego fixture directory')
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
}
