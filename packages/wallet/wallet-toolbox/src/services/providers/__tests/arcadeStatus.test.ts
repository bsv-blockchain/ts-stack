import { classifyArcadeRejection } from '../arcadeStatus'

describe('classifyArcadeRejection', () => {
  test.each(['DOUBLE_SPEND_ATTEMPTED', 'SEEN_IN_ORPHAN_MEMPOOL'])('%s is durable input-conflict evidence', txStatus => {
    expect(classifyArcadeRejection({ txStatus })).toMatchObject({
      terminal: true,
      inputConflict: true,
      reqStatus: 'doubleSpend'
    })
  })

  test('provider uncertainty and retryable parent rejection remain non-terminal', () => {
    expect(classifyArcadeRejection({ txStatus: 'REJECTED' }).terminal).toBe(false)
    expect(
      classifyArcadeRejection({
        txStatus: 'REJECTED',
        extraInfo: 'parent rejected while retrying'
      }).terminal
    ).toBe(false)
  })

  test('terminal validation evidence is invalid without falsely claiming an input conflict', () => {
    expect(classifyArcadeRejection({ txStatus: 'MALFORMED' })).toMatchObject({
      terminal: true,
      inputConflict: false,
      reqStatus: 'invalid'
    })
  })

  test.each([
    {
      status: 460,
      extraInfo: 'transaction could not be transformed to extended format: missing input source data: input 0'
    },
    { status: 462, extraInfo: 'inputs too large' },
    { status: 466, extraInfo: 'no network verdict after 12 durable retry attempts: giving up' },
    { status: 471, extraInfo: 'No network verdict after 2 durable retry attempts' },
    { status: 476, extraInfo: 'not final' },
    { extraInfo: 'already spent' },
    { status: 460, extraInfo: 'utxo conflict' },
    { status: 462 },
    { extraInfo: 'input conflict' },
    { competingTxs: ['invalid'] },
    { competingTxs: ['11'.repeat(32)] },
    { competingTxs: ['22'.repeat(32), '22'.repeat(32)] }
  ])('keeps inconclusive evidence pending: %j', fields => {
    expect(classifyArcadeRejection({ txStatus: 'REJECTED', txid: '11'.repeat(32), ...fields })).toMatchObject({
      terminal: false,
      inputConflict: false
    })
  })
  test.each([{ status: 466 }, { competingTxs: ['22'.repeat(32)] }])('recognizes structured conflict: %j', fields => {
    expect(classifyArcadeRejection({ txStatus: 'REJECTED', txid: '11'.repeat(32), ...fields })).toMatchObject({
      terminal: true,
      inputConflict: true,
      reqStatus: 'doubleSpend'
    })
  })
})
