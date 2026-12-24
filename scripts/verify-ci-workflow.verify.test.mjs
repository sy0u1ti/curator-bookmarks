import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'verify.yml')
const REQUIRED_OS_LIST = ['macos-latest', 'ubuntu-latest', 'windows-latest']

const ERROR_SWALLOW_PATTERNS = [
  /\|\|\s*true\b/i,
  /\|\|\s*:(?:\s|$)/,
  /;\s*true\b/i,
  /\bset\s+\+e\b/i,
  /\bexit\s+0\b/i,
  /\$ErrorActionPreference\s*=\s*['"]?SilentlyContinue['"]?/i
]

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function normalizeCondition(rawIf) {
  if (typeof rawIf !== 'string') return ''
  let text = rawIf.trim()
  if (text.startsWith('${{') && text.endsWith('}}')) {
    text = text.slice(3, -2).trim()
  }
  return text.replace(/\s+/g, ' ')
}

function isLinuxOnlyCondition(rawIf) {
  const cond = normalizeCondition(rawIf)
  return cond === "runner.os == 'Linux'" || cond === 'runner.os == "Linux"'
}

function isNonLinuxCondition(rawIf) {
  const cond = normalizeCondition(rawIf)
  return (
    cond === "runner.os != 'Linux'" ||
    cond === 'runner.os != "Linux"' ||
    cond === "runner.os == 'macOS' || runner.os == 'Windows'" ||
    cond === "runner.os == 'Windows' || runner.os == 'macOS'"
  )
}

function isTruthyContinueOnError(value) {
  if (value === true) return true
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase()
    return trimmed !== '' && trimmed !== 'false'
  }
  return false
}

function toStringEnvMap(envObj) {
  const result = {}
  if (!isPlainObject(envObj)) return result
  for (const [key, value] of Object.entries(envObj)) {
    result[key] = value === null || value === undefined ? '' : String(value)
  }
  return result
}

