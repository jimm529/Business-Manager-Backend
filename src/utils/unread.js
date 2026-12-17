import User from '../models/User.js';
import { emitToUser } from '../socket.js';

/**
 * Adds one unread message to the side that did NOT write the message.
 * Call it before saving the conversation.
 */
export const bumpUnread = (conversation, senderRole) => {
  if (String(senderRole).toLowerCase() === 'vendor') {
    conversation.unreadCountOperator = (conversation.unreadCountOperator || 0) + 1;
  } else {
    conversation.unreadCountVendor = (conversation.unreadCountVendor || 0) + 1;
  }
};

/**
 * Tells both people of a conversation that its list entry changed (new last message, new unread count),
 * so an open Messages list can reload by itself.
 */
export const notifyConversationUpdate = async (conversation, lastMessage) => {
  const vendorId = String(conversation.vendor?._id || conversation.vendor);
  const payload = {
    conversationId: String(conversation._id),
    lastMessage,
    lastMessageAt: conversation.lastMessageAt,
  };

  emitToUser(String(conversation.operator), 'conversation_updated', payload);

  const vendorUsers = await User.find({ role: 'vendor', vendor: vendorId }).select('_id').lean();
  vendorUsers.forEach((u) => emitToUser(String(u._id), 'conversation_updated', payload));
};

/**
 * Marks a conversation as read for the person looking at it: their unread counter goes back to zero
 * and every message of the other side lists them as a reader.
 */
export const markConversationReadFor = async (Conversation, Message, conversationId, user, isVendor) => {
  const field = isVendor ? 'unreadCountVendor' : 'unreadCountOperator';
  await Conversation.updateOne({ _id: conversationId }, { $set: { [field]: 0 } });
  await Message.updateMany(
    { conversation: conversationId, readBy: { $ne: user._id } },
    { $addToSet: { readBy: user._id } }
  );
};
