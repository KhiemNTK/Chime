import { getConversationPermissions } from '#app/modules/authorization/permissions.service';
import {
  getMessageContext,
  getMessages,
  searchGroupMessages,
  searchMessages,
} from '#app/modules/messages/message-query.controller';
import { authenticatedUser, authenticatedSessionId } from '#app/modules/auth/auth.middleware';
import { acknowledgeMessages } from '#app/modules/messages/message-receipt.service';
import { acknowledgeMessagesSchema } from '#app/modules/messages/dto/message-receipt.dto';
import { Router } from 'express';
import {
  callHistoryCursorParam,
  seeMissedCallsSchema,
} from '#app/modules/voice/dto/call-history.dto';
import { conversationMuteSchema } from '#app/modules/notifications/dto/notification.dto';
import { rateLimit } from 'express-rate-limit';
import {
  downloadAttachment,
  startAttachmentUpload,
} from '#app/modules/attachments/attachment.controller';
import {
  createConversation,
  getConversation,
  getConversations,
  markAsSeen,
  manageGroup,
  validateCreateConversation,
} from '#app/modules/conversations/conversation.controller';
import { checkGroupFriendship } from '#app/modules/friends/friend.middleware';
import { deleteMessage, editMessage } from '#app/modules/messages/message.controller';
import {
  getConversationMute,
  setConversationMute,
} from '#app/modules/notifications/push-subscription.service';
import { objectIdSchema } from '#app/shared/identifiers';
import { submitReport } from '#app/modules/moderation/moderation.controller';
import { listVoiceCalls, seeMissedCalls } from '#app/modules/voice/call-history.service';
import { createChannel, listChannels, updateChannel } from '#app/modules/channels/channel.service';
import { createChannelSchema, updateChannelSchema } from '#app/modules/channels/dto/channel.dto';
import {
  notifyChannelDirectory,
  publishChannelChanges,
} from '#app/modules/channels/channel.events';
import scheduledMessageRouter from '#app/modules/scheduled-messages/scheduled-message.routes';
import { conversationSyncSchema } from '#app/modules/sync/dto/conversation-sync.dto';
import { syncConversation } from '#app/modules/sync/conversation-sync.service';

const router = Router();
router.get(
  '/:conversationId/sync',
  rateLimit({
    windowMs: 60_000,
    limit: 120,
    keyGenerator: (req) => String(authenticatedUser(req)._id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  }),
  async (req, res) => {
    const { cursor } = conversationSyncSchema.parse(req.query);
    const result = await syncConversation(
      objectIdSchema.parse(req.params.conversationId),
      authenticatedUser(req)._id,
      cursor,
    );
    res.set('Cache-Control', 'no-store').json(result);
  },
);
router.post(
  '/:conversationId/receipts',
  rateLimit({
    windowMs: 60_000,
    limit: 240,
    keyGenerator: (req) => authenticatedSessionId(req),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  }),
  async (req, res) => {
    const result = await acknowledgeMessages(
      objectIdSchema.parse(req.params.conversationId),
      authenticatedUser(req)._id,
      authenticatedSessionId(req),
      acknowledgeMessagesSchema.parse(req.body),
    );
    res.set('Cache-Control', 'no-store').json(result);
  },
);
router.use('/:conversationId/scheduled-messages', scheduledMessageRouter);
const limitGroupSearch = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many group searches. Try again shortly.' },
});
const limitReports = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many reports. Try again later.' },
});
const limitUploads = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many upload attempts. Try again later.' },
});

const limitChannelWrites = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 45,
  keyGenerator: (req) => String(authenticatedUser(req)._id),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many channel changes. Try again later.' },
});

router.post('/', validateCreateConversation, checkGroupFriendship, createConversation);
router.get('/', getConversations);
router.get('/:conversationId', getConversation);
router.get('/:conversationId/permissions', async (req, res) => {
  const user = authenticatedUser(req);
  res.set('Cache-Control', 'no-store').json({
    permissions: await getConversationPermissions(
      { id: user._id, role: user.role },
      objectIdSchema.parse(req.params.conversationId),
    ),
  });
});
router.get('/:conversationId/channels', async (req, res) => {
  const groupId = objectIdSchema.parse(req.params.conversationId);
  res
    .set('Cache-Control', 'no-store')
    .json(await listChannels(groupId, authenticatedUser(req)._id));
});
router.post('/:conversationId/channels', limitChannelWrites, async (req, res) => {
  const groupId = objectIdSchema.parse(req.params.conversationId);
  const { channel, members } = await createChannel(
    groupId,
    authenticatedUser(req)._id,
    createChannelSchema.parse(req.body),
  );
  notifyChannelDirectory(groupId, members);
  res.status(201).json({ channel });
});
router.patch('/:conversationId/channels/:channelId', limitChannelWrites, async (req, res) => {
  const groupId = objectIdSchema.parse(req.params.conversationId);
  const channelId = objectIdSchema.parse(req.params.channelId);
  const { channel, change } = await updateChannel(
    groupId,
    channelId,
    authenticatedUser(req)._id,
    updateChannelSchema.parse(req.body),
  );
  publishChannelChanges(groupId, [change]);
  res.json({ channel });
});
router.get('/:conversationId/calls', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const cursor = callHistoryCursorParam.parse(req.query.cursor);
  return res
    .set('Cache-Control', 'no-store')
    .json(await listVoiceCalls(conversationId, authenticatedUser(req)._id, cursor));
});
router.patch('/:conversationId/calls/seen', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { throughId } = seeMissedCallsSchema.parse(req.body);
  await seeMissedCalls(conversationId, authenticatedUser(req)._id, throughId);
  return res.sendStatus(204);
});
router.get('/:conversationId/messages', getMessages);
router.get('/:conversationId/messages/search', searchMessages);
router.get('/:conversationId/channels/search', limitGroupSearch, searchGroupMessages);
router.get('/:conversationId/messages/:messageId/context', getMessageContext);
router.patch('/:conversationId/messages/:messageId', editMessage);
router.delete('/:conversationId/messages/:messageId', deleteMessage);
router.post('/:conversationId/messages/:messageId/reports', limitReports, submitReport);
router.post('/:conversationId/attachments', limitUploads, startAttachmentUpload);
router.get('/:conversationId/messages/:messageId/attachment', downloadAttachment);
router.patch('/:conversationId/seen', markAsSeen);
router.get('/:conversationId/notifications', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  return res
    .set('Cache-Control', 'no-store')
    .json(await getConversationMute(conversationId, authenticatedUser(req)._id));
});
router.patch('/:conversationId/notifications', async (req, res) => {
  const conversationId = objectIdSchema.parse(req.params.conversationId);
  const { muted } = conversationMuteSchema.parse(req.body);
  return res.json(await setConversationMute(conversationId, authenticatedUser(req)._id, muted));
});
router.patch('/:conversationId/group', manageGroup);

export default router;
