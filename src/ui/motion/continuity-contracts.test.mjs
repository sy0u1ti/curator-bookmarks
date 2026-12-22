import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { parseSync } from 'rolldown/experimental'

const read = (file) => readFile(path.resolve(file), 'utf8')
const norm = (file) => file.split(path.sep).join('/')

async function walk(directory, { skipVendor = true } = {}) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (skipVendor && entry.name === 'vendor') continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await walk(full, { skipVendor }))
    } else {
      files.push(full)
    }
  }
  return files
}

function isProductionSource(file, exts) {
  return exts.some((ext) => file.endsWith(ext)) && !/\.(test|spec|fixture)\./.test(file)
}

function lineNumberOf(code, offset) {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (code.charCodeAt(i) === 10) line += 1
  }
  return line
}

function hasEscapeHatch(lines, lineNumber, tag) {
  for (let i = Math.max(0, lineNumber - 3); i <= Math.min(lines.length - 1, lineNumber); i++) {
    if (lines[i]?.includes(tag)) return true
  }
  return false
}

function getJsxTagName(node) {
  if (!node) return ''
  if (node.type === 'JSXIdentifier') return node.name
  if (node.type === 'JSXMemberExpression') {
    return `${getJsxTagName(node.object)}.${getJsxTagName(node.property)}`
  }
  return ''
}

function getJsxClassAttr(jsxEl, code) {
  for (const attr of jsxEl.openingElement?.attributes ?? []) {
    if (attr.type === 'JSXAttribute' && attr.name?.name === 'className') {
      return code.slice(attr.start, attr.end)
    }
  }
  return ''
}

function visitAst(node, visitor, stack = []) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) visitAst(item, visitor, stack)
    return
  }
  visitor(node, stack)
  stack.push(node)
  for (const key of Object.keys(node)) {
    if (key === 'start' || key === 'end' || key === 'type') continue
    visitAst(node[key], visitor, stack)
  }
  stack.pop()
}

function extractCssBlocks(file, source) {
  if (file.endsWith('.css')) return [{ css: source, sourceOffset: 0 }]
  if (!file.endsWith('.html')) return []
  const blocks = []
  for (const match of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    blocks.push({ css: match[1], sourceOffset: match.index ?? 0 })
  }
  return blocks
}

const TRANSIENT_STATUS_WORD =
  /(?:已复制|复制链接|取消全选|已保存|已同步|已导出|已导入|已更新|已固定|展开日志|收起日志|处理中|保存中|正在保存|扫描中|刷新中|归档中|恢复中|停止中|查询中|替换中|正在净化|正在执行|正在预览|正在撤销|正在拉取|正在读取|读取中|授权中|连接中|测试中|清理中|删除中|更新中|导出中|发布中|创建中|移入中|计算中|加载中|分析中|思考中|抓取中|生成中|检测中|重测中)/

test('every extension surface (popup, sidepanel, options, newtab, archive, ui, shared, service-worker) is covered by lint', async () => {
  const allFiles = await walk('src')
  const rels = allFiles.map(norm)
  for (const surface of ['src/popup/', 'src/sidepanel/', 'src/options/', 'src/newtab/', 'src/archive/', 'src/ui/', 'src/shared/', 'src/service-worker/']) {
    assert.ok(rels.some((r) => r.startsWith(surface)), `Expected lint walk to cover ${surface}`)
  }
})

test('CSS attr() pseudo-element content rules across all CSS and HTML files silence alt text so accessible names never duplicate', async () => {
  const failures = []
  for (const file of await walk('src')) {
    if (!file.endsWith('.css') && !file.endsWith('.html')) continue
    const rel = norm(file)
    const raw = await readFile(file, 'utf8')
    for (const { css } of extractCssBlocks(file, raw)) {
      for (const match of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
        const selector = match[1].trim()
        const body = match[2]
        const attrMatches = [...body.matchAll(/content\s*:\s*attr\(([^)]+)\)(?:\s*\/\s*["'][^"']*["'])?\s*;/g)]
        if (attrMatches.length === 0) continue
        const silencedAttrs = new Set(
          [...body.matchAll(/content\s*:\s*attr\(([^)]+)\)\s*\/\s*""\s*;/g)].map((m) => m[1].trim())
        )
        for (const m of attrMatches) {
          const attrName = m[1].trim()
          if (!silencedAttrs.has(attrName)) {
            failures.push(`${rel} (${selector.replace(/\s+/g, ' ')}): content: attr(${attrName}) must be paired with content: attr(${attrName}) / "";`)
          }
        }
      }
    }
  }
  assert.deepEqual(failures, [], `Unsilenced CSS attr() pseudo-elements found:\n${failures.join('\n')}`)
})

