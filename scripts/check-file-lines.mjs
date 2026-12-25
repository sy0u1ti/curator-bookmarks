import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const LINE_LIMIT = 1000
export const BUDGET_RELATIVE_PATH = 'scripts/file-line-budget.json'

const SCAN_ROOTS = ['src', 'scripts']
const ALLOWED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css'])
const SKIP_DIRS = new Set(['.cindy-worktrees', 'node_modules', 'dist', '.git', '.tmp-test'])
const EXCLUDED_BASENAME_RE = /\.(?:test|spec|fixture)\.[^/]+$/i
const UNSUPPORTED_EOL_RE = /\r(?!\n)|[\u2028\u2029]/

function compareCodePoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Builds a Git env stripped of inherited GIT_* vars and bounded by a ceiling dir. */
export function buildIsolatedGitEnv(rootDir, baseEnv = process.env) {
  const cleanEnv = {}
  for (const [key, value] of Object.entries(baseEnv ?? {})) {
    if (value === undefined || /^GIT_/i.test(key)) continue
    cleanEnv[key] = value
  }
  cleanEnv.GIT_CONFIG_NOSYSTEM = '1'
  cleanEnv.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null'
  cleanEnv.GIT_CEILING_DIRECTORIES = path.dirname(path.resolve(rootDir))
  cleanEnv.GIT_TERMINAL_PROMPT = '0'
  return cleanEnv
}

/** Counts logical lines across LF/CRLF and rejects lone CR or Unicode line separators. */
export function countSourceLines(content) {
  if (UNSUPPORTED_EOL_RE.test(content)) {
    throw new Error('不支持的行尾字符（检测到孤立 CR 或 U+2028/U+2029）')
  }
  if (content.length === 0) return 0
  const trimmed = content.endsWith('\r\n')
    ? content.slice(0, -2)
    : content.endsWith('\n')
      ? content.slice(0, -1)
      : content
  if (trimmed.length === 0) return 1
  return trimmed.split(/\r?\n/).length
}

function isWithinPhysicalRoot(physicalRoot, physicalCandidate) {
  const rel = path.relative(physicalRoot, physicalCandidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function tryLstat(targetPath) {
  try {
    return lstatSync(targetPath)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return null
    throw error
  }
}

function validatePhysicalRoot(resolvedRoot) {
  const rootStat = tryLstat(resolvedRoot)
  if (!rootStat) {
    return { error: `检查根目录不存在：${resolvedRoot}`, physicalRoot: null }
  }
  if (rootStat.isSymbolicLink()) {
    return { error: `检查根目录禁止为符号链接或目录联接：${resolvedRoot}`, physicalRoot: null }
  }
  if (!rootStat.isDirectory()) {
    return { error: `检查根目录不是目录：${resolvedRoot}`, physicalRoot: null }
  }
  return { error: null, physicalRoot: realpathSync.native(resolvedRoot) }
}

function assertSafePhysicalChain(physicalRoot, resolvedRoot, segments, label) {
  let current = resolvedRoot
  let finalStat = null
  let finalPhysical = physicalRoot
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index])
    const stat = tryLstat(current)
    if (!stat) {
      return { error: `路径不存在：${label}`, stat: null, physicalPath: null }
    }
    if (stat.isSymbolicLink()) {
      const partial = segments.slice(0, index + 1).join('/')
      return { error: `路径禁止经过符号链接或目录联接：${label}（${partial}）`, stat: null, physicalPath: null }
    }
    const physicalCurrent = realpathSync.native(current)
    if (!isWithinPhysicalRoot(physicalRoot, physicalCurrent)) {
      return { error: `物理路径越出根目录：${label}`, stat: null, physicalPath: null }
    }
    finalStat = stat
    finalPhysical = physicalCurrent
  }
  return { error: null, stat: finalStat, physicalPath: finalPhysical }
}

