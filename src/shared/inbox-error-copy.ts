/** @esbuild-test */
export const T14A_INBOX_ERROR_COPY = {
  T14A_INBOX_FAIL_TIMEOUT:
    'AI 分析超时，未生成自动建议；你可以直接手动选目录，或点击重新分析。',
  T14A_INBOX_FAIL_NETWORK:
    '无法连接 AI 服务，请检查网络或服务地址后重试，也可直接手动整理。',
  T14A_INBOX_FAIL_UNCONFIGURED:
    '尚未配置可用的 AI 模型或 API Key，请前往「AI 设置」完善后重试，或直接手动整理。',
  T14A_INBOX_FAIL_AUTH:
    'AI 服务身份验证失败，请检查 API Key 或账户权限后重试。',
  T14A_INBOX_FAIL_RATE_LIMIT:
    'AI 服务请求过于频繁或额度不足，请稍后重试，或直接手动整理。',
  T14A_INBOX_FAIL_UNREADABLE:
    '无法读取该网页正文（可能需要登录或受页面限制），请直接手动选择目录。',
  T14A_INBOX_FAIL_SENSITIVE_URL:
    '该链接属于本地或受保护地址，已按隐私保护跳过 AI 分析；请手动选择目录。',
  T14A_INBOX_FAIL_PERMISSION:
    '缺少 AI 服务地址的访问权限，请在「AI 设置」中重新测试连接并授权。',
  T14A_INBOX_FAIL_INVALID_RESPONSE:
    'AI 返回结果无法识别，未生成有效建议；请点击重新分析或直接手动整理。',
  T14A_INBOX_FAIL_UNKNOWN:
    '自动分析未能完成，你可以直接手动选择目录，或点击重新分析。'
} as const

type InboxAnalysisFailureReason =
  | 'timeout'
  | 'network'
  | 'unconfigured'
  | 'auth'
  | 'rate_limit'
  | 'unreadable'
  | 'sensitive_url'
  | 'permission'
  | 'invalid_response'
  | 'unknown'

const C = T14A_INBOX_ERROR_COPY
const MSG: Record<InboxAnalysisFailureReason, string> = {
  timeout: C.T14A_INBOX_FAIL_TIMEOUT,
  network: C.T14A_INBOX_FAIL_NETWORK,
  unconfigured: C.T14A_INBOX_FAIL_UNCONFIGURED,
  auth: C.T14A_INBOX_FAIL_AUTH,
  rate_limit: C.T14A_INBOX_FAIL_RATE_LIMIT,
  unreadable: C.T14A_INBOX_FAIL_UNREADABLE,
  sensitive_url: C.T14A_INBOX_FAIL_SENSITIVE_URL,
  permission: C.T14A_INBOX_FAIL_PERMISSION,
  invalid_response: C.T14A_INBOX_FAIL_INVALID_RESPONSE,
  unknown: C.T14A_INBOX_FAIL_UNKNOWN
}

const RE_TIMEOUT = /\b(?:408|504)\b|timeout|timed\s*out|etimedout|deadline|超时/i
const RE_SENSITIVE = /本地|内网|敏感|受保护地址|隐私保护|私有网络|private\s+(?:local|network|ip)|受限.*地址|不适合发送给\s*AI/i
const RULES: ReadonlyArray<readonly [InboxAnalysisFailureReason, RegExp]> = [
  ['sensitive_url', RE_SENSITIVE],
  ['permission', /访问权限|未授予.*权限|host\s*permission|permission\s*denied|missing.*permission|并授权/i],
  ['auth', /\b(?:401|403)\b|unauthorized|forbidden|invalid[_\s-]*api[_\s-]*key|authentication|身份验证|鉴权|密钥无效|账户权限|access[_\s-]*denied/i],
  ['rate_limit', /\b(?:429|402)\b|rate[_\s-]*limit|too\s+many\s+requests|quota|billing|额度不足|请求过于频繁|限流|配额/i],
  ['unconfigured', /未配置|尚未配置|配置.*(?:AI|模型|API\s*Key)|缺少.*(?:API\s*Key|模型|Base\s*URL)|missing\s+api\s+key|not\s+configured|no\s+model/i],
  ['timeout', RE_TIMEOUT],
  ['network', /network|failed\s+to\s+fetch|fetch\s+failed|econn|enotfound|err_(?:network|internet|connection)|dns|socket|无法连接|网络|offline|断网|\b(?:502|503)\b/i],
  ['unreadable', /无法读取|正文|不可读|需登录|需要登录|受页面限制|login\s+required|paywall|captcha|content[_\s-]*extract|unreadable/i],
  ['invalid_response', /json|syntaxerror|schema|格式异常|无法识别|无法解析|解析失败|unexpected\s+token|malformed|invalid[_\s-]*response|empty[_\s-]*response|截断|truncat|\brefus(?:ed|al)\b/i]
]

interface ErrorShape { kind?: unknown; status?: unknown; code?: unknown; name?: unknown; message?: unknown }

/** @esbuild-test */
export function classifyInboxAnalysisFailure(error: unknown): InboxAnalysisFailureReason {
  const s = (error && typeof error === 'object' ? error : null) as ErrorShape | null
  const raw = typeof error === 'string' ? error.trim() : typeof s?.message === 'string' ? s.message.trim() : ''
  for (const [k, v] of Object.entries(MSG)) if (v === raw) return k as InboxAnalysisFailureReason
  const code = typeof s?.code === 'string' ? s.code.trim().toLowerCase() : ''
  if (code && code in MSG) return code as InboxAnalysisFailureReason
  const st = typeof s?.status === 'number' ? s.status : NaN
  if (st === 401 || st === 403) return 'auth'
  if (st === 429 || st === 402) return 'rate_limit'
  if (st === 408 || st === 504) return 'timeout'
  const kind = typeof s?.kind === 'string' ? s.kind.trim().toLowerCase() : ''
  if (kind === 'permission') return 'permission'
  if (kind === 'content_extraction') return 'unreadable'
  if (kind === 'parse' || kind === 'schema') return 'invalid_response'
  if (kind === 'network') return RE_TIMEOUT.test(raw) ? 'timeout' : 'network'
  if (kind === 'configuration') return RE_SENSITIVE.test(raw) ? 'sensitive_url' : /书签.*被删除|书签已不存在/.test(raw) ? 'unknown' : 'unconfigured'
  if (kind === 'abort') return RE_TIMEOUT.test(raw) ? 'timeout' : 'unknown'
  if (s?.name === 'TimeoutError') return 'timeout'
  if (!raw) return 'unknown'
  for (const [reason, re] of RULES) if (re.test(raw)) return reason
  return 'unknown'
}

export function formatInboxAnalysisFailure(error: unknown): string {
  return MSG[classifyInboxAnalysisFailure(error)]
}
