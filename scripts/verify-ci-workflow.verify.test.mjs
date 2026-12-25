import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseDocument, stringify, visit } from 'yaml'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'verify.yml')
const REQUIRED_OS_LIST = ['macos-latest', 'ubuntu-latest', 'windows-latest']
const MIN_TIMEOUT_MINUTES = 15
const MAX_TIMEOUT_MINUTES = 120

const PUSH_FORBIDDEN_FILTERS = ['paths', 'paths-ignore', 'branches-ignore', 'tags', 'tags-ignore']
const PR_FORBIDDEN_FILTERS = ['types', 'paths', 'paths-ignore', 'branches', 'branches-ignore']

const RUNS_ON_MATRIX_OS_PATTERN = /^\$\{\{\s*matrix\.os\s*\}\}$/
const ALLOWED_CANCEL_IN_PROGRESS_PATTERN =
  /^\$\{\{\s*github\.event_name\s*==\s*(['"])pull_request\1\s*\}\}$/
const ALLOWED_CONCURRENCY_GROUP_PATTERNS = [
  /^\$\{\{\s*github\.workflow\s*\}\}[-/:_]\$\{\{\s*github\.event\.pull_request\.number\s*\|\|\s*(?:github\.run_id|github\.ref)\s*\}\}$/,
  /^\$\{\{\s*github\.workflow\s*\}\}[-/:_]\$\{\{\s*github\.event_name\s*==\s*(['"])pull_request\1\s*&&\s*(?:github\.event\.pull_request\.number|github\.ref)\s*\|\|\s*github\.run_id\s*\}\}$/,
  /^\$\{\{\s*github\.workflow\s*\}\}[-/:_]\$\{\{\s*github\.ref\s*\}\}$/
]

const ERROR_SWALLOW_PATTERNS = [
  /\|\|\s*true\b/i,
  /\|\|\s*:(?:\s|$)/,
  /;\s*true\b/i,
  /\bset\s+\+e\b/i,
  /\bexit\s+0\b/i,
  /\$ErrorActionPreference\s*=\s*['"]?SilentlyContinue['"]?/i
]

function hasOwnField(obj, key) {
  return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key))
}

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
    cond === "runner.os == 'Windows' || runner.os == 'macOS'" ||
    cond === 'runner.os == "macOS" || runner.os == "Windows"' ||
    cond === 'runner.os == "Windows" || runner.os == "macOS"'
  )
}

function isForbiddenContinueOnError(node) {
  if (!hasOwnField(node, 'continue-on-error')) return false
  return node['continue-on-error'] !== false
}

function toStringEnvMap(envObj) {
  const result = {}
  if (!isPlainObject(envObj)) return result
  for (const [key, value] of Object.entries(envObj)) {
    result[key] = value === null || value === undefined ? '' : String(value)
  }
  return result
}

function validateNoDefaultsShellOverride(container, scopeLabel, errors) {
  if (!hasOwnField(container, 'defaults')) return
  const defaults = container.defaults
  if (!isPlainObject(defaults)) {
    errors.push(`${scopeLabel}.defaults must be a mapping when present`)
    return
  }
  if (!hasOwnField(defaults, 'run')) return
  if (!isPlainObject(defaults.run)) {
    errors.push(`${scopeLabel}.defaults.run must be a mapping when present`)
    return
  }
  if (hasOwnField(defaults.run, 'shell')) {
    errors.push(`${scopeLabel}.defaults.run.shell must not override default shell`)
  }
}

function validateTriggers(triggers, errors) {
  if (!isPlainObject(triggers)) {
    errors.push('workflow.on must be a mapping with push, pull_request, and workflow_dispatch triggers')
    return
  }

  const push = triggers.push
  if (!isPlainObject(push)) {
    errors.push('workflow.on.push must be a mapping scoped to branches: [main]')
  } else {
    if (!Array.isArray(push.branches) || push.branches.length !== 1 || push.branches[0] !== 'main') {
      errors.push('workflow.on.push.branches must be exactly ["main"]')
    }
    for (const key of Object.keys(push).filter((k) => k !== 'branches')) {
      const kind = PUSH_FORBIDDEN_FILTERS.includes(key) ? 'forbidden filter' : 'unexpected key'
      errors.push(`workflow.on.push must not define ${kind} "${key}"`)
    }
  }

  if (!hasOwnField(triggers, 'pull_request')) {
    errors.push('workflow.on must include pull_request trigger')
  } else if (triggers.pull_request !== null && !isPlainObject(triggers.pull_request)) {
    errors.push('workflow.on.pull_request must be empty or an unfiltered mapping')
  } else if (isPlainObject(triggers.pull_request)) {
    for (const key of Object.keys(triggers.pull_request)) {
      const kind = PR_FORBIDDEN_FILTERS.includes(key) ? 'forbidden filter' : 'unexpected key'
      errors.push(`workflow.on.pull_request must not define ${kind} "${key}"`)
    }
  }

  if (!hasOwnField(triggers, 'workflow_dispatch')) {
    errors.push('workflow.on must include workflow_dispatch trigger')
  } else if (triggers.workflow_dispatch !== null && !isPlainObject(triggers.workflow_dispatch)) {
    errors.push('workflow.on.workflow_dispatch must be empty or a mapping')
  }
}

function validateConcurrency(concurrency, errors) {
  if (!isPlainObject(concurrency)) {
    errors.push('workflow.concurrency must be configured')
    return
  }

  const group = concurrency.group
  if (typeof group !== 'string' || !ALLOWED_CONCURRENCY_GROUP_PATTERNS.some((pattern) => pattern.test(group.trim()))) {
    errors.push(
      `workflow.concurrency.group must use GitHub Actions expressions scoped by github.workflow and stable per-PR / isolated across PRs, got: ${String(group)}`
    )
  }

  const cancel = concurrency['cancel-in-progress']
  if (typeof cancel !== 'string' || !ALLOWED_CANCEL_IN_PROGRESS_PATTERN.test(cancel.trim())) {
    errors.push(
      `workflow.concurrency.cancel-in-progress must strictly cancel only pull_request runs via "\${{ github.event_name == 'pull_request' }}", got: ${String(cancel)}`
    )
  }
}

function validateCiBrowserExceptionComment(yamlText) {
  const errors = []
  const doc = parseDocument(yamlText, { uniqueKeys: true, strict: true })
  for (const err of doc.errors) errors.push(`yaml-parse-error: ${err.message}`)
  if (errors.length > 0) return { ok: false, errors }

  const rawComments = []
  const collectComment = (text) => {
    if (typeof text === 'string' && text.length > 0) rawComments.push(text)
  }
  collectComment(doc.commentBefore)
  collectComment(doc.comment)
  visit(doc, (_key, node) => {
    if (node && typeof node === 'object') {
      collectComment(node.commentBefore)
      collectComment(node.comment)
    }
  })

  const singleLineComments = []
  for (const rawComment of rawComments) {
    if (rawComment.includes('\n')) {
      errors.push('workflow comments must stay single-line (<= 1 consecutive comment line)')
    } else {
      singleLineComments.push(rawComment.trim())
    }
  }

  const hasValidExceptionComment = singleLineComments.some((comment) => {
    const citesInstallRef = /ego-browser\/references\/install\.md/i.test(comment)
    const namesEgoLite = /\bego\s*lite\b/i.test(comment)
    const citesInstallLimitation = /(?:install|安装)/i.test(comment)
    const citesOnboardingLimitation = /(?:onboarding|首次引导)/i.test(comment)
    const citesChromiumFallback = /chromium/i.test(comment) && /(?:fallback|回退)/i.test(comment)
    const citesCiOnly =
      /(?:ci-only|only\s+in\s+ci|仅限?\s*ci)/i.test(comment) &&
      /(?:never\s+(?:set\s+)?locally|do\s+not\s+set\s+locally|本机绝不设置|本地绝不设置)/i.test(comment)
    return (
      citesInstallRef &&
      namesEgoLite &&
      citesInstallLimitation &&
      citesOnboardingLimitation &&
      citesChromiumFallback &&
      citesCiOnly
    )
  })

  if (!hasValidExceptionComment) {
    errors.push(
      'workflow must include a 1-line comment citing ego-browser/references/install.md, Ego Lite install/onboarding limitation, CI-only Playwright Chromium fallback, and never-set-locally rule'
    )
  }

  return { ok: errors.length === 0, errors }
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

  validateTriggers(workflow.on, errors)

  // Minimal permissions: contents: read only.
  if (
    !isPlainObject(workflow.permissions) ||
    Object.keys(workflow.permissions).length !== 1 ||
    workflow.permissions.contents !== 'read'
  ) {
    errors.push('workflow.permissions must be minimal: { contents: read }')
  }

  validateConcurrency(workflow.concurrency, errors)
  validateNoDefaultsShellOverride(workflow, 'workflow', errors)

  // Jobs & global continue-on-error / shell / error-swallowing guards.
  if (!isPlainObject(workflow.jobs) || Object.keys(workflow.jobs).length === 0) {
    errors.push('workflow.jobs must define at least the verify job')
    return { ok: false, errors, workflow }
  }

  for (const [jobId, job] of Object.entries(workflow.jobs)) {
    if (!isPlainObject(job)) {
      errors.push(`job "${jobId}" must be a mapping`)
      continue
    }
    if (isForbiddenContinueOnError(job)) {
      errors.push(`job "${jobId}" must not set continue-on-error`)
    }
    if (
      hasOwnField(job, 'permissions') &&
      (!isPlainObject(job.permissions) ||
        Object.keys(job.permissions).length !== 1 ||
        job.permissions.contents !== 'read')
    ) {
      errors.push(`job "${jobId}" must not widen permissions beyond { contents: read }`)
    }
    if (hasOwnField(job, 'concurrency')) {
      errors.push(`job "${jobId}" must not override workflow-level concurrency`)
    }
    validateNoDefaultsShellOverride(job, `jobs.${jobId}`, errors)

    if (Array.isArray(job.steps)) {
      for (let i = 0; i < job.steps.length; i += 1) {
        const step = job.steps[i]
        if (!isPlainObject(step)) {
          errors.push(`job "${jobId}" step #${i + 1} must be a mapping`)
          continue
        }
        if (isForbiddenContinueOnError(step)) {
          errors.push(`job "${jobId}" step #${i + 1} must not set continue-on-error`)
        }
        if (hasOwnField(step, 'shell')) {
          errors.push(`job "${jobId}" step #${i + 1} must not override default shell`)
        }
        if (typeof step.run === 'string') {
          for (const pattern of ERROR_SWALLOW_PATTERNS) {
            if (pattern.test(step.run)) {
              errors.push(
                `job "${jobId}" step #${i + 1} contains forbidden error-swallowing pattern: ${step.run.trim()}`
              )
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

  if (hasOwnField(verifyJob, 'if')) {
    errors.push('verify job must run unconditionally without job-level if field')
  }
  if (typeof verifyJob['runs-on'] !== 'string' || !RUNS_ON_MATRIX_OS_PATTERN.test(verifyJob['runs-on'].trim())) {
    errors.push('verify job runs-on must be "${{ matrix.os }}"')
  }

  const timeoutMinutes = verifyJob['timeout-minutes']
  if (
    typeof timeoutMinutes !== 'number' ||
    !Number.isInteger(timeoutMinutes) ||
    timeoutMinutes < MIN_TIMEOUT_MINUTES ||
    timeoutMinutes > MAX_TIMEOUT_MINUTES
  ) {
    errors.push(
      `verify job timeout-minutes must be an integer between ${MIN_TIMEOUT_MINUTES} and ${MAX_TIMEOUT_MINUTES}, got: ${String(timeoutMinutes)}`
    )
  }

  const strategy = verifyJob.strategy
  if (!isPlainObject(strategy) || strategy['fail-fast'] !== false) {
    errors.push('verify.strategy.fail-fast must be false')
  }

  const matrix = strategy?.matrix
  if (!isPlainObject(matrix)) {
    errors.push('verify.strategy.matrix must be a mapping with only "os"')
  } else {
    if (hasOwnField(matrix, 'exclude')) {
      errors.push('verify.strategy.matrix must not define "exclude"')
    }
    const unexpectedMatrixKeys = Object.keys(matrix).filter((key) => key !== 'os' && key !== 'exclude')
    if (unexpectedMatrixKeys.length > 0) {
      errors.push(
        `verify.strategy.matrix must only define "os", found unexpected keys: ${unexpectedMatrixKeys.join(', ')}`
      )
    }
    const osList = matrix.os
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
  } else if (hasOwnField(steps[checkoutIdx], 'if')) {
    errors.push('checkout step must run unconditionally without if field')
  }
  for (const step of steps) {
    if (!isPlainObject(step) || typeof step.uses !== 'string' || !step.uses.startsWith('actions/checkout@')) continue
    const fetchDepth = step.with?.['fetch-depth']
    if (fetchDepth !== 0 && fetchDepth !== '0') {
      errors.push(`actions/checkout must fetch full history with fetch-depth: 0, got: ${String(fetchDepth)}`)
    }
  }

  if (setupNodeIdx === -1) {
    errors.push('verify job must include an actions/setup-node step')
  } else {
    const setupNode = steps[setupNodeIdx]
    if (hasOwnField(setupNode, 'if')) {
      errors.push('setup-node step must run unconditionally without if field')
    }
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
  } else if (hasOwnField(steps[npmCiIdx], 'if')) {
    errors.push('npm ci step must run unconditionally without if field')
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
    if (hasOwnField(verifyStep, 'if')) {
      errors.push('npm run verify step must run unconditionally without if field on all 3 platforms')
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
    if (hasOwnField(mergedEnv, 'EGO_LITE_EXECUTABLE')) {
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

function parseWorkflowBase() {
  const doc = parseDocument(readRealWorkflowText(), { uniqueKeys: true, strict: true })
  assert.equal(doc.errors.length, 0, `Base workflow has YAML errors: ${doc.errors.map((e) => e.message).join('; ')}`)
  assert.equal(
    doc.warnings.length,
    0,
    `Base workflow has YAML warnings: ${doc.warnings.map((w) => w.message).join('; ')}`
  )
  return doc.toJS()
}

function findStepEntry(workflow, predicate, label) {
  const steps = workflow?.jobs?.verify?.steps
  assert.ok(Array.isArray(steps), `Expected verify.steps array while locating ${label}`)
  const index = steps.findIndex((step) => isPlainObject(step) && predicate(step))
  assert.notEqual(index, -1, `Expected to locate step "${label}" in parsed base workflow`)
  return { step: steps[index], index }
}

function deleteEnvEverywhere(workflow, verifyStep, key) {
  if (isPlainObject(workflow.env)) delete workflow.env[key]
  if (isPlainObject(workflow.jobs?.verify?.env)) delete workflow.jobs.verify.env[key]
  if (isPlainObject(verifyStep.env)) delete verifyStep.env[key]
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

function assertMutatedRejectedBy(baseObj, mutator, expectedPattern, label) {
  const mutated = structuredClone(baseObj)
  mutator(mutated)
  assert.notDeepEqual(mutated, baseObj, `Mutation "${label}" did not change workflow structure`)
  assertRejectedBy(stringify(mutated), expectedPattern, label)
}

test('.github/workflows/verify.yml passes full 3-OS CI workflow contract and exception rationale', () => {
  const raw = readRealWorkflowText()
  assert.equal(raw.includes('\r'), false, '.github/workflows/verify.yml must use pure LF line endings')

  const commentResult = validateCiBrowserExceptionComment(raw)
  assert.equal(
    commentResult.ok,
    true,
    `CI browser exception comment validation failed:\n${commentResult.errors.join('\n')}`
  )

  const result = validateVerifyWorkflowYaml(raw)
  assert.equal(result.ok, true, `Workflow validation failed:\n${result.errors.join('\n')}`)
})

test('validator accepts equivalent compliant YAML formatting variants', () => {
  const baseObj = parseWorkflowBase()
  const roundTripped = validateVerifyWorkflowYaml(stringify(baseObj))
  assert.equal(roundTripped.ok, true, `Round-tripped YAML failed:\n${roundTripped.errors.join('\n')}`)

  const inlineQuotedVariant = [
    'name: Verify',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    '  workflow_dispatch:',
    'permissions:',
    '  contents: read',
    'concurrency:',
    '  group: "${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}"',
    '  cancel-in-progress: "${{ github.event_name == \'pull_request\' }}"',
    'jobs:',
    '  verify:',
    '    runs-on: ${{ matrix.os }}',
    '    timeout-minutes: 45',
    '    strategy:',
    '      fail-fast: false',
    '      matrix:',
    '        os: [ubuntu-latest, macos-latest, windows-latest]',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '        with:',
    "          fetch-depth: '0'",
    '      - uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '24'",
    '          cache: "npm"',
    "      - run: 'npm ci'",
    '      - if: runner.os == "Linux"',
    "        run: 'npx playwright install --with-deps chromium'",
    '      - if: runner.os == "macOS" || runner.os == "Windows"',
    '        run: "npx playwright install chromium"',
    "      - run: 'npm run verify'",
    '        env:',
    '          CURATOR_HEADLESS: "1"',
    '          CURATOR_ALLOW_CHROMIUM_FALLBACK: "1"',
    ''
  ].join('\n')
  const inlineRes = validateVerifyWorkflowYaml(inlineQuotedVariant)
  assert.equal(inlineRes.ok, true, `Equivalent inline/quoted YAML failed:\n${inlineRes.errors.join('\n')}`)

  const refGroupVariant = structuredClone(baseObj)
  refGroupVariant.concurrency.group = '${{ github.workflow }}-${{ github.ref }}'
  const refGroupRes = validateVerifyWorkflowYaml(stringify(refGroupVariant))
  assert.equal(refGroupRes.ok, true, `Equivalent ref concurrency.group failed:\n${refGroupRes.errors.join('\n')}`)
})

test('validator rejects malformed YAML and duplicate keys', () => {
  const syntaxBroken = 'name: Verify\non:\n  push: [main\n'
  const syntaxRes = validateVerifyWorkflowYaml(syntaxBroken)
  assert.equal(syntaxRes.ok, false)
  assert.ok(syntaxRes.errors.some((e) => e.includes('yaml-parse-error')))

  const baseObj = parseWorkflowBase()
  const duplicateKey = `${stringify(baseObj).trimEnd()}\npermissions:\n  contents: read\n`
  const dupRes = validateVerifyWorkflowYaml(duplicateKey)
  assert.equal(dupRes.ok, false)
  assert.ok(dupRes.errors.some((e) => /duplicate|unique|yaml-parse-error/i.test(e)))
})

test('validator rejects matrix exclusions, missing OS, bad timeout, widened permissions, filtered triggers, and unsafe concurrency', () => {
  const baseObj = parseWorkflowBase()

  for (const missingOs of REQUIRED_OS_LIST) {
    assertMutatedRejectedBy(
      baseObj,
      (wf) => {
        wf.jobs.verify.strategy.matrix.os = wf.jobs.verify.strategy.matrix.os.filter((os) => os !== missingOs)
      },
      /matrix\.os/,
      `missing ${missingOs}`
    )
    assertMutatedRejectedBy(
      baseObj,
      (wf) => {
        wf.jobs.verify.strategy.matrix.exclude = [{ os: missingOs }]
      },
      /matrix.*exclude/,
      `matrix.exclude ${missingOs}`
    )
  }

  const cases = [
    ['duplicate OS in matrix', (wf) => { wf.jobs.verify.strategy.matrix.os = ['ubuntu-latest', 'ubuntu-latest', 'macos-latest'] }, /matrix\.os/],
    ['unexpected matrix.include key', (wf) => { wf.jobs.verify.strategy.matrix.include = [{ os: 'ubuntu-22.04' }] }, /only define "os"/],
    ['empty extra matrix axis', (wf) => { wf.jobs.verify.strategy.matrix.node = [] }, /only define "os"/],
    ['fail-fast true', (wf) => { wf.jobs.verify.strategy['fail-fast'] = true }, /fail-fast/],
    ['missing timeout-minutes', (wf) => { delete wf.jobs.verify['timeout-minutes'] }, /timeout-minutes/],
    ['timeout-minutes too small (1)', (wf) => { wf.jobs.verify['timeout-minutes'] = 1 }, /timeout-minutes/],
    ['timeout-minutes too large (240)', (wf) => { wf.jobs.verify['timeout-minutes'] = 240 }, /timeout-minutes/],
    ['write permission', (wf) => { wf.permissions.contents = 'write' }, /permissions/],
    ['extra permission scope', (wf) => { wf.permissions.issues = 'read' }, /permissions/],
    ['push missing main', (wf) => { wf.on.push.branches = ['develop'] }, /push\.branches/],
    ['push paths filter', (wf) => { wf.on.push.paths = ['README.md'] }, /on\.push.*paths/],
    ['push paths-ignore filter', (wf) => { wf.on.push['paths-ignore'] = ['docs/**'] }, /on\.push.*paths-ignore/],
    ['push branches-ignore filter', (wf) => { wf.on.push['branches-ignore'] = ['main'] }, /on\.push.*branches-ignore/],
    ['push tags filter', (wf) => { wf.on.push.tags = ['v*'] }, /on\.push.*tags/],
    ['missing pull_request', (wf) => { delete wf.on.pull_request }, /pull_request/],
    ['pull_request narrowed to closed type', (wf) => { wf.on.pull_request = { types: ['closed'] } }, /pull_request.*types/],
    ['pull_request paths filter', (wf) => { wf.on.pull_request = { paths: ['src/**'] } }, /pull_request.*paths/],
    ['pull_request paths-ignore filter', (wf) => { wf.on.pull_request = { 'paths-ignore': ['docs/**'] } }, /pull_request.*paths-ignore/],
    ['pull_request branches-ignore filter', (wf) => { wf.on.pull_request = { 'branches-ignore': ['release/*'] } }, /pull_request.*branches-ignore/],
    ['missing workflow_dispatch', (wf) => { delete wf.on.workflow_dispatch }, /workflow_dispatch/],
    ['unconditional cancel-in-progress: true', (wf) => { wf.concurrency['cancel-in-progress'] = true }, /cancel-in-progress/],
    ['disabled cancel-in-progress: false', (wf) => { wf.concurrency['cancel-in-progress'] = false }, /cancel-in-progress/],
    ['cancel-in-progress missing expression wrapper', (wf) => { wf.concurrency['cancel-in-progress'] = "github.event_name == 'pull_request'" }, /cancel-in-progress/],
    ['cancel-in-progress non-PR condition', (wf) => { wf.concurrency['cancel-in-progress'] = "${{ github.ref != 'refs/heads/main' }}" }, /cancel-in-progress/],
    ['literal concurrency.group without expressions', (wf) => { wf.concurrency.group = 'github.workflow-github.ref' }, /concurrency\.group/],
    ['concurrency.group missing PR isolation', (wf) => { wf.concurrency.group = '${{ github.workflow }}' }, /concurrency\.group/],
    ['concurrency.group appends run_id to PR', (wf) => { wf.concurrency.group = '${{ github.workflow }}-${{ github.ref }}-${{ github.run_id }}' }, /concurrency\.group/],
    ['concurrency.group mixes run_id with pull_request.number', (wf) => { wf.concurrency.group = '${{ github.workflow }}-${{ github.event.pull_request.number }}-${{ github.run_id }}' }, /concurrency\.group/],
    ['concurrency.group always unique per run_id', (wf) => { wf.concurrency.group = '${{ github.workflow }}-${{ github.run_id }}' }, /concurrency\.group/]
  ]
  for (const [label, mutate, pattern] of cases) {
    assertMutatedRejectedBy(baseObj, mutate, pattern, label)
  }
})

test('validator rejects boolean if: false, custom shell overrides, wrong Node/install/env, continue-on-error, error swallowing, and bad step order', () => {
  const baseObj = parseWorkflowBase()
  const isCheckout = (s) => typeof s.uses === 'string' && s.uses.startsWith('actions/checkout@')
  const isSetupNode = (s) => typeof s.uses === 'string' && s.uses.startsWith('actions/setup-node@')
  const isNpmCi = (s) => typeof s.run === 'string' && s.run.trim() === 'npm ci'
  const isLinuxPw = (s) => typeof s.run === 'string' && s.run.trim() === 'npx playwright install --with-deps chromium'
  const isOtherPw = (s) => typeof s.run === 'string' && s.run.trim() === 'npx playwright install chromium'
  const isVerify = (s) => typeof s.run === 'string' && s.run.trim() === 'npm run verify'

  const cases = [
    ['verify job if: false', (wf) => { wf.jobs.verify.if = false }, /verify job.*if/],
    ['checkout step if: false', (wf) => { findStepEntry(wf, isCheckout, 'checkout').step.if = false }, /checkout step.*if/],
    ['checkout without with', (wf) => { delete findStepEntry(wf, isCheckout, 'checkout').step.with }, /fetch-depth: 0, got: undefined/],
    ['checkout missing fetch-depth', (wf) => { findStepEntry(wf, isCheckout, 'checkout').step.with = { clean: true } }, /fetch-depth: 0, got: undefined/],
    ['checkout fetch-depth: 1', (wf) => { findStepEntry(wf, isCheckout, 'checkout').step.with = { 'fetch-depth': 1 } }, /fetch-depth: 0, got: 1/],
    ['checkout empty fetch-depth', (wf) => { findStepEntry(wf, isCheckout, 'checkout').step.with = { 'fetch-depth': null } }, /fetch-depth: 0, got: null/],
    ['second shallow checkout', (wf) => { wf.jobs.verify.steps.splice(1, 0, { uses: 'actions/checkout@v4' }) }, /fetch-depth: 0, got: undefined/],
    ['setup-node step if: false', (wf) => { findStepEntry(wf, isSetupNode, 'setup-node').step.if = false }, /setup-node step.*if/],
    ['npm ci step if: false', (wf) => { findStepEntry(wf, isNpmCi, 'npm ci').step.if = false }, /npm ci step.*if/],
    ['verify step if: false', (wf) => { findStepEntry(wf, isVerify, 'verify').step.if = false }, /npm run verify step.*if/],
    ['conditional verify step', (wf) => { findStepEntry(wf, isVerify, 'verify').step.if = "runner.os == 'Linux'" }, /npm run verify step.*if/],
    ['root defaults.run.shell override', (wf) => { wf.defaults = { run: { shell: 'bash -n {0}' } } }, /workflow\.defaults\.run\.shell/],
    ['job defaults.run.shell override', (wf) => { wf.jobs.verify.defaults = { run: { shell: 'bash -n {0}' } } }, /jobs\.verify\.defaults\.run\.shell/],
    ['verify step shell override', (wf) => { findStepEntry(wf, isVerify, 'verify').step.shell = 'bash -n {0}' }, /override default shell/],
    ['npm ci step shell override', (wf) => { findStepEntry(wf, isNpmCi, 'npm ci').step.shell = 'bash -n {0}' }, /override default shell/],
    ['linux playwright step shell override', (wf) => { findStepEntry(wf, isLinuxPw, 'linux playwright').step.shell = 'bash -n {0}' }, /override default shell/],
    ['non-linux playwright step shell override', (wf) => { findStepEntry(wf, isOtherPw, 'other playwright').step.shell = 'bash -n {0}' }, /override default shell/],
    ['node 22', (wf) => { findStepEntry(wf, isSetupNode, 'setup-node').step.with['node-version'] = 22 }, /node-version/],
    ['npm install', (wf) => { findStepEntry(wf, isNpmCi, 'npm ci').step.run = 'npm install' }, /npm ci/],
    ['Linux missing --with-deps', (wf) => { findStepEntry(wf, isLinuxPw, 'linux playwright').step.run = 'npx playwright install chromium' }, /--with-deps/],
    ['Playwright install omitting Windows', (wf) => { findStepEntry(wf, isOtherPw, 'other playwright').step.if = "runner.os == 'macOS'" }, /macOS and Windows/],
    [
      'missing CURATOR_ALLOW_CHROMIUM_FALLBACK',
      (wf) => { deleteEnvEverywhere(wf, findStepEntry(wf, isVerify, 'verify').step, 'CURATOR_ALLOW_CHROMIUM_FALLBACK') },
      /CURATOR_ALLOW_CHROMIUM_FALLBACK/
    ],
    [
      'CURATOR_ALLOW_CHROMIUM_FALLBACK=0',
      (wf) => {
        const { step } = findStepEntry(wf, isVerify, 'verify')
        deleteEnvEverywhere(wf, step, 'CURATOR_ALLOW_CHROMIUM_FALLBACK')
        step.env = { ...(step.env ?? {}), CURATOR_ALLOW_CHROMIUM_FALLBACK: '0' }
      },
      /CURATOR_ALLOW_CHROMIUM_FALLBACK/
    ],
    [
      'missing CURATOR_HEADLESS',
      (wf) => { deleteEnvEverywhere(wf, findStepEntry(wf, isVerify, 'verify').step, 'CURATOR_HEADLESS') },
      /CURATOR_HEADLESS/
    ],
    [
      'EGO_LITE_EXECUTABLE set in CI',
      (wf) => {
        const { step } = findStepEntry(wf, isVerify, 'verify')
        step.env = { ...(step.env ?? {}), EGO_LITE_EXECUTABLE: '/usr/bin/ego-lite' }
      },
      /EGO_LITE_EXECUTABLE/
    ],
    ['step continue-on-error: true', (wf) => { findStepEntry(wf, isVerify, 'verify').step['continue-on-error'] = true }, /continue-on-error/],
    ['step continue-on-error expression', (wf) => { findStepEntry(wf, isVerify, 'verify').step['continue-on-error'] = '${{ true }}' }, /continue-on-error/],
    ['job continue-on-error: true', (wf) => { wf.jobs.verify['continue-on-error'] = true }, /continue-on-error/],
    ['verify || true', (wf) => { findStepEntry(wf, isVerify, 'verify').step.run = 'npm run verify || true' }, /error-swallowing/],
    ['verify; true', (wf) => { findStepEntry(wf, isVerify, 'verify').step.run = 'npm run verify; true' }, /error-swallowing/],
    ['playwright install || true', (wf) => { findStepEntry(wf, isLinuxPw, 'linux playwright').step.run = 'npx playwright install --with-deps chromium || true' }, /error-swallowing/],
    [
      'wrong step order',
      (wf) => {
        const steps = wf.jobs.verify.steps
        const npmCiIdx = findStepEntry(wf, isNpmCi, 'npm ci').index
        const verifyIdx = findStepEntry(wf, isVerify, 'verify').index
        ;[steps[npmCiIdx], steps[verifyIdx]] = [steps[verifyIdx], steps[npmCiIdx]]
      },
      /must run before/
    ]
  ]
  for (const [label, mutate, pattern] of cases) {
    assertMutatedRejectedBy(baseObj, mutate, pattern, label)
  }
})

test('validator enforces single-line CI browser exception rationale comment', () => {
  const validComment =
    '# CI-only Playwright Chromium fallback (ego-browser/references/install.md): GitHub Actions runners lack Ego Lite and cannot run interactive install or GUI onboarding; never set locally.\nname: Verify\n'
  assert.equal(validateCiBrowserExceptionComment(validComment).ok, true)

  const invalidSamples = [
    ['missing comment', 'name: Verify\n'],
    ['bare Ego Lite mention', '# Ego Lite\nname: Verify\n'],
    [
      'missing install.md reference',
      '# CI-only Playwright Chromium fallback: GitHub Actions runners lack Ego Lite and cannot run interactive install or GUI onboarding; never set locally.\nname: Verify\n'
    ],
    [
      'missing onboarding limitation',
      '# CI-only Playwright Chromium fallback (ego-browser/references/install.md): GitHub Actions runners lack Ego Lite; never set locally.\nname: Verify\n'
    ],
    [
      'missing never-set-locally clause',
      '# CI-only Playwright Chromium fallback (ego-browser/references/install.md): GitHub Actions runners lack Ego Lite and cannot run interactive install or GUI onboarding.\nname: Verify\n'
    ],
    [
      'multi-line comment block',
      '# CI-only Playwright Chromium fallback (ego-browser/references/install.md): GitHub Actions runners lack Ego Lite and cannot run interactive install or GUI onboarding; never set locally.\n# Extra second line.\nname: Verify\n'
    ],
    [
      'fake comment inside YAML block scalar',
      'name: |\n  # CI-only Playwright Chromium fallback (ego-browser/references/install.md): GitHub Actions runners lack Ego Lite and cannot run interactive install or GUI onboarding; never set locally.\n'
    ]
  ]
  for (const [label, sample] of invalidSamples) {
    const res = validateCiBrowserExceptionComment(sample)
    assert.equal(res.ok, false, `Expected comment validation failure for: ${label}`)
  }
})
