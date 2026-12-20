import mongoose from 'mongoose';
import Conversation from '#app/models/Conversation';
import User from '#app/models/User';
import { MAX_GROUP_PARTICIPANTS } from '#app/validations/conversation.validation';
import { HttpError } from '#app/services/auth.service';
import { findNonFriendIds } from '#app/services/friend.service';

const removeParticipant = (conversation, userId) => {
  conversation.participants = conversation.participants.filter(
    ({ userId: id }) => String(id) !== userId,
  );
  conversation.seenBy = conversation.seenBy.filter((id) => String(id) !== userId);
  conversation.unreadCounts?.delete(userId);
};

export const updateGroup = (conversationId, userId, change) =>
  mongoose.connection.transaction(async (session) => {
    const conversation = await Conversation.findOne({
      _id: conversationId,
      type: 'group',
      'participants.userId': userId,
    }).session(session);
    if (!conversation?.group) throw new HttpError(404, 'Group not found');

    const actorId = String(userId);
    const ownerId = String(conversation.group.ownerId ?? conversation.group.createdBy);
    const memberIds = new Set(conversation.participants.map(({ userId: id }) => String(id)));
    if (change.action !== 'leave' && ownerId !== actorId) {
      throw new HttpError(403, 'Only the group owner can make this change');
    }

    let removedUserId;
    switch (change.action) {
      case 'rename':
        conversation.group.name = change.name;
        break;
      case 'add-members': {
        const added = [...new Set(change.memberIds)].filter((id) => !memberIds.has(id));
        if (memberIds.size + added.length > MAX_GROUP_PARTICIPANTS) {
          throw new HttpError(400, `Group cannot exceed ${MAX_GROUP_PARTICIPANTS} participants`);
        }
        if (added.length && (await findNonFriendIds(userId, added, session)).length) {
          throw new HttpError(403, 'You can only add friends to the group');
        }
        if (added.length) conversation.participants.push(...added.map((id) => ({ userId: id })));
        break;
      }
      case 'remove-member':
        if (change.memberId === ownerId) throw new HttpError(409, 'The owner cannot be removed');
        if (!memberIds.has(change.memberId)) throw new HttpError(404, 'Group member not found');
        removedUserId = change.memberId;
        removeParticipant(conversation, removedUserId);
        break;
      case 'transfer-owner':
        if (
          !memberIds.has(change.memberId) ||
          !(await User.exists({ _id: change.memberId }).session(session))
        ) {
          throw new HttpError(404, 'Group member not found');
        }
        conversation.group.ownerId = change.memberId;
        break;
      case 'leave':
        if (actorId === ownerId && memberIds.size > 1) {
          throw new HttpError(409, 'Transfer ownership before leaving');
        }
        removedUserId = actorId;
        removeParticipant(conversation, removedUserId);
        break;
    }

    // Updating the conversation participates in the same write-conflict check as sending messages.
    conversation.group.revision = (conversation.group.revision ?? 0) + 1;
    await conversation.save({ session });
    return { conversation, removedUserId };
  });
