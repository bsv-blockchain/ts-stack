'use strict'

// Test admission only. The unchanged request oracle measured 47.3 seconds
// for two complete preparations. ubuntu-24.04-arm reached that case's 90-second
// bound, so the selected bound is 110 seconds and still inside the original
// function's 120-second ceiling. All other cases retain 30s.
const nativeBrowserCaseTimeout = (id = '') => (id === 'verifyIdbSnapshotSyncProvenTxReqs' ? 110000 : 30000)
const nativeBrowserDriverTimeout = id => 30000 + nativeBrowserCaseTimeout(id) + 30000
const nativeBrowserTestTimeout = id => nativeBrowserDriverTimeout(id) + 10000
const nativeBrowserProtocolTimeout = 110000 + 30000
module.exports = Object.freeze({
  nativeBrowserCaseTimeout,
  nativeBrowserDriverTimeout,
  nativeBrowserTestTimeout,
  nativeBrowserProtocolTimeout
})
