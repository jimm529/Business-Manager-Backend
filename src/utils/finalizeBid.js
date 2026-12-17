import Order from '../models/Order.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import { emitToConversation } from '../socket.js';
import { bumpUnread, notifyConversationUpdate } from './unread.js';
import { formatINR } from './currency.js';

/**
 * Summary of an accepted order request for the "Offer Accepted" confirmation.
 * Pure function: everything comes from the order and the request it was created from.
 */
export const buildTransaction = (order, bid) => {
  const orderNumber = String(order.orderId || '').replace(/\D/g, '');
  const lotLabel = String(bid.lotId || '').replace(/^#/, '');
  const lotKey = lotLabel.replace(/\D/g, '') || lotLabel.replace(/[^a-zA-Z0-9]/g, '');

  return {
    transactionId: `#TX-${lotKey}-${orderNumber}`,
    orderId: String(order.orderId || '').replace(/^#/, ''),
    orderRecordId: order._id,
    itemDetail: `${bid.material} (Batch #${lotLabel})`,
    quantity: `${Number(bid.quantityMT * 1000).toLocaleString('en-IN')} kg`,
    agreedRate: `${formatINR(bid.unitPricePerKg)} / kg`,
    totalContractValue: formatINR(bid.amount),
    status: 'Finalized',
  };
};

const generateOrderId = async () => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = `#ORD-${Math.floor(1000 + Math.random() * 9000)}`;
    if (!(await Order.findOne({ orderId: candidate }).select('_id'))) return candidate;
  }
  return `#ORD-${Math.floor(10000 + Math.random() * 90000)}`;
};

/**
 * Turns an accepted order request into a confirmed order (once), posts the confirmation into the
 * conversation thread and returns the order together with the transaction summary.
 *
 * @param {Object} params
 * @param {Object} params.bid        the accepted order request (already marked accepted)
 * @param {Object} params.actor      { userId, role: 'operator' | 'vendor', name }
 * @param {string} [params.notes]
 */
export const finalizeBidAsOrder = async ({ bid, actor, notes = '' }) => {
  let order = await Order.findOne({ bid: bid._id });

  if (!order) {
    order = await Order.create({
      orderId: await generateOrderId(),
      operator: bid.operator,
      vendor: bid.vendor,
      commodity: bid.material,
      quantity: bid.quantityMT,
      unit: 'MT',
      status: 'Processing',
      value: bid.amount,
      currency: bid.currency || 'INR',
      batchId: bid.lotId || '',
      bid: bid._id,
      finalizedAt: new Date(),
      notes: notes || 'Order confirmed after the offer was accepted.',
    });
  }

  const transaction = buildTransaction(order, bid);

  const conversation = await Conversation.findOne({ operator: bid.operator, vendor: bid.vendor });
  if (conversation) {
    const message = await Message.create({
      conversation: conversation._id,
      sender: actor.userId,
      senderRole: actor.role,
      senderName: actor.name || (actor.role === 'vendor' ? 'Vendor' : 'Operator'),
      type: 'system',
      content: `Offer accepted! Order ${order.orderId} has been finalized and moved to fulfillment.`,
      bid: bid._id,
      readBy: [actor.userId],
    });

    conversation.lastMessage = message._id;
    conversation.lastMessageText = message.content;
    conversation.lastMessageType = 'system';
    conversation.lastMessageAt = message.createdAt || new Date();
    bumpUnread(conversation, actor.role);
    await conversation.save();

    const populated = await Message.findById(message._id).populate('bid');
    emitToConversation(conversation._id.toString(), 'new_message', populated);
    emitToConversation(conversation._id.toString(), 'bid_updated', bid);
    await notifyConversationUpdate(conversation, populated);
  }

  return { order, transaction };
};

export default finalizeBidAsOrder;
