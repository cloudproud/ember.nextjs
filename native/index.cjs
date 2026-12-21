// Literal requires let the Next.js server file tracer package the addon.
module.exports = function open(key, service) {
  if (process.platform !== 'linux') throw new Error('Unsupported runtime')
  if (process.arch === 'x64') return new (require('./linux-x64.node').Sensor)(key, service)
  if (process.arch === 'arm64') return new (require('./linux-arm64.node').Sensor)(key, service)
  throw new Error('Unsupported architecture')
}