function validateNormalizedPosixPath(rawPath, resolvedRoot) {
  if (
    typeof rawPath !== 'string' ||
    rawPath.length === 0 ||
    rawPath.includes('\0') ||
    rawPath.includes('\\') ||
    rawPath.startsWith('/') ||
    rawPath.endsWith('/') ||
    rawPath.includes('//') ||
    /^[A-Za-z]:/.test(rawPath) ||
    path.isAbsolute(rawPath)
  ) {
    return null
  }
  const segments = rawPath.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return null
  }
  if (resolvedRoot) {
    const resolvedTarget = path.resolve(resolvedRoot, ...segments)
    const relative = path.relative(resolvedRoot, resolvedTarget)
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      return null
    }
  }
  return segments
}

export function isScopedSourceFile(posixRelPath) {
  const segments = validateNormalizedPosixPath(posixRelPath, null)
  if (!segments || segments.length < 2) return false
  if (!SCAN_ROOTS.includes(segments[0])) return false
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (SKIP_DIRS.has(segments[index].toLowerCase())) return false
  }
  if (segments[0].toLowerCase() === 'src' && segments[1].toLowerCase() === 'vendor') return false
  const basename = segments[segments.length - 1]
  const ext = path.posix.extname(basename).toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(ext)) return false
  if (EXCLUDED_BASENAME_RE.test(basename)) return false
  return true
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function findDuplicateJsonKeys(rawText) {
  const seen = new Set()
  const duplicates = []
  for (const match of rawText.matchAll(/"((?:\\.|[^"\\])*)"\s*:/g)) {
    const key = JSON.parse(`"${match[1]}"`)
    if (seen.has(key)) duplicates.push(key)
    else seen.add(key)
  }
  return duplicates
}

function parseAndValidateBudget(rawText, resolvedRoot, { requireExactLimit, sourceLabel }) {
  const errors = []
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { errors: [`${sourceLabel} JSON 解析失败：${detail}`], limit: null, budgets: null, validBudgets: new Map() }
  }

  if (!isPlainObject(parsed)) {
    return { errors: [`${sourceLabel} 顶层必须是 JSON 对象`], limit: null, budgets: null, validBudgets: new Map() }
  }

  for (const topKey of Object.keys(parsed)) {
    if (topKey !== 'limit' && topKey !== 'budgets') {
      errors.push(`${sourceLabel} 包含未知顶层字段：${topKey}`)
    }
  }

  const limitValid = Number.isInteger(parsed.limit) && parsed.limit > 0
  if (!limitValid) {
    errors.push(`${sourceLabel} 的 limit 必须是正整数，实际为：${String(parsed.limit)}`)
  } else if (requireExactLimit && parsed.limit !== LINE_LIMIT) {
    errors.push(`${sourceLabel} 的 limit 必须为 ${LINE_LIMIT}，实际为 ${parsed.limit}`)
  }

  if (!isPlainObject(parsed.budgets)) {
    errors.push(`${sourceLabel} 的 budgets 必须是对象`)
    return { errors, limit: limitValid ? parsed.limit : null, budgets: null, validBudgets: new Map() }
  }

  const allNumbers =
    typeof parsed.limit === 'number' &&
    Object.values(parsed.budgets).every((value) => typeof value === 'number')
  if (allNumbers) {
    for (const dupKey of findDuplicateJsonKeys(rawText)) {
      errors.push(`${sourceLabel} 存在重复 JSON 键：${dupKey}`)
    }
  }

  const minThreshold = requireExactLimit ? LINE_LIMIT : (limitValid ? parsed.limit : LINE_LIMIT)
  const validBudgets = new Map()
  const seenLowerPaths = new Set()

  for (const [filePath, budgetValue] of Object.entries(parsed.budgets)) {
    const segments = validateNormalizedPosixPath(filePath, resolvedRoot)
    if (!segments) {
      errors.push(`${sourceLabel} 包含非法或越界路径：${filePath}`)
      continue
    }
    if (!isScopedSourceFile(filePath)) {
      errors.push(`${sourceLabel} 包含不在检查范围内的条目：${filePath}`)
      continue
    }
    const lowerKey = filePath.toLowerCase()
    if (seenLowerPaths.has(lowerKey)) {
      errors.push(`${sourceLabel} 存在大小写冲突的重复路径：${filePath}`)
      continue
    }
    seenLowerPaths.add(lowerKey)

    if (!Number.isInteger(budgetValue) || budgetValue <= minThreshold) {
      errors.push(`${sourceLabel} 条目预算必须是大于 ${minThreshold} 的正整数：${filePath} = ${String(budgetValue)}`)
      continue
    }
    validBudgets.set(filePath, budgetValue)
  }

  return {
    errors,
    limit: limitValid ? parsed.limit : null,
    budgets: parsed.budgets,
    validBudgets
  }
}