test('CSS :is(...) selectors across all CSS and HTML files never contain ::before or ::after pseudo-elements', async () => {
  const failures = []
  const invalidIsPseudo = /:is\([^)]*::(?:before|after)/g
  for (const file of await walk('src')) {
    if (!file.endsWith('.css') && !file.endsWith('.html')) continue
    const rel = norm(file)
    const raw = await readFile(file, 'utf8')
    for (const { css, sourceOffset } of extractCssBlocks(file, raw)) {
      const baseLine = lineNumberOf(raw, sourceOffset) - 1
      const lines = css.split(/\r?\n/)
      lines.forEach((line, index) => {
        if (invalidIsPseudo.test(line)) {
          failures.push(`${rel}:${baseLine + index + 1}: ${line.trim()}`)
        }
        invalidIsPseudo.lastIndex = 0
      })
    }
  }
  assert.deepEqual(
    failures,
    [],
    `Pseudo-elements inside :is(...) are invalid in CSS Selectors Level 4:\n${failures.join('\n')}`
  )
})

test('shared anti-jump primitives keep reduced-motion, keyboard instant-commit, and clean DOM/a11y contracts', async () => {
  const globalsCss = await read('src/styles/globals.css')
  const statusCss = await read('src/ui/base/status-message.css')
  const rollingNumber = await read('src/ui/motion/RollingNumber.tsx')
  const badge = await read('src/ui/base/Badge.tsx')
  const statusPill = await read('src/ui/base/StatusPill.tsx')

  assert.match(globalsCss, /:root\[data-motion-input="keyboard"\]\s+\.t-text-swap-value::before/)
  assert.match(globalsCss, /:root\[data-motion-input="keyboard"\]\s+\.t-roll-cell::before/)
  assert.match(globalsCss, /:root\[data-motion-input="keyboard"\]\s+\.curator-stable-label-text::before/)

  assert.match(globalsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.t-roll-cell\[data-roll\]/)
  assert.match(globalsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.t-text-swap--animate\s+\.t-text-swap-value/)
  assert.match(statusCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.curator-stable-label-text/)
  assert.match(statusCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.curator-status-message-content/)

  assert.match(rollingNumber, /gen:\s*0/)
  assert.match(rollingNumber, /aria-label=\{ariaLabel \?\? value\}/)
  assert.match(rollingNumber, /aria-hidden="true"/)

  assert.match(badge, /smooth\s*=\s*true/)
  assert.match(badge, /<RollingNumber\b/)
  assert.match(badge, /<TextSwap\b/)
  assert.match(badge, /transition-\[/)
  assert.match(badge, /motion-reduce:transition-none/)

  assert.match(statusPill, /<StableLabel\b/)
  assert.match(statusPill, /<TextSwap\b/)
  assert.match(statusPill, /transition-\[opacity,color,background-color,border-color\]/)
  assert.match(statusPill, /motion-reduce:transition-none/)
})

test('status pills and dynamic rounded-full badges across the entire extension include smooth color transitions', async () => {
  const failures = []
  const allFiles = await walk('src')

  // 1. Status/badge pill class constants in ALL production .ts and .tsx files across src/
  const pillConstRe = /(?:export\s+)?const\s+(\w*(?:STATUS|BADGE)\w*(?:CLASS|Class))\s*=\s*\r?\n?\s*(['"`])([\s\S]*?)\2/g
  for (const file of allFiles) {
    if (!isProductionSource(file, ['.ts', '.tsx'])) continue
    const rel = norm(file)
    const source = await readFile(file, 'utf8')
    const lines = source.split(/\r?\n/)
    for (const match of source.matchAll(pillConstRe)) {
      const [, name, , value] = match
      if (/LOADING|Loading|COUNT|Count|CANDIDATE|Candidate/.test(name) || !value.includes('rounded-full')) continue
      if (!/(?:bg-ds-|border-ds-|text-ds-)/.test(value)) continue
      const line = lineNumberOf(source, match.index ?? 0)
      if (hasEscapeHatch(lines, line, 'motion-contract:allow-static-pill')) continue
      if (!/\btransition(?:-|\b)/.test(value)) {
        failures.push(`${rel}:${line} (${name}): status pill class must include a transition-* utility`)
      }
      if (!value.includes('motion-reduce:transition-none')) {
        failures.push(`${rel}:${line} (${name}): status pill class must include motion-reduce:transition-none`)
      }
    }
  }

  // 2. Inline JSX `rounded-full` status pills / status dots with dynamic tone ternaries anywhere in src/
  for (const file of allFiles) {
    if (!isProductionSource(file, ['.tsx'])) continue
    const rel = norm(file)
    const source = await readFile(file, 'utf8')
    const lines = source.split(/\r?\n/)
    const { program } = parseSync(file, source)

    visitAst(program, (node) => {
      if (node.type !== 'JSXElement') return
      const tag = getJsxTagName(node.openingElement?.name)
      if (!['span', 'div', 'p'].includes(tag)) return
      const cls = getJsxClassAttr(node, source)
      if (!cls.includes('rounded-full')) return
      if (!/(?:bg-ds-|border-ds-|text-ds-)/.test(cls)) return
      if (!/\?/.test(cls)) return
      if (cls.includes('curator-skeleton-shimmer')) return
      if (rel === 'src/ui/base/Toast.tsx') return
      const line = lineNumberOf(source, node.start)
      if (hasEscapeHatch(lines, line, 'motion-contract:allow-static-pill')) return
      if (!/\btransition(?:-|\b)/.test(cls) || !cls.includes('motion-reduce:transition-none')) {
        failures.push(`${rel}:${line}: dynamic rounded-full pill/dot must include transition-* and motion-reduce:transition-none`)
      }
    })
  }

  assert.deepEqual(failures, [], `Status pills missing smooth transitions:\n${failures.join('\n')}`)
})

test('AST anti-jump rules across entire extension: raw/hoisted/controller status labels, sibling-displacing inline inserts, auto-fit column jumps, and abrupt invisible toggles', async () => {
  const failures = []
  const allFiles = await walk('src')
  const allTs = allFiles.filter((file) => isProductionSource(file, ['.ts']))
  const allTsx = allFiles.filter((file) => isProductionSource(file, ['.tsx']))

  const SMOOTH_TEXT_PARENTS = new Set([
    'StableLabel',
    'TextSwap',
    'StatusPill',
    'StatusMessage',
    'BusyLoadingLabel',
    'StatusBusyLoadingLabel',
    'PopupButtonLoadingLabel',
    'RollingNumber',
    'Badge',
    'Tooltip',
    'OptionEmptyState',
    'EmptyState',
    'ErrorState',
    'SkeletonList'
  ])

  // Pass 1: Discover transient view-model properties produced in .ts controllers/stores (e.g. `saveLabel: saving ? '保存中…' : '保存'`)
  const controllerTransientProps = new Map()
  for (const file of allTs) {
    const rel = norm(file)
    const source = await readFile(file, 'utf8')
    const { program } = parseSync(file, source)
    visitAst(program, (node) => {
      if (node.type !== 'Property' || node.key?.type !== 'Identifier') return
      if (node.value?.type !== 'ConditionalExpression') return
      const propName = node.key.name
      if (!/(?:Label|StatusText)$/.test(propName)) return
      if (/^(?:aria|tooltip|title|count)/i.test(propName)) return
      const raw = source.slice(node.value.start, node.value.end)
      if (raw.length <= 160 && TRANSIENT_STATUS_WORD.test(raw)) {
        if (!controllerTransientProps.has(propName)) controllerTransientProps.set(propName, [])
        controllerTransientProps.get(propName).push(`${rel}:${lineNumberOf(source, node.start)}`)
      }
    })
  }

  // Pass 2: Audit every production .tsx file across the entire extension
  for (const file of allTsx) {
    const rel = norm(file)
    const source = await readFile(file, 'utf8')
    const lines = source.split(/\r?\n/)
    const { program } = parseSync(file, source)

    // Track local string variables assigned a transient status ternary (e.g. `const label = saving ? '保存中' : '保存'`)
    const transientVarDecls = new Map()
    visitAst(program, (node) => {
      if (node.type !== 'VariableDeclarator' || node.id?.type !== 'Identifier' || !node.init) return
      if (node.init.type !== 'ConditionalExpression') return
      const cText = source.slice(node.init.consequent.start, node.init.consequent.end)
      const aText = source.slice(node.init.alternate.start, node.init.alternate.end)
      const bothShort = cText.length <= 36 && aText.length <= 36
      if (bothShort && (TRANSIENT_STATUS_WORD.test(cText) || TRANSIENT_STATUS_WORD.test(aText))) {
        transientVarDecls.set(node.id.name, {
          line: lineNumberOf(source, node.start),
          expr: source.slice(node.init.start, node.init.end).replace(/\s+/g, ' ')
        })
      }
    })

    visitAst(program, (node, stack) => {
      const parent = stack[stack.length - 1]

      // Rule A: Direct JSX child expression with transient status ternary (inline, variable-hoisted, or .ts controller view-model prop)
      if (node.type === 'JSXExpressionContainer' && parent?.type === 'JSXElement') {
        const parentTag = getJsxTagName(parent.openingElement?.name)
        const expr = node.expression
        const line = lineNumberOf(source, node.start)
        const insideSmooth = stack.some(
          (anc) => anc.type === 'JSXElement' && SMOOTH_TEXT_PARENTS.has(getJsxTagName(anc.openingElement?.name))
        )

        if (!insideSmooth && !hasEscapeHatch(lines, line, 'motion-contract:allow-raw-status')) {
          if (expr?.type === 'ConditionalExpression') {
            const cText = source.slice(expr.consequent.start, expr.consequent.end)
            const aText = source.slice(expr.alternate.start, expr.alternate.end)
            const isStringBranch = (n) => (n?.type === 'Literal' && typeof n.value === 'string') || n?.type === 'TemplateLiteral'
            if ((isStringBranch(expr.consequent) || isStringBranch(expr.alternate)) &&
                (TRANSIENT_STATUS_WORD.test(cText) || TRANSIENT_STATUS_WORD.test(aText))) {
              if (expr.consequent.type !== 'JSXElement' && expr.alternate.type !== 'JSXElement' &&
                  expr.consequent.type !== 'JSXFragment' && expr.alternate.type !== 'JSXFragment') {
                failures.push(`${rel}:${line}: wrap raw status ternary in <StableLabel>, <TextSwap>, <StatusPill>, or <StatusMessage>: {${source.slice(expr.start, expr.end).replace(/\s+/g, ' ')}}`)
              }
            }
          } else if (expr?.type === 'Identifier' && transientVarDecls.has(expr.name)) {
            const decl = transientVarDecls.get(expr.name)
            failures.push(`${rel}:${line}: variable-hoisted status ternary \`${expr.name}\` (L${decl.line}: ${decl.expr}) rendered directly inside <${parentTag}>; wrap in <StableLabel>, <TextSwap>, <StatusPill>, or <StatusMessage>`)
          } else if (
            expr?.type === 'MemberExpression' &&
            !expr.computed &&
            expr.property?.type === 'Identifier' &&
            controllerTransientProps.has(expr.property.name)
          ) {
            const propName = expr.property.name
            const defs = controllerTransientProps.get(propName).slice(0, 2).join(', ')
            failures.push(`${rel}:${line}: controller transient label \`${source.slice(expr.start, expr.end)}\` (defined at ${defs}) rendered directly inside <${parentTag}>; wrap in <StableLabel>, <TextSwap>, <StatusPill>, or <StatusMessage>`)
          }
        }
      }

      // Rule B: Sibling-displacing inline transient status/indicator inserts inside horizontal flex/inline-flex/button rows
      if (node.type === 'JSXElement') {
        const tag = getJsxTagName(node.openingElement?.name)
        const cls = getJsxClassAttr(node, source)
        const isHorizontalRow =
          ((/\b(?:inline-)?flex\b/.test(cls) && !/\bflex-col\b/.test(cls)) || tag === 'Button' || tag === 'button')
        const children = []
        for (const ch of node.children ?? []) {
          if (ch.type === 'JSXFragment') children.push(...(ch.children ?? []))
          else children.push(ch)
        }
        const meaningful = children.filter((c) => !(c.type === 'JSXText' && !c.value.trim()))

        if (isHorizontalRow && meaningful.length >= 2) {
          for (const ch of meaningful) {
            if (ch.type !== 'JSXExpressionContainer') continue
            const expr = ch.expression
            const isSingleSide =
              (expr?.type === 'LogicalExpression' && expr.operator === '&&') ||
              (expr?.type === 'ConditionalExpression' && (
                (expr.alternate?.type === 'Literal' && (expr.alternate.value === null || expr.alternate.value === '' || expr.alternate.value === false)) ||
                (expr.consequent?.type === 'Literal' && (expr.consequent.value === null || expr.consequent.value === '' || expr.consequent.value === false))
              ))
            if (!isSingleSide) continue

            const branch = expr.type === 'LogicalExpression'
              ? expr.right
              : (expr.consequent?.type === 'Literal' && !expr.consequent.value ? expr.alternate : expr.consequent)
            if (!branch) continue

            const branchSrc = source.slice(branch.start, branch.end)
            const isTransientInsert =
              /(?:更新中|加载中|计算中|刷新中|搜索中|读取中|保存中|思考中|预计剩余|pending-dot|PendingDot|DotMatrixLoader)/.test(branchSrc)
            if (!isTransientInsert) continue

            const line = lineNumberOf(source, expr.start)
            if (hasEscapeHatch(lines, line, 'motion-contract:allow-inline-insert')) continue
            const exprPrevSrc = source.slice(Math.max(0, node.openingElement.start), node.openingElement.end)
            if (exprPrevSrc.includes('flex-row-reverse')) continue
            if (/transition-\[[^\]]*width/.test(branchSrc) || /transition-opacity/.test(branchSrc)) continue

            failures.push(`${rel}:${line}: single-sided inline transient insert inside horizontal <${tag}> will shift siblings: ${branchSrc.replace(/\s+/g, ' ').slice(0, 90)}`)
          }
        }

        // Rule C: Conditional child inside an auto-fit / auto-fill grid causes all sibling column widths to jump
        if (/\b(?:auto-fit|auto-fill)\b/.test(cls)) {
          for (const ch of meaningful) {
            if (ch.type !== 'JSXExpressionContainer') continue
            const expr = ch.expression
            const isSingleSide =
              (expr?.type === 'LogicalExpression' && expr.operator === '&&') ||
              (expr?.type === 'ConditionalExpression' && (
                (expr.alternate?.type === 'Literal' && expr.alternate.value === null) ||
                (expr.consequent?.type === 'Literal' && expr.consequent.value === null)
              ))
            if (!isSingleSide) continue
            const line = lineNumberOf(source, expr.start)
            if (hasEscapeHatch(lines, line, 'motion-contract:allow-autofit-toggle')) continue
            failures.push(`${rel}:${line}: conditional cell inside auto-fit/auto-fill <${tag}> jumps sibling column widths; use fixed grid-cols-* instead`)
          }
        }

        // Rule D: Conditional `invisible` visibility toggle without smooth opacity/visibility transition
        if (cls.includes('invisible') && /(?:\?|&&)/.test(cls)) {
          const line = lineNumberOf(source, node.start)
          const openTagSrc = source.slice(node.openingElement.start, node.openingElement.end)
          const isStaticReserveSpacer =
            openTagSrc.includes('select-none') ||
            cls.includes('curator-skeleton-shimmer') ||
            /item\.kind === 'none'|option\.hasChildren|isPlaceholder|placeholder ===/.test(cls) ||
            /data-\[visible=false\]:invisible/.test(cls)
          const hasSmoothTransition =
            /transition-\[[^\]]*(?:opacity|visibility)|transition-opacity|allow-discrete/.test(cls) ||
            /options-run-action-slot|newtab-inbox-trigger/.test(openTagSrc) ||
            rel === 'src/options/components/RunActionSlot.tsx' ||
            rel === 'src/newtab/components/NewtabBookmarkInboxButton.tsx'
          if (!isStaticReserveSpacer && !hasSmoothTransition && !hasEscapeHatch(lines, line, 'motion-contract:allow-abrupt-invisible')) {
            failures.push(`${rel}:${line}: conditional \`invisible\` on <${tag}> toggles visibility abruptly; pair with opacity transition + [transition-behavior:allow-discrete]`)
          }
        }
      }
    })
  }

  assert.deepEqual(failures, [], `Anti-jump continuity contract violations found:\n${failures.join('\n')}`)
})
