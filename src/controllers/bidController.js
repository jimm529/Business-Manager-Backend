import Bid from '../models/Bid.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import { finalizeBidAsOrder } from '../utils/finalizeBid.js';
import { formatINR, formatRate } from '../utils/currency.js';
import Lot from '../models/Lot.js';
import { emitToConversation } from '../socket.js';
import { bumpUnread, notifyConversationUpdate } from '../utils/unread.js';

/**
 * @desc    Get all bids for authenticated operator
 * @route   GET /api/bids
 * @access  Private (Operator)
 */
export const getBids = async (req, res, next) => {
  try {
    const operatorId = req.user._id || req.user.id;
    const { status, vendorId } = req.query;

    const query = { operator: operatorId };
    if (status && status !== 'all') query.status = status;
    if (vendorId) query.vendor = vendorId;

    const bids = await Bid.find(query)
      .populate('vendor', 'companyName vendorName location primaryMaterial status complianceLabel')
      .populate('lot', 'lotId title material quantity leadPurity status photos location')
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      data: bids,
      count: bids.length,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get active deals / negotiations for Operator Dashboard Card
 * @route   GET /api/bids/active-deals
 * @access  Private (Operator)
 */
export const getActiveDeals = async (req, res, next) => {
  try {
    const operatorId = req.user._id || req.user.id;

    // Fetch open bids for this operator (pending or countered)
    const bids = await Bid.find({
      operator: operatorId,
      status: { $in: ['pending', 'countered', 'open'] },
    })
      .populate('vendor', 'companyName vendorName location primaryMaterial status complianceLabel')
      .populate('lot', 'lotId title material quantity leadPurity status photos location')
      .sort({ updatedAt: -1 });

    // Format deals with pricePerMT and currentTurn resolution
    const deals = bids.map((b) => {
      // Resolve turn (single source of truth: currentTurn with status fallback for legacy records)
      let turn = b.currentTurn;
      if (!turn) {
        turn = b.status === 'countered' ? 'vendor' : 'operator';
      }

      const pricePerMT = Number((b.unitPricePerKg * 1000).toFixed(2));

      return {
        id: b._id,
        _id: b._id,
        lotId: b.lotId,
        lot: b.lot,
        batchTitle: b.batchTitle || `${b.lotId} - ${b.quantityMT} MT ${b.material}`,
        material: b.material,
        quantityMT: b.quantityMT,
        unitPricePerKg: b.unitPricePerKg,
        pricePerMT,
        amount: b.amount,
        status: b.status,
        currentTurn: turn,
        lastActionBy: b.lastActionBy || (turn === 'vendor' ? 'operator' : 'vendor'),
        notes: b.notes || '',
        history: b.history || [],
        updatedAt: b.updatedAt,
        createdAt: b.createdAt,
        vendor: b.vendor,
      };
    });

    return res.status(200).json({
      success: true,
      data: deals,
      totalCount: deals.length,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Submit a counter offer on an active deal
 * @route   POST /api/bids/:id/counter
 * @access  Private (Operator)
 */
export const counterBid = async (req, res, next) => {
  try {
    const operatorId = (req.user._id || req.user.id).toString();
    const { id } = req.params;
    const {
      proposedRate,
      unitPricePerKg,
      revisedQuantity,
      quantityMT,
      notes = '',
      expectedUpdatedAt,
    } = req.body;

    const numRate = Number(proposedRate ?? unitPricePerKg);
    const numQty = Number(revisedQuantity ?? quantityMT);

    // 1. Input Validation
    if (isNaN(numRate) || numRate <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Proposed rate (₹/kg) must be a positive number greater than 0.',
      });
    }

    if (isNaN(numQty) || numQty <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Revised quantity (MT) must be a positive number greater than 0.',
      });
    }

    const cleanNotes = (notes || '').trim();
    if (cleanNotes.length > 500) {
      return res.status(400).json({
        success: false,
        message: 'Notes / Terms cannot exceed 500 characters.',
      });
    }

    // 2. Fetch Bid & Ownership Verification
    const bid = await Bid.findById(id);
    if (!bid) {
      return res.status(404).json({ success: false, message: 'Deal not found.' });
    }

    if (bid.operator.toString() !== operatorId) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this deal.' });
    }

    // 3. Status & Turn Verification
    if (bid.status === 'accepted' || bid.status === 'declined') {
      return res.status(400).json({
        success: false,
        message: `This deal is no longer active (status: ${bid.status}).`,
      });
    }

    // The buyer may also revise their own latest proposal while it is still waiting on the seller
    const resolvedTurn = bid.currentTurn || (bid.status === 'countered' ? 'vendor' : 'operator');
    const isReviewingOwnProposal = bid.lastActionBy === 'operator';
    if (resolvedTurn !== 'operator' && !isReviewingOwnProposal) {
      return res.status(400).json({
        success: false,
        message: "It is currently the vendor's turn to respond to the pending order request.",
      });
    }

    // 4. Concurrency Check (Two people acting at the same time)
    if (expectedUpdatedAt) {
      const bidUpdatedTime = new Date(bid.updatedAt).getTime();
      const expectedTime = new Date(expectedUpdatedAt).getTime();
      if (Math.abs(bidUpdatedTime - expectedTime) > 1000) {
        return res.status(409).json({
          success: false,
          message: 'This deal was updated by the other party just now. The card has been refreshed with the latest order request.',
        });
      }
    }

    // 5. Lot Available Quantity Verification (if lot exists)
    let linkedLot = null;
    if (bid.lot) {
      linkedLot = await Lot.findById(bid.lot);
    }
    if (!linkedLot && bid.lotId) {
      linkedLot = await Lot.findOne({ lotId: bid.lotId });
    }

    if (linkedLot && linkedLot.quantity && numQty > linkedLot.quantity) {
      return res.status(400).json({
        success: false,
        message: `Revised quantity (${numQty} MT) cannot exceed the lot's available quantity (${linkedLot.quantity} MT).`,
      });
    }

    // 6. Recalculate Contract Total on Server (1 MT = 1000 kg)
    const calculatedAmount = Number((numQty * 1000 * numRate).toFixed(2));

    // 7. Ensure original offer is saved in history if history is empty
    if (!bid.history || bid.history.length === 0) {
      bid.history = [
        {
          proposedBy: bid.lastActionBy || 'vendor',
          unitPricePerKg: bid.unitPricePerKg,
          quantityMT: bid.quantityMT,
          amount: bid.amount,
          notes: bid.notes || '',
          createdAt: bid.createdAt || new Date(),
        },
      ];
    }

    // Append new counter turn
    bid.history.push({
      proposedBy: 'operator',
      unitPricePerKg: numRate,
      quantityMT: numQty,
      amount: calculatedAmount,
      notes: cleanNotes,
      createdAt: new Date(),
    });

    // Update Bid
    bid.unitPricePerKg = numRate;
    bid.quantityMT = numQty;
    bid.amount = calculatedAmount;
    bid.notes = cleanNotes;
    bid.lastActionBy = 'operator';
    bid.currentTurn = 'vendor';
    bid.status = 'countered';

    await bid.save();

    // 8. Update linked conversation & post counter message for vendor
    const conversation = await Conversation.findOne({
      operator: bid.operator,
      vendor: bid.vendor,
    });

    if (conversation) {
      const messageContent = `Counter offer submitted: ${formatRate(numRate)} for ${numQty} MT (${formatINR(calculatedAmount)} INR total).${cleanNotes ? ` Note: ${cleanNotes}` : ''}`;

      const message = await Message.create({
        conversation: conversation._id,
        sender: req.user._id,
        senderRole: 'operator',
        senderName: req.user.fullName || 'Operator',
        type: 'counter_offer',
        content: messageContent,
        bid: bid._id,
        readBy: [req.user._id],
      });

      conversation.lastMessage = message._id;
      conversation.lastMessageText = messageContent;
      conversation.lastMessageType = 'counter_offer';
      conversation.lastMessageAt = message.createdAt;
      bumpUnread(conversation, 'operator');
      await conversation.save();

      const populatedMessage = await Message.findById(message._id).populate('bid');
      emitToConversation(conversation._id.toString(), 'new_message', populatedMessage);
      emitToConversation(conversation._id.toString(), 'bid_updated', bid);
      await notifyConversationUpdate(conversation, populatedMessage);
    }

    return res.status(200).json({
      success: true,
      message: `Counter offer sent successfully: ${formatRate(numRate)} for ${numQty} MT (${formatINR(calculatedAmount)}).`,
      data: bid,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Accept a bid/offer
 * @route   POST /api/bids/:id/accept
 * @access  Private (Operator)
 */
export const acceptBid = async (req, res, next) => {
  try {
    const operatorId = (req.user._id || req.user.id).toString();
    const bid = await Bid.findById(req.params.id);

    if (!bid) {
      return res.status(404).json({ success: false, message: 'Order request not found' });
    }

    if (bid.operator.toString() !== operatorId) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this order request' });
    }

    if (bid.status === 'accepted' || bid.status === 'declined') {
      return res.status(400).json({ success: false, message: `Deal is already ${bid.status}.` });
    }

    // The buyer accepts what the seller proposed; their own pending proposal is accepted by the seller
    const resolvedTurn = bid.currentTurn || (bid.status === 'countered' ? 'vendor' : 'operator');
    if (resolvedTurn !== 'operator') {
      return res.status(400).json({
        success: false,
        message: "It is currently the vendor's turn to respond to this order request.",
      });
    }

    bid.status = 'accepted';
    bid.currentTurn = null;
    bid.lastActionBy = 'operator';
    await bid.save();

    const { order, transaction } = await finalizeBidAsOrder({
      bid,
      actor: { userId: req.user._id, role: 'operator', name: req.user.fullName || 'Operator' },
    });

    return res.status(200).json({
      success: true,
      message: 'Order accepted successfully',
      data: bid,
      order,
      transaction,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Decline a bid/offer
 * @route   POST /api/bids/:id/decline
 * @access  Private (Operator)
 */
export const declineBid = async (req, res, next) => {
  try {
    const operatorId = (req.user._id || req.user.id).toString();
    const { id } = req.params;
    const { reason = '', expectedUpdatedAt } = req.body;

    const bid = await Bid.findById(id);

    if (!bid) {
      return res.status(404).json({ success: false, message: 'Order request not found' });
    }

    if (bid.operator.toString() !== operatorId) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this order request' });
    }

    if (bid.status === 'accepted' || bid.status === 'declined') {
      return res.status(400).json({ success: false, message: `Deal is already ${bid.status}.` });
    }

    const resolvedTurn = bid.currentTurn || (bid.status === 'countered' ? 'vendor' : 'operator');
    if (resolvedTurn !== 'operator') {
      return res.status(400).json({
        success: false,
        message: "It is currently the vendor's turn to respond to this deal.",
      });
    }

    // Concurrency Check
    if (expectedUpdatedAt) {
      const bidUpdatedTime = new Date(bid.updatedAt).getTime();
      const expectedTime = new Date(expectedUpdatedAt).getTime();
      if (Math.abs(bidUpdatedTime - expectedTime) > 1000) {
        return res.status(409).json({
          success: false,
          message: 'This deal was updated by the vendor just now. The page has been refreshed.',
        });
      }
    }

    const cleanReason = (reason || '').trim();
    if (cleanReason.length > 500) {
      return res.status(400).json({
        success: false,
        message: 'Decline reason cannot exceed 500 characters.',
      });
    }

    bid.status = 'declined';
    bid.currentTurn = null;
    bid.lastActionBy = 'operator';
    bid.declineReason = cleanReason;

    await bid.save();

    const conversation = await Conversation.findOne({
      operator: bid.operator,
      vendor: bid.vendor,
    });

    if (conversation) {
      const messageContent = `❌ Order Declined: Order request of ${formatINR(bid.amount)} for ${bid.quantityMT} MT (${bid.lotId}) was declined${cleanReason ? ` (Reason: "${cleanReason}")` : ''}.`;

      const message = await Message.create({
        conversation: conversation._id,
        sender: req.user._id,
        senderRole: 'operator',
        senderName: req.user.fullName || 'Operator',
        type: 'text',
        content: messageContent,
        bid: bid._id,
        readBy: [req.user._id],
      });

      conversation.lastMessage = message._id;
      conversation.lastMessageText = message.content;
      conversation.lastMessageAt = message.createdAt;
      bumpUnread(conversation, 'operator');
      await conversation.save();

      const populatedMessage = await Message.findById(message._id).populate('bid');
      emitToConversation(conversation._id.toString(), 'new_message', populatedMessage);
      emitToConversation(conversation._id.toString(), 'bid_updated', bid);
      await notifyConversationUpdate(conversation, populatedMessage);
    }

    return res.status(200).json({
      success: true,
      message: 'Order declined successfully.',
      data: bid,
    });
  } catch (error) {
    next(error);
  }
};