function scanScopedSourceFiles(physicalRoot, resolvedRoot) {
  const results = new Map()
  const scanErrors = []

  function walk(dirPath, relPrefix) {
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
      compareCodePoints(a.name, b.name)
    )
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name.toLowerCase())) continue
      const posixRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (relPrefix.toLowerCase() === 'src' && entry.name.toLowerCase() === 'vendor') continue
      const fullPath = path.join(dirPath, entry.name)
      const stat = lstatSync(fullPath)
      if (stat.isSymbolicLink()) {
        if (!EXCLUDED_BASENAME_RE.test(entry.name)) {
          scanErrors.push(`检查范围内禁止符号链接或目录联接：${posixRel}`)
        }
        continue
      }
      const physicalEntry = realpathSync.native(fullPath)
      if (!isWithinPhysicalRoot(physicalRoot, physicalEntry)) {
        scanErrors.push(`物理路径越出根目录：${posixRel}`)
        continue
      }
      if (stat.isDirectory()) {
        walk(fullPath, posixRel)
      } else if (stat.isFile()) {
        if (!isScopedSourceFile(posixRel)) continue
        const content = readFileSync(fullPath, 'utf8')
        try {
          results.set(posixRel, countSourceLines(content))
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          scanErrors.push(`${posixRel}：${detail}`)
        }
      }
    }
  }

  for (const rootName of SCAN_ROOTS) {
    const scanRootPath = path.join(resolvedRoot, rootName)
    if (!tryLstat(scanRootPath)) continue
    const chain = assertSafePhysicalChain(physicalRoot, resolvedRoot, [rootName], rootName)
    if (chain.error) {
      scanErrors.push(chain.error)
      continue
    }
    if (!chain.stat.isDirectory()) {
      scanErrors.push(`扫描入口不是目录：${rootName}`)
      continue
    }
    walk(scanRootPath, rootName)
  }
  return { scanned: results, scanErrors }
}

function isSafeGitRef(ref) {
  return typeof ref === 'string' && ref.length > 0 && !ref.startsWith('-') && !/[\s:\0]/.test(ref)
}

function formatExecError(error) {
  const stderr = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr ?? '').trim() : ''
  return stderr || (error instanceof Error ? error.message : String(error))
}

function execGitIsolated(resolvedRoot, args, baseEnv) {
  return execFileSync('git', args, {
    cwd: resolvedRoot,
    env: buildIsolatedGitEnv(resolvedRoot, baseEnv),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false
  })
}

function isQuietGitMiss(error) {
  return Boolean(error) && typeof error === 'object' && error.status === 1 && error.stdout === '' && error.stderr === ''
}

/** Resolves a ref to a commit; only a ref that does not exist is missing, a damaged one is an error. */
function tryResolveGitCommit(resolvedRoot, refExpr, baseEnv) {
  const fail = (error) => ({ ok: false, missing: false, sha: null, error })
  let objectId
  try {
    objectId = execGitIsolated(resolvedRoot, ['rev-parse', '--verify', '--quiet', refExpr], baseEnv).trim()
  } catch (error) {
    if (isQuietGitMiss(error)) return { ok: false, missing: true, sha: null, error: null }
    return fail(formatExecError(error))
  }
  if (!objectId) return fail('git rev-parse 返回空结果')

  let sha
  try {
    sha = execGitIsolated(resolvedRoot, ['rev-parse', '--verify', '--quiet', `${objectId}^{commit}`], baseEnv).trim()
  } catch (error) {
    return fail(`引用存在，但指向的提交对象缺失或损坏（${objectId}）：${formatExecError(error)}`)
  }
  if (!sha) return fail(`引用存在，但未能解析为提交（${objectId}）`)
  return { ok: true, missing: false, sha, error: null }
}

