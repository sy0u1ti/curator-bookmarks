interface CustomBangTemplate {
  template: string
  hostname: string
  needsPosition: boolean
}

export function parseCustomBangTemplate(raw: unknown): CustomBangTemplate | null {
  if (typeof raw !== 'string') return null
  const template = raw.trim()
  if (!/^https?:\/\//i.test(template)) return null

  let address: URL
  try { address = new URL(template.replaceAll('{q}', 'query')) } catch { return null }
  const { hostname } = address
  if (!hostname || (address.protocol !== 'http:' && address.protocol !== 'https:')) return null
  if (template.includes('{q}')) return { template, hostname, needsPosition: false }

  const values = address.searchParams.getAll('q')
  if (values.length > 1 || (values.length === 1 && values[0] !== '')) return { template, hostname, needsPosition: true }

  const hash = template.indexOf('#')
  const head = hash < 0 ? template.replace(/[\u0000-\u0020]+$/, '') : template.slice(0, hash)
  const fragment = hash < 0 ? '' : template.slice(hash)
  const query = head.indexOf('?')
  if (!values.length) {
    const separator = query < 0 ? '?' : query + 1 === head.length || head.endsWith('&') ? '' : '&'
    return { template: head + separator + 'q={q}' + fragment, hostname, needsPosition: false }
  }

  const fields = head.slice(query + 1).split('&')
  const slot = fields.findIndex(field => new URLSearchParams('?' + field.replace(/[\t\r\n]/g, '')).get('q') === '')
  if (slot < 0) return null
  fields[slot] += fields[slot].includes('=') ? '{q}' : '={q}'
  return { template: head.slice(0, query + 1) + fields.join('&') + fragment, hostname, needsPosition: false }
}