function validateVerifyWorkflowYaml(yamlText) {
  const errors = []
  const doc = parseDocument(yamlText, { uniqueKeys: true, strict: true })
  for (const err of doc.errors) errors.push(`yaml-parse-error: ${err.message}`)
  for (const warn of doc.warnings) errors.push(`yaml-parse-warning: ${warn.message}`)
  if (errors.length > 0) return { ok: false, errors, workflow: null }

  const workflow = doc.toJS()
  if (!isPlainObject(workflow)) {
    return { ok: false, errors: ['workflow root must be a YAML mapping'], workflow: null }
  }

  // Triggers: push on main + pull_request.
  const triggers = workflow.on
  if (!isPlainObject(triggers)) {
    errors.push('workflow.on must be a mapping with push and pull_request triggers')
  } else {
    const push = triggers.push
    if (!isPlainObject(push) || !Array.isArray(push.branches) || !push.branches.includes('main')) {
      errors.push('workflow.on.push.branches must include "main"')
    }
    if (!Object.hasOwn(triggers, 'pull_request') || triggers.pull_request === false) {
      errors.push('workflow.on must include pull_request trigger')
    } else if (triggers.pull_request !== null && !isPlainObject(triggers.pull_request)) {
      errors.push('workflow.on.pull_request must be empty or a mapping')
    }
    if (
      Object.hasOwn(triggers, 'workflow_dispatch') &&
      triggers.workflow_dispatch !== null &&
      !isPlainObject(triggers.workflow_dispatch)
    ) {
      errors.push('workflow.on.workflow_dispatch must be empty or a mapping')
    }
  }

  // Minimal permissions: contents: read only.
  if (
    !isPlainObject(workflow.permissions) ||
    Object.keys(workflow.permissions).length !== 1 ||
    workflow.permissions.contents !== 'read'
  ) {
    errors.push('workflow.permissions must be minimal: { contents: read }')
  }

  // Concurrency: scoped by workflow/ref, never cancelling main pushes.
  if (!isPlainObject(workflow.concurrency)) {
    errors.push('workflow.concurrency must be configured')
  } else {
    const group = String(workflow.concurrency.group ?? '')
    if (!group.includes('github.workflow') || !group.includes('github.ref')) {
      errors.push('workflow.concurrency.group must scope by github.workflow and github.ref')
    }
    const cancel = workflow.concurrency['cancel-in-progress']
    if (cancel === true) {
      errors.push('workflow.concurrency.cancel-in-progress must not unconditionally cancel main pushes')
    } else if (typeof cancel === 'string') {
      const normalized = normalizeCondition(cancel)
      const safePrCancel =
        normalized === "github.event_name == 'pull_request'" ||
        normalized === 'github.event_name == "pull_request"' ||
        normalized === "github.ref != 'refs/heads/main'"
      if (!safePrCancel) {
        errors.push(`workflow.concurrency.cancel-in-progress must guard main pushes, got: ${cancel}`)
      }
    } else if (cancel !== false) {
      errors.push('workflow.concurrency.cancel-in-progress must guard main pushes')
    }
  }

  // Jobs & global continue-on-error / error-swallowing guards.
  if (!isPlainObject(workflow.jobs) || Object.keys(workflow.jobs).length === 0) {
    errors.push('workflow.jobs must define at least the verify job')
    return { ok: false, errors, workflow }
  }

  for (const [jobId, job] of Object.entries(workflow.jobs)) {
    if (!isPlainObject(job)) {
      errors.push(`job "${jobId}" must be a mapping`)
      continue
    }
    if (isTruthyContinueOnError(job['continue-on-error'])) {
      errors.push(`job "${jobId}" must not set continue-on-error`)
    }
    if (
      Object.hasOwn(job, 'permissions') &&
      (!isPlainObject(job.permissions) ||
        Object.keys(job.permissions).length !== 1 ||
        job.permissions.contents !== 'read')
    ) {
      errors.push(`job "${jobId}" must not widen permissions beyond { contents: read }`)
    }
    if (Array.isArray(job.steps)) {
      for (let i = 0; i < job.steps.length; i += 1) {
        const step = job.steps[i]
        if (!isPlainObject(step)) {
          errors.push(`job "${jobId}" step #${i + 1} must be a mapping`)
          continue
        }
        if (isTruthyContinueOnError(step['continue-on-error'])) {
          errors.push(`job "${jobId}" step #${i + 1} must not set continue-on-error`)
        }
        if (typeof step.run === 'string') {
          for (const pattern of ERROR_SWALLOW_PATTERNS) {
            if (pattern.test(step.run)) {
              errors.push(`job "${jobId}" step #${i + 1} contains forbidden error-swallowing pattern: ${step.run.trim()}`)
            }
          }
          if (/\bnpm\s+(?:i|install)\b/.test(step.run)) {
            errors.push(`job "${jobId}" step #${i + 1} must use "npm ci" instead of "npm install"`)
          }
        }
      }
    }
  }

  const verifyJob = workflow.jobs.verify
  if (!isPlainObject(verifyJob)) {
    errors.push('workflow.jobs.verify must be defined')
    return { ok: false, errors, workflow }
  }

  if (verifyJob.if) {
    errors.push('verify job must run unconditionally without job-level if filter')
  }
  if (verifyJob['runs-on'] !== '${{ matrix.os }}') {
    errors.push('verify job runs-on must be "${{ matrix.os }}"')
  }

  const strategy = verifyJob.strategy
  if (!isPlainObject(strategy) || strategy['fail-fast'] !== false) {
    errors.push('verify.strategy.fail-fast must be false')
  }
  const osList = strategy?.matrix?.os
  if (!Array.isArray(osList)) {
    errors.push('verify.strategy.matrix.os must be an array')
  } else {
    const sorted = [...osList].sort()
    const exactMatch =
      sorted.length === REQUIRED_OS_LIST.length &&
      sorted.every((item, idx) => item === REQUIRED_OS_LIST[idx])
    if (!exactMatch) {
      errors.push(
        `verify.strategy.matrix.os must be exactly [${REQUIRED_OS_LIST.join(', ')}], got [${osList.join(', ')}]`
      )
    }
  }

  const steps = Array.isArray(verifyJob.steps) ? verifyJob.steps : []
  const checkoutIdx = steps.findIndex(
    (s) => isPlainObject(s) && typeof s.uses === 'string' && s.uses.startsWith('actions/checkout@')
  )
  const setupNodeIdx = steps.findIndex(
    (s) => isPlainObject(s) && typeof s.uses === 'string' && s.uses.startsWith('actions/setup-node@')
  )
  const npmCiIdx = steps.findIndex(
    (s) => isPlainObject(s) && typeof s.run === 'string' && s.run.trim() === 'npm ci'
  )
  const linuxPlaywrightIdx = steps.findIndex(
    (s) =>
      isPlainObject(s) &&
      typeof s.run === 'string' &&
      s.run.trim() === 'npx playwright install --with-deps chromium' &&
      isLinuxOnlyCondition(s.if)
  )
  const otherPlaywrightIdx = steps.findIndex(
    (s) =>
      isPlainObject(s) &&
      typeof s.run === 'string' &&
      s.run.trim() === 'npx playwright install chromium' &&
      isNonLinuxCondition(s.if)
  )
  const verifySteps = steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) =>
        isPlainObject(step) &&
        typeof step.run === 'string' &&
        /\bnpm\s+run\s+verify\b/.test(step.run)
    )

  if (checkoutIdx === -1) {
    errors.push('verify job must include an actions/checkout step')
  } else if (steps[checkoutIdx].if) {
    errors.push('checkout step must be unconditional')
  }

  if (setupNodeIdx === -1) {
    errors.push('verify job must include an actions/setup-node step')
  } else {
    const setupNode = steps[setupNodeIdx]
    if (setupNode.if) errors.push('setup-node step must be unconditional')
    const nodeVersion = setupNode.with?.['node-version']
    if (nodeVersion !== 24 && nodeVersion !== '24') {
      errors.push(`setup-node must lock node-version to 24, got: ${String(nodeVersion)}`)
    }
    if (setupNode.with?.cache !== 'npm') {
      errors.push('setup-node must enable cache: npm')
    }
  }

  if (npmCiIdx === -1) {
    errors.push('verify job must run "npm ci"')
  } else if (steps[npmCiIdx].if) {
    errors.push('npm ci step must be unconditional')
  }

  if (linuxPlaywrightIdx === -1) {
    errors.push('verify job must install Playwright Chromium with --with-deps on Linux')
  }
  if (otherPlaywrightIdx === -1) {
    errors.push('verify job must install Playwright Chromium on macOS and Windows')
  }

  if (verifySteps.length !== 1) {
    errors.push(`verify job must have exactly 1 unified "npm run verify" step, found ${verifySteps.length}`)
  } else {
    const { step: verifyStep, index: verifyIdx } = verifySteps[0]
    if (verifyStep.if) {
      errors.push('npm run verify step must run unconditionally on all 3 platforms')
    }
    if (verifyStep.run.trim() !== 'npm run verify') {
      errors.push(`verify step must execute exact command "npm run verify", got: ${verifyStep.run.trim()}`)
    }
    const mergedEnv = {
      ...toStringEnvMap(workflow.env),
      ...toStringEnvMap(verifyJob.env),
      ...toStringEnvMap(verifyStep.env)
    }
    if (mergedEnv.CURATOR_HEADLESS !== '1') {
      errors.push('npm run verify step must set CURATOR_HEADLESS: "1"')
    }
    if (mergedEnv.CURATOR_ALLOW_CHROMIUM_FALLBACK !== '1') {
      errors.push('npm run verify step must set CURATOR_ALLOW_CHROMIUM_FALLBACK: "1"')
    }
    if (Object.hasOwn(mergedEnv, 'EGO_LITE_EXECUTABLE')) {
      errors.push('verify workflow must not set EGO_LITE_EXECUTABLE')
    }
    if (checkoutIdx >= 0 && setupNodeIdx >= 0 && checkoutIdx >= setupNodeIdx) {
      errors.push('actions/checkout must run before actions/setup-node')
    }
    if (setupNodeIdx >= 0 && npmCiIdx >= 0 && setupNodeIdx >= npmCiIdx) {
      errors.push('actions/setup-node must run before npm ci')
    }
    if (npmCiIdx >= 0 && linuxPlaywrightIdx >= 0 && npmCiIdx >= linuxPlaywrightIdx) {
      errors.push('npm ci must run before Linux Playwright Chromium install')
    }
    if (npmCiIdx >= 0 && otherPlaywrightIdx >= 0 && npmCiIdx >= otherPlaywrightIdx) {
      errors.push('npm ci must run before macOS/Windows Playwright Chromium install')
    }
    if (linuxPlaywrightIdx >= 0 && linuxPlaywrightIdx >= verifyIdx) {
      errors.push('Linux Playwright Chromium install must run before npm run verify')
    }
    if (otherPlaywrightIdx >= 0 && otherPlaywrightIdx >= verifyIdx) {
      errors.push('macOS/Windows Playwright Chromium install must run before npm run verify')
    }
  }

  return { ok: errors.length === 0, errors, workflow }
}