function compareAgainstBaseBudget(current, base, baseLabel) {
  const errors = []
  if (current.limit !== null && base.limit !== null && current.limit > base.limit) {
    errors.push(`基准 ${baseLabel} 棘轮违例：禁止抬高 limit（${base.limit} -> ${current.limit}）`)
  }
  if (current.budgets && base.budgets) {
    for (const [filePath, currentBudget] of Object.entries(current.budgets)) {
      if (!Object.hasOwn(base.budgets, filePath)) {
        errors.push(`基准 ${baseLabel} 棘轮违例：禁止新增超限豁免条目 ${filePath}（${String(currentBudget)} 行）`)
      } else if (
        typeof currentBudget === 'number' &&
        typeof base.budgets[filePath] === 'number' &&
        currentBudget > base.budgets[filePath]
      ) {
        errors.push(`基准 ${baseLabel} 棘轮违例：禁止抬高条目预算 ${filePath}（${base.budgets[filePath]} -> ${currentBudget}）`)
      }
    }
  }
  return errors
}

function compareSingleBaseRef(resolvedRoot, current, baseRef, budgetPosixPath, baseEnv) {
  if (!isSafeGitRef(baseRef)) {
    return { errors: [`非法 --base-ref 参数：${String(baseRef)}`], comparedRefs: [] }
  }
  let rawText
  try {
    rawText = execGitIsolated(resolvedRoot, ['show', `${baseRef}:${budgetPosixPath}`], baseEnv)
  } catch (error) {
    return { errors: [`读取 --base-ref ${baseRef} 的基线文件失败：${formatExecError(error)}`], comparedRefs: [] }
  }
  const base = parseAndValidateBudget(rawText, resolvedRoot, {
    requireExactLimit: false,
    sourceLabel: `${baseRef}:${budgetPosixPath}`
  })
  return {
    errors: [...base.errors, ...compareAgainstBaseBudget(current, base, baseRef)],
    comparedRefs: [baseRef]
  }
}

