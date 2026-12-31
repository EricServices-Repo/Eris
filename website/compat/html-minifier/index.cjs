// Docusaurus and html-webpack-plugin require a CommonJS module. The maintained
// HTML Minifier exposes its async minify function through an ESM import only.
exports.minify = async (html, options = {}) => {
  const { minify } = await import('html-minifier')
  const current = { ...options }
  if ('sortClassName' in current) {
    current.sortClassNames ??= current.sortClassName
    delete current.sortClassName
  }
  // Keep explicit type attributes. Enabling broader attribute removal can
  // break React hydration, and the legacy per-tag switches no longer exist.
  delete current.removeScriptTypeAttributes
  delete current.removeStyleLinkTypeAttributes
  return minify(html, current)
}
