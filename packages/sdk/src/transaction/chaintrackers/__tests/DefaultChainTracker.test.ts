import { defaultChainTracker } from '../DefaultChainTracker'
import * as http from '../../http/DefaultHttpClient'

const root = 'ab'.repeat(32)
const base = 'https://arcade-v2-us-1.bsvblockchain.tech/chaintracks/v2'

describe('defaultChainTracker', () => {
  afterEach(() => jest.restoreAllMocks())

  function fixture(...bodies: unknown[]) {
    const request = jest.fn()
    for (const data of bodies) request.mockResolvedValueOnce({ ok: true, status: 200, data })
    jest.spyOn(http, 'defaultHttpClient').mockReturnValue({ request })
    return { request, tracker: defaultChainTracker() }
  }

  it('reads the active header by height and queries the current height', async () => {
    const { request, tracker } = fixture({ height: 7, merkleRoot: root }, { height: 7 })
    await expect(tracker.isValidRootForHeight(root.toUpperCase(), 7)).resolves.toBe(true)
    await expect(tracker.currentHeight()).resolves.toBe(7)
    expect(request.mock.calls.map(call => call[0])).toEqual([
      `${base}/header/height/7`,
      `${base}/height`
    ])
  })

  it('distinguishes a different root, unavailable height and failure', async () => {
    const { request, tracker } = fixture(
      { height: 7, merkleRoot: '11'.repeat(32) },
      { height: 8, merkleRoot: root }
    )
    await expect(tracker.isValidRootForHeight(root, 7)).resolves.toBe(false)
    await expect(tracker.isValidRootForHeight(root, 7)).rejects.toThrow('height 7')
    request.mockResolvedValueOnce({ ok: false, status: 404 })
    await expect(tracker.isValidRootForHeight(root, 7)).resolves.toBe(false)
    request.mockResolvedValueOnce({ ok: false, status: 503 })
    await expect(tracker.currentHeight()).rejects.toThrow()
    await expect(tracker.isValidRootForHeight('invalid', 7)).rejects.toThrow(TypeError)
    expect(request).toHaveBeenCalledTimes(4)
  })
})