function compareVerifyBaseHistory(physicalRoot, resolvedRoot, current, budgetPosixPath, baseEnv) {
  const errors = []
  let toplevel
  try {
    toplevel = execGitIsolated(resolvedRoot, ['rev-parse', '--show-toplevel'], baseEnv).trim()
  } catch (error) {
    const detail = formatExecError(error)
    return {
      errors: [
        `--verify-base 需要有效的 Git 仓库历史（${detail}）；请在 Git 仓库内执行或显式指定 --base-ref / CURATOR_FILE_LINE_BASE_REF`
      ],
      comparedRefs: [],
      notice: null
    }
  }

  if (realpathSync.native(toplevel) !== physicalRoot) {
    return { errors: [`--verify-base Git 顶层目录与检查根目录不一致：${toplevel}`], comparedRefs: [], notice: null }
  }

  let shallowFlag
  try {
    shallowFlag = execGitIsolated(resolvedRoot, ['rev-parse', '--is-shallow-repository'], baseEnv).trim()
  } catch (error) {
    return {
      errors: [`--verify-base 检查浅克隆状态失败：${formatExecError(error)}`],
      comparedRefs: [],
      notice: null
    }
  }
  if (shallowFlag !== 'false') {
    return {
      errors: [
        '--verify-base 检测到浅克隆仓库（shallow repository），缺少完整历史无法校验基线是否涨行；请拉取完整历史（如 fetch-depth: 0 / git fetch --unshallow）或显式指定 --base-ref / CURATOR_FILE_LINE_BASE_REF'
      ],
      comparedRefs: [],
      notice: null
    }
  }

  const head = tryResolveGitCommit(resolvedRoot, 'HEAD', baseEnv)
  if (!head.ok) {
    const detail = head.missing ? '当前仓库尚无任何提交（HEAD 未指向提交）' : head.error
    return {
      errors: [`--verify-base 解析 HEAD 失败：${detail}；请补齐提交历史或显式指定 --base-ref / CURATOR_FILE_LINE_BASE_REF`],
      comparedRefs: [],
      notice: null
    }
  }

  const candidates = []
  const seenShas = new Set()
  const addCandidate = (label, sha) => {
    if (!sha || seenShas.has(sha)) return
    seenShas.add(sha)
    candidates.push({ label, sha })
  }

  addCandidate('HEAD', head.sha)

  const githubBaseRef = typeof baseEnv?.GITHUB_BASE_REF === 'string' ? baseEnv.GITHUB_BASE_REF.trim() : ''
  const targetBaseRefs = []
  if (githubBaseRef) {
    if (!isSafeGitRef(githubBaseRef)) {
      return { errors: [`非法 GITHUB_BASE_REF 参数：${githubBaseRef}`], comparedRefs: [], notice: null }
    }
    for (const refName of [`origin/${githubBaseRef}`, `refs/remotes/origin/${githubBaseRef}`, githubBaseRef]) {
      const probed = tryResolveGitCommit(resolvedRoot, refName, baseEnv)
      if (!probed.ok && !probed.missing) {
        return { errors: [`--verify-base 解析 ${refName} 失败：${probed.error}`], comparedRefs: [], notice: null }
      }
      if (probed.ok) {
        targetBaseRefs.push(refName)
        break
      }
    }
    if (targetBaseRefs.length === 0) {
      return { errors: [`--verify-base 无法解析 GITHUB_BASE_REF 基准分支：${githubBaseRef}`], comparedRefs: [], notice: null }
    }
  } else {
    for (const refName of ['main', 'origin/main']) {
      const probed = tryResolveGitCommit(resolvedRoot, refName, baseEnv)
      if (!probed.ok && !probed.missing) {
        return { errors: [`--verify-base 解析 ${refName} 失败：${probed.error}`], comparedRefs: [], notice: null }
      }
      if (probed.ok) targetBaseRefs.push(refName)
    }
  }

  let hasPriorCommit = false
  let needsParentFallback = targetBaseRefs.length === 0
  for (const targetBaseRef of targetBaseRefs) {
    let mergeBaseSha
    try {
      mergeBaseSha = execGitIsolated(resolvedRoot, ['merge-base', targetBaseRef, head.sha], baseEnv).trim()
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : null
      const detail = formatExecError(error) || '无共同祖先或历史损坏'
      return {
        errors: [
          `--verify-base 计算 merge-base(${targetBaseRef}, HEAD) 失败（exit=${String(status ?? 'unknown')}）：${detail}；请确认历史完整（fetch-depth: 0）或显式指定 --base-ref / CURATOR_FILE_LINE_BASE_REF`
        ],
        comparedRefs: [],
        notice: null
      }
    }
    if (!mergeBaseSha) {
      return {
        errors: [`--verify-base 计算 merge-base(${targetBaseRef}, HEAD) 返回空结果，无法校验历史基线`],
        comparedRefs: [],
        notice: null
      }
    }
    if (mergeBaseSha !== head.sha) {
      addCandidate(`merge-base(${targetBaseRef}, HEAD)`, mergeBaseSha)
      hasPriorCommit = true
    } else {
      needsParentFallback = true
    }
  }

  if (needsParentFallback) {
    const parent = tryResolveGitCommit(resolvedRoot, 'HEAD~1', baseEnv)
    if (!parent.ok && !parent.missing) {
      return { errors: [`--verify-base 解析 HEAD~1 失败：${parent.error}`], comparedRefs: [], notice: null }
    }
    if (parent.ok) {
      addCandidate('HEAD~1', parent.sha)
      hasPriorCommit = true
    }
  }

  if (!hasPriorCommit) {
    let parentTokens
    try {
      parentTokens = execGitIsolated(resolvedRoot, ['rev-list', '--parents', '-n', '1', head.sha], baseEnv)
        .trim()
        .split(/\s+/)
        .filter(Boolean)
    } catch (error) {
      return {
        errors: [`--verify-base 校验 HEAD 父提交历史失败：${formatExecError(error)}`],
        comparedRefs: [],
        notice: null
      }
    }
    if (parentTokens.length !== 1 || parentTokens[0] !== head.sha) {
      return {
        errors: [
          '--verify-base 无法获取早于 HEAD 的完整前序提交历史；请补齐完整历史（如 fetch-depth: 0）或显式指定 --base-ref / CURATOR_FILE_LINE_BASE_REF'
        ],
        comparedRefs: [],
        notice: null
      }
    }
  }

  const comparedRefs = []
  for (const { label, sha } of candidates) {
    let listed
    try {
      listed = execGitIsolated(resolvedRoot, ['ls-tree', '--name-only', sha, '--', budgetPosixPath], baseEnv).trim()
    } catch (error) {
      errors.push(`--verify-base 检查 ${label} 历史基线失败：${formatExecError(error)}`)
      continue
    }
    if (listed !== budgetPosixPath) continue
    let rawText
    try {
      rawText = execGitIsolated(resolvedRoot, ['show', `${sha}:${budgetPosixPath}`], baseEnv)
    } catch (error) {
      errors.push(`--verify-base 读取 ${label} 基线失败：${formatExecError(error)}`)
      continue
    }
    const base = parseAndValidateBudget(rawText, resolvedRoot, {
      requireExactLimit: false,
      sourceLabel: `${label}:${budgetPosixPath}`
    })
    errors.push(...base.errors, ...compareAgainstBaseBudget(current, base, label))
    comparedRefs.push(label)
  }

  const notice =
    comparedRefs.length === 0 && errors.length === 0
      ? `首次引入基线：历史参考点尚未包含 ${budgetPosixPath}，已跳过历史对比`
      : null
  return { errors, comparedRefs, notice }
}

