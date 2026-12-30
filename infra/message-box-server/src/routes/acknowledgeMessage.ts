/**
 * @file acknowledgeMessage.ts
 * @description
 * Express route to allow a client to acknowledge receipt of one or more messages.
 * Acknowledged messages are permanently removed from the database for the
 * authenticated identity key (recipient).
 *
 * This is used in the MessageBox system to clear delivered messages once received
 * and handled on the client side (e.g., after syncing or displaying them).
 */

import { Response } from 'express'
import { AuthRequest } from '@bsv/auth-express-middleware'
import { Logger } from '../utils/logger.js'
import { hasDeliveryNonce, messageAckRevision } from '../utils/messageAck.js'
import { runtimeDeps } from '../runtimeDeps.js'
import { readMessageBoxResourceConfig } from '../config/resources.js'
import {
  isCanonicalMessageId,
  MAX_MESSAGE_ID_BYTES as MAX_CANONICAL_MESSAGE_ID_BYTES
} from '../security/messageFields.js'

export const MAX_ACKNOWLEDGMENT_IDS = 1_000
export const MAX_MESSAGE_ID_BYTES = MAX_CANONICAL_MESSAGE_ID_BYTES

/**
 * @interface AcknowledgeRequest
 * @extends Request
 * @description Represents an authenticated request body for acknowledging messages.
 */
export interface AcknowledgeRequest extends AuthRequest {
  body: { messageIds?: string[]; expectedMessage?: ExpectedMessage }
}

interface ExpectedMessage {
  messageId: string
  ackRevision: string
}

async function acknowledgeIfCurrent(
  recipient: string,
  expected: ExpectedMessage
): Promise<boolean> {
  const key = { recipient, messageId: expected.messageId }
  return await runtimeDeps.knex.transaction(async trx => {
    // Hold the lock through deletion. Comparing against a previous list or
    // doing a separate unlocked SELECT would allow a replacement in between.
    const row = await trx('messages')
      .where(key)
      .select(
        'messageId',
        'messageBoxId',
        'body',
        'sender',
        'created_at',
        'updated_at',
        'delivery_nonce'
      )
      .forUpdate()
      .first()
    if (
      row?.messageId !== expected.messageId ||
      !hasDeliveryNonce(row) ||
      messageAckRevision(recipient, row.messageBoxId, row) !== expected.ackRevision
    ) {
      return false
    }
    return (
      (await trx('messages')
        .where({ ...key, delivery_nonce: row.delivery_nonce })
        .del()) === 1
    )
  })
}

/**
 * @openapi
 * /acknowledgeMessage:
 *   post:
 *     summary: Acknowledge receipt of one or more messages
 *     description: |
 *       Removes acknowledged messages from the database for the authenticated identity key.
 *       This is used after a client has received and handled messages.
 *     tags:
 *       - Message
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             oneOf:
 *               - required: [messageIds]
 *               - required: [expectedMessage]
 *             properties:
 *               expectedMessage:
 *                 type: object
 *                 required: [messageId, ackRevision]
 *                 properties:
 *                   messageId:
 *                     type: string
 *                     maxLength: 256
 *                   ackRevision:
 *                     type: string
 *                     pattern: '^[0-9a-f]{64}$'
 *               messageIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                   maxLength: 256
 *                 description: Array of exact control-free UTF-8 message IDs to acknowledge
 *     responses:
 *       200:
 *         description: Successfully acknowledged messages
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: success
 *       400:
 *         description: Invalid input or message not found
 *       409:
 *         description: The expected message is missing or has changed
 *       500:
 *         description: Internal server error
 */

/**
 * @exports
 * Route definition for acknowledging MessageBox messages.
 * This object is consumed by the Express route loader to register the endpoint.
 */