function readRealWorkflowText() {
  return readFileSync(WORKFLOW_PATH, 'utf8')
}

function assertRejectedBy(yamlText, expectedPattern, label) {
  const res = validateVerifyWorkflowYaml(yamlText)
  assert.equal(res.ok, false, `Expected failure for: ${label}`)
  assert.equal(
    res.errors.some((e) => e.startsWith('yaml-parse-')),
    false,
    `Expected valid YAML rejected semantically for "${label}", got: ${res.errors.join('; ')}`
  )
  assert.ok(
    res.errors.some((e) => expectedPattern.test(e)),
    `Expected error matching ${expectedPattern} for "${label}", got: ${res.errors.join('; ')}`
  )
}

test('.github/workflows/verify.yml passes full 3-OS CI workflow contract', () => {
  const raw = readRealWorkflowText()
  assert.equal(raw.includes('\r'), false, '.github/workflows/verify.yml must use pure LF line endings')
  assert.match(raw, /#\s*.*Ego Lite/i, 'workflow must document why CI enables Chromium fallback')

  const result = validateVerifyWorkflowYaml(raw)
  assert.equal(result.ok, true, `Workflow validation failed:\n${result.errors.join('\n')}`)
})

test('validator rejects malformed YAML and duplicate keys', () => {
  const syntaxBroken = 'name: Verify\non:\n  push: [main\n'
  const syntaxRes = validateVerifyWorkflowYaml(syntaxBroken)
  assert.equal(syntaxRes.ok, false)
  assert.ok(syntaxRes.errors.some((e) => e.includes('yaml-parse-error')))

  const base = readRealWorkflowText()
  const duplicateKey = `${base}\npermissions:\n  contents: read\n`
  const dupRes = validateVerifyWorkflowYaml(duplicateKey)
  assert.equal(dupRes.ok, false)
  assert.ok(dupRes.errors.some((e) => /duplicate|unique|yaml-parse-error/i.test(e)))
})

test('validator rejects missing OS, fail-fast: true, widened permissions, and unsafe concurrency', () => {
  const base = readRealWorkflowText()

  for (const missingOs of REQUIRED_OS_LIST) {
    const mutated = base.replace(new RegExp(`^\\s*-\\s*${missingOs}\\s*$`, 'm'), '')
    assertRejectedBy(mutated, /matrix\.os/, `missing ${missingOs}`)
  }

  assertRejectedBy(base.replace('fail-fast: false', 'fail-fast: true'), /fail-fast/, 'fail-fast true')
  assertRejectedBy(base.replace('contents: read', 'contents: write'), /permissions/, 'write permission')
  assertRejectedBy(
    base.replace('contents: read', 'contents: read\n  issues: read'),
    /permissions/,
    'extra permission scope'
  )
  assertRejectedBy(
    base.replace(/cancel-in-progress:.*/, 'cancel-in-progress: true'),
    /cancel-in-progress/,
    'unconditional cancel-in-progress'
  )
  assertRejectedBy(
    base.replace(/group:.*/, 'group: ${{ github.workflow }}'),
    /concurrency\.group/,
    'concurrency group missing ref'
  )
})

test('validator rejects wrong Node version, npm install, missing --with-deps, continue-on-error, missing fallback env, and error swallowing', () => {
  const base = readRealWorkflowText()

  assertRejectedBy(
    base.replace(/node-version:\s*['"]?24['"]?/, 'node-version: 22'),
    /node-version/,
    'node 22'
  )
  assertRejectedBy(base.replace('run: npm ci', 'run: npm install'), /npm ci/, 'npm install')
  assertRejectedBy(
    base.replace('npx playwright install --with-deps chromium', 'npx playwright install chromium'),
    /--with-deps/,
    'Linux missing --with-deps'
  )
  assertRejectedBy(
    base.replace("if: runner.os != 'Linux'", "if: runner.os == 'macOS'"),
    /macOS and Windows/,
    'Playwright install omitting Windows'
  )
  assertRejectedBy(
    base.replace(/^\s*CURATOR_ALLOW_CHROMIUM_FALLBACK:.*$/m, ''),
    /CURATOR_ALLOW_CHROMIUM_FALLBACK/,
    'missing CURATOR_ALLOW_CHROMIUM_FALLBACK'
  )
  assertRejectedBy(
    base.replace("CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'", "CURATOR_ALLOW_CHROMIUM_FALLBACK: '0'"),
    /CURATOR_ALLOW_CHROMIUM_FALLBACK/,
    'CURATOR_ALLOW_CHROMIUM_FALLBACK=0'
  )
  assertRejectedBy(
    base.replace(/^\s*CURATOR_HEADLESS:.*$/m, ''),
    /CURATOR_HEADLESS/,
    'missing CURATOR_HEADLESS'
  )
  assertRejectedBy(
    base.replace('run: npm run verify', 'continue-on-error: true\n        run: npm run verify'),
    /continue-on-error/,
    'step continue-on-error: true'
  )
  assertRejectedBy(
    base.replace('run: npm run verify', 'continue-on-error: ${{ true }}\n        run: npm run verify'),
    /continue-on-error/,
    'step continue-on-error expression'
  )
  assertRejectedBy(
    base.replace('runs-on: ${{ matrix.os }}', 'runs-on: ${{ matrix.os }}\n    continue-on-error: true'),
    /continue-on-error/,
    'job continue-on-error: true'
  )
  assertRejectedBy(
    base.replace('run: npm run verify', 'run: npm run verify || true'),
    /error-swallowing/,
    'verify || true'
  )
  assertRejectedBy(
    base.replace('run: npm run verify', 'run: npm run verify; true'),
    /error-swallowing/,
    'verify; true'
  )
  assertRejectedBy(
    base.replace(
      'run: npx playwright install --with-deps chromium',
      'run: npx playwright install --with-deps chromium || true'
    ),
    /error-swallowing/,
    'playwright install || true'
  )
  assertRejectedBy(
    base.replace('run: npm run verify', "if: runner.os == 'Linux'\n        run: npm run verify"),
    /unconditionally/,
    'conditional verify step'
  )
  assertRejectedBy(base.replace('- main', '- develop'), /push\.branches/, 'push missing main')
  assertRejectedBy(base.replace(/^\s*pull_request:.*$/m, ''), /pull_request/, 'missing pull_request')
  assertRejectedBy(
    base.replace(
      "CURATOR_HEADLESS: '1'",
      "CURATOR_HEADLESS: '1'\n          EGO_LITE_EXECUTABLE: '/usr/bin/ego-lite'"
    ),
    /EGO_LITE_EXECUTABLE/,
    'EGO_LITE_EXECUTABLE set in CI'
  )
  assertRejectedBy(
    base
      .replace('run: npm ci', '__SWAP_CI_VERIFY__')
      .replace('run: npm run verify', 'run: npm ci')
      .replace('__SWAP_CI_VERIFY__', 'run: npm run verify'),
    /must run before/,
    'wrong step order'
  )
})
