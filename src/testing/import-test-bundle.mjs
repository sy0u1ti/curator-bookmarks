export function importTestBundle(source, filename) {
  const code = `${source}\n//# sourceURL=${filename}.bundle.js`
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}