export default {
  type: 'post',
  path: '/acknowledgeMessage',
  get knex() {
    return runtimeDeps.knex
  },
  summary: 'Use this route to acknowledge a message has been received',
  parameters: {
    messageIds: ['3301']
  },
  exampleResponse: {
    status: 'success'
  },
  errors: [],

  /**
   * @function func
   * @description
   * Express route handler that processes a POST request to acknowledge messages.
   * Deletes messages from the database where:
   *   - recipient matches the authenticated identity key
   *   - messageId matches one or more of the provided IDs
   *
   * Returns:
   *   - 200 success if deletion occurs
   *   - 400 if no messages were found or input is invalid
   *   - 409 if the expected message is missing or changed
   *   - 500 on internal error
   *
   * @param {AcknowledgeRequest} req - Express request object containing auth and message IDs
   * @param {Response} res - Express response object
   * @returns {Promise<Response>} JSON response with status and optional error codes
   */
  func: async (req: AcknowledgeRequest, res: Response): Promise<Response> => {
    try {
      const { messageIds, expectedMessage } = req.body
      const identityKey = req.auth?.identityKey

      if (identityKey == null || identityKey.trim() === '') {
        return res.status(401).json({
          status: 'error',
          code: 'ERR_AUTHENTICATION_REQUIRED',
          description: 'Authentication required.'
        })
      }

      Logger.log('[SERVER] acknowledgeMessage request received.')
      const maxAcknowledgmentIds = readMessageBoxResourceConfig().maxAcknowledgmentIds

      // Never fall back to ID-only deletion for a malformed or mixed request.
      if (expectedMessage !== undefined) {
        if (
          messageIds !== undefined ||
          expectedMessage == null ||
          !isCanonicalMessageId(expectedMessage.messageId) ||
          typeof expectedMessage.ackRevision !== 'string' ||
          !/^[0-9a-f]{64}$/.test(expectedMessage.ackRevision)
        ) {
          return res.status(400).json({
            status: 'error',
            code: 'ERR_INVALID_EXPECTED_MESSAGE',
            description: 'Provide a message ID and revision without messageIds.'
          })
        }
        if (!(await acknowledgeIfCurrent(identityKey, expectedMessage))) {
          return res.status(409).json({
            status: 'error',
            code: 'ERR_MESSAGE_CHANGED',
            description: 'The expected message is missing or has changed.'
          })
        }
        return res.status(200).json({ status: 'success' })
      }

      // Validate request: must be a non-empty array of strings
      if (messageIds == null || (Array.isArray(messageIds) && messageIds.length === 0)) {
        return res.status(400).json({
          status: 'error',
          code: 'ERR_MESSAGE_ID_REQUIRED',
          description: 'Please provide the ID of the message(s) to acknowledge!'
        })
      }

      if (
        !Array.isArray(messageIds) ||
        (maxAcknowledgmentIds !== -1 && messageIds.length > maxAcknowledgmentIds) ||
        messageIds.some(id => !isCanonicalMessageId(id))
      ) {
        const maximumIds = maxAcknowledgmentIds === -1 ? '' : ` of at most ${maxAcknowledgmentIds}`
        return res.status(400).json({
          status: 'error',
          code: 'ERR_INVALID_MESSAGE_ID',
          description:
            `Message IDs must be a non-empty array${maximumIds} of exact, control-free ` +
            `strings no longer than ${MAX_MESSAGE_ID_BYTES} bytes each.`
        })
      }

      const uniqueMessageIds = [...new Set(messageIds)]

      // Delete acknowledged messages for this recipient from the database
      const deleted = await runtimeDeps
        .knex('messages')
        .where({ recipient: identityKey })
        .whereIn('messageId', uniqueMessageIds)
        .del()

      // No matching messages found
      if (deleted === 0) {
        return res.status(400).json({
          status: 'error',
          code: 'ERR_INVALID_ACKNOWLEDGMENT',
          description: 'Message not found!'
        })
      }

      // Deletion failed unexpectedly
      if (deleted < 0) {
        throw new Error('Deletion failed')
      }

      return res.status(200).json({ status: 'success' })
    } catch {
      Logger.error('[ERROR] Message acknowledgment failed.')
      return res.status(500).json({
        status: 'error',
        code: 'ERR_INTERNAL_ERROR',
        description: 'An internal error has occurred while acknowledging the message'
      })
    }
  }
}