export function checkFileLines({
  rootDir,
  baseRef = null,
  verifyBase = false,
  env = process.env,
  budgetRelativePath = BUDGET_RELATIVE_PATH
}) {
  const resolvedRoot = path.resolve(rootDir)
  const rootCheck = validatePhysicalRoot(resolvedRoot)
  if (rootCheck.error) {
    return { ok: false, errors: [rootCheck.error], scannedCount: 0, budgetedCount: 0, comparedRefs: [], notice: null }
  }
  const { physicalRoot } = rootCheck

  const budgetSegments = validateNormalizedPosixPath(budgetRelativePath, resolvedRoot)
  if (!budgetSegments) {
    return { ok: false, errors: [`非法基线文件路径：${String(budgetRelativePath)}`], scannedCount: 0, budgetedCount: 0, comparedRefs: [], notice: null }
  }

  const budgetPosixPath = budgetSegments.join('/')
  const budgetChain = assertSafePhysicalChain(physicalRoot, resolvedRoot, budgetSegments, budgetPosixPath)
  if (budgetChain.error) {
    return { ok: false, errors: [budgetChain.error], scannedCount: 0, budgetedCount: 0, comparedRefs: [], notice: null }
  }
  if (!budgetChain.stat.isFile()) {
    return { ok: false, errors: [`基线路径不是普通文件：${budgetPosixPath}`], scannedCount: 0, budgetedCount: 0, comparedRefs: [], notice: null }
  }

  let rawBudgetText
  try {
    rawBudgetText = readFileSync(budgetChain.physicalPath, 'utf8')
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, errors: [`无法读取基线文件 ${budgetPosixPath}：${detail}`], scannedCount: 0, budgetedCount: 0, comparedRefs: [], notice: null }
  }

  const current = parseAndValidateBudget(rawBudgetText, resolvedRoot, {
    requireExactLimit: true,
    sourceLabel: budgetPosixPath
  })
  const errors = [...current.errors]
  let comparedRefs = []
  let notice = null

  const envBaseRef =
    verifyBase && env && typeof env.CURATOR_FILE_LINE_BASE_REF === 'string' && env.CURATOR_FILE_LINE_BASE_REF.length > 0
      ? env.CURATOR_FILE_LINE_BASE_REF
      : null
  const explicitBaseRef = baseRef !== null ? baseRef : envBaseRef

  if (explicitBaseRef !== null) {
    const compared = compareSingleBaseRef(resolvedRoot, current, explicitBaseRef, budgetPosixPath, env)
    errors.push(...compared.errors)
    comparedRefs = compared.comparedRefs
  } else if (verifyBase) {
    const compared = compareVerifyBaseHistory(physicalRoot, resolvedRoot, current, budgetPosixPath, env)
    errors.push(...compared.errors)
    comparedRefs = compared.comparedRefs
    notice = compared.notice
  }

  const { scanned, scanErrors } = scanScopedSourceFiles(physicalRoot, resolvedRoot)
  errors.push(...scanErrors)

  if (current.budgets) {
    for (const [filePath, actualLines] of scanned.entries()) {
      if (!Object.hasOwn(current.budgets, filePath) && actualLines > LINE_LIMIT) {
        errors.push(`未在基线内的文件超过 ${LINE_LIMIT} 行上限：${filePath}（实际 ${actualLines} 行）`)
      }
    }
    for (const [filePath, budgetLines] of current.validBudgets.entries()) {
      if (!scanned.has(filePath)) {
        errors.push(`基线僵尸条目（文件已删除或移出检查范围）：${filePath}（基线 ${budgetLines} 行）`)
        continue
      }
      const actualLines = scanned.get(filePath)
      if (actualLines <= LINE_LIMIT) {
        errors.push(`文件已达标但仍残留基线豁免：${filePath}（实际 ${actualLines} 行 <= ${LINE_LIMIT}，基线 ${budgetLines} 行）`)
      } else if (actualLines > budgetLines) {
        errors.push(`基线内文件涨行超标：${filePath}（实际 ${actualLines} 行 > 基线 ${budgetLines} 行）`)
      } else if (actualLines < budgetLines) {
        errors.push(`基线内文件已缩行但未同步收紧基线：${filePath}（实际 ${actualLines} 行 < 基线 ${budgetLines} 行）`)
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    scannedCount: scanned.size,
    budgetedCount: current.validBudgets.size,
    comparedRefs,
    notice
  }
}

function parseCliArgs(argv) {
  let rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  let baseRef = null
  let verifyBase = false
  let seenRoot = false
  let seenBaseRef = false
  let seenVerifyBase = false

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--base-ref' || arg.startsWith('--base-ref=')) {
      if (seenBaseRef) throw new Error('禁止重复传入 --base-ref 参数')
      seenBaseRef = true
      const value = arg === '--base-ref' ? argv[++index] : arg.slice('--base-ref='.length)
      if (!value || value.startsWith('-')) throw new Error('--base-ref 需要提供有效的 git ref 参数')
      baseRef = value
    } else if (arg === '--verify-base') {
      if (seenVerifyBase) throw new Error('禁止重复传入 --verify-base 参数')
      seenVerifyBase = true
      verifyBase = true
    } else if (arg === '--root' || arg.startsWith('--root=')) {
      if (seenRoot) throw new Error('禁止重复传入 --root 参数')
      seenRoot = true
      const value = arg === '--root' ? argv[++index] : arg.slice('--root='.length)
      if (!value) throw new Error('--root 需要提供目录路径')
      rootDir = path.resolve(value)
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }

  if (seenBaseRef && seenVerifyBase) {
    throw new Error('--base-ref 与 --verify-base 不能同时使用')
  }
  return { rootDir, baseRef, verifyBase }
}

function isMainModule() {
  if (!process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  const entryPath = path.resolve(process.argv[1])
  if (!existsSync(entryPath)) return false
  return realpathSync.native(selfPath) === realpathSync.native(entryPath)
}

if (isMainModule()) {
  try {
    const { rootDir, baseRef, verifyBase } = parseCliArgs(process.argv.slice(2))
    const result = checkFileLines({ rootDir, baseRef, verifyBase, env: process.env })
    if (!result.ok) {
      for (const message of result.errors) {
        console.error(`[check-file-lines] ${message}`)
      }
      process.exitCode = 1
    } else {
      if (result.notice) console.log(`[check-file-lines] ${result.notice}`)
      const refSuffix = result.comparedRefs.length > 0 ? `, compared=[${result.comparedRefs.join(', ')}]` : ''
      console.log(
        `[check-file-lines] passed (${result.scannedCount} scoped files, ${result.budgetedCount} ratcheted > ${LINE_LIMIT}${refSuffix})`
      )
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error(`[check-file-lines] ${detail}`)
    process.exitCode = 1
  }
}
