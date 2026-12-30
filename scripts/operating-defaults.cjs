const fs = require('node:fs')
const path = require('node:path')
const defaults = require('../resources/defaults.json')
const doc = path.join(__dirname, '../docs/OPERATING-DEFAULTS.md')
const controls = require('../src/shared/operating-controls.json')
const keys = Object.keys(controls)
function render() {
  const rows = keys.map((key) => {
    const value = key.split('.').reduce((object, part) => object[part], defaults)
    if (value === undefined) throw Error('Unknown setting ' + key)
    return '| `' + key + '` | `' + JSON.stringify(value) + '` | ' + controls[key] + ' |'
  })
  return [
    '# Eris operating defaults',
    '',
    'Generated from [resources/defaults.json](../resources/defaults.json) with `node scripts/operating-defaults.cjs`. Existing profiles can override these values. See the [operating guide](../README.md#operating-controls) for the effect of each policy.',
    '',
    '| Setting | New profile | Effect |',
    '| --- | --- | --- |',
    ...rows,
    ''
  ].join('\n')
}
function check() {
  if (fs.readFileSync(doc, 'utf8').replace(/\r\n/g, '\n') !== render())
    throw Error('Refresh docs with node scripts/operating-defaults.cjs')
}
module.exports = { check }
if (require.main === module) {
  if (process.argv.includes('--check')) check()
  else fs.writeFileSync(doc, render())
}
