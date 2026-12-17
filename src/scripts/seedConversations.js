import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'dns';
import User from '../models/User.js';
import Vendor from '../models/Vendor.js';
import Bid from '../models/Bid.js';
import Lot from '../models/Lot.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import { formatINR, formatRate } from '../utils/currency.js';

try {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch (e) {}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../.env'), override: true });

const HOUR = 3600000;
const SEED_TAG = '[SEED_CONVERSATIONS]';

// Public sample files so the Download button has something real to open
const SAMPLE_DOCUMENTS = [
  {
    name: 'Lead Purity Certificate.pdf',
    url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
    contentType: 'application/pdf',
    size: 2411724,
  },
  {
    name: 'Liability Insurance.pdf',
    url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
    contentType: 'application/pdf',
    size: 876544,
  },
];

/**
 * Seed script for the Messages screens.
 *
 * Builds one conversation per supplier the operator already has deals with (run `npm run seed:deals`
 * first). Every message is written from that deal's real offer history, so the in-chat bid cards
 * open a real, answerable deal.
 *
 * Flags:
 *   --clean / --cleanup : remove everything this script created
 */
const run = async () => {
  const isCleanOnly = process.argv.includes('--clean') || process.argv.includes('--cleanup');

  const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
  if (nodeEnv === 'production') {
    console.error('SAFETY ERROR: Seed script cannot run when NODE_ENV is "production"!');
    process.exit(1);
  }
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('Database connection URI missing from environment');
    process.exit(1);
  }
  if (mongoUri.toLowerCase().includes('production')) {
    console.error('SAFETY ERROR: Seed script cannot run on a production database URI!');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  const dbName = mongoose.connection.name;
  console.log(`[Safety Check] Connected to database: "${dbName}" (NODE_ENV: "${nodeEnv}")`);
  if (dbName.toLowerCase().includes('production')) {
    console.error(`SAFETY ERROR: Database name "${dbName}" contains "production". Aborting.`);
    await mongoose.disconnect();
    process.exit(1);
  }

  try {
    const removeSeeded = async () => {
      const messages = await Message.deleteMany({ isSeedData: true });
      const conversations = await Conversation.deleteMany({ isSeedData: true });
      await Bid.deleteMany({ notes: { $regex: /\[SEED_CONVERSATIONS\]/ } });
      // Sample documents added to conversations that were already there
      await Conversation.updateMany(
        {},
        { $pull: { documents: { name: { $in: SAMPLE_DOCUMENTS.map((doc) => doc.name) }, url: SAMPLE_DOCUMENTS[0].url } } }
      );
      return { messages: messages.deletedCount, conversations: conversations.deletedCount };
    };

    if (isCleanOnly) {
      const removed = await removeSeeded();
      console.log(`Removed ${removed.conversations} seeded conversation(s) and ${removed.messages} message(s).`);
      return;
    }

    let operator = await User.findOne({
      role: 'operator',
      $or: [{ fullName: { $regex: /^jimmy$/i } }, { email: { $regex: /jimmy/i } }],
    });
    if (!operator) {
      operator = await User.findOne({ role: 'operator' });
    }
    if (!operator) {
      console.error('No operator user found. Register an operator first.');
      process.exit(1);
    }
    console.log(`Operator: "${operator.fullName}" (${operator.email})`);

    // Start fresh so the script can be run again safely
    const removed = await removeSeeded();
    if (removed.conversations > 0) {
      console.log(`Replaced ${removed.conversations} earlier seeded conversation(s).`);
    }

    const bids = await Bid.find({ operator: operator._id }).sort({ createdAt: 1 });
    if (bids.length === 0) {
      console.error('This operator has no deals yet. Run "npm run seed:deals" first, then run this again.');
      process.exit(1);
    }

    // One conversation per supplier
    const byVendor = new Map();
    for (const bid of bids) {
      const key = String(bid.vendor);
      if (!byVendor.has(key)) byVendor.set(key, []);
      byVendor.get(key).push(bid);
    }

    let index = 0;
    let documentsGiven = false;
    let offersCreated = 0;
    for (const [vendorId, vendorBids] of byVendor) {
      const vendor = await Vendor.findById(vendorId);
      if (!vendor) continue;

      // Messages from the supplier need a user id; use the supplier's own login when there is one
      const vendorUser = await User.findOne({ role: 'vendor', vendor: vendor._id });
      const vendorSender = vendorUser ? vendorUser._id : operator._id;
      const vendorName = vendor.leadManagerName || vendor.vendorName || vendor.companyName || 'Vendor';

      const existing = await Conversation.findOne({ operator: operator._id, vendor: vendor._id });
      if (existing) {
        // Keep the real conversation; add the deals' bid cards it is missing, and sample documents if it has none.
        let added = 0;
        // Make sure there is one offer waiting for the buyer, so Accept / Counter can be tried.
        const waiting = (b) => ['pending', 'open'].includes(b.status) && b.currentTurn === 'operator';
        if (!vendorBids.some(waiting) && offersCreated < 2) {
          const lot = await Lot.findOne({ vendor: vendor._id, quantity: { $gt: 0 } });
          if (lot) {
            const fresh = await Bid.create({
              vendor: vendor._id,
              operator: operator._id,
              lot: lot._id,
              lotId: lot.lotId,
              batchTitle: lot.title || `${lot.lotId} - ${lot.quantity} MT ${lot.material}`,
              material: lot.material,
              quantityMT: lot.quantity,
              unitPricePerKg: lot.pricePerKg,
              status: 'pending',
              currentTurn: 'operator',
              lastActionBy: 'vendor',
              notes: `${SEED_TAG} Offer from the supplier, waiting for the buyer.`,
              isSeedData: true,
            });
            vendorBids.push(fresh);
            offersCreated += 1;
          }
        }
        for (const bid of vendorBids) {
          const waitingForBuyer = ['pending', 'open'].includes(bid.status) && bid.currentTurn === 'operator';
          const alreadyThere = await Message.exists({ conversation: existing._id, bid: bid._id, type: 'bid_received' });
          if (!waitingForBuyer || alreadyThere) continue;
          const latest = (bid.history || []).filter((h) => h.proposedBy === 'vendor').pop();
          const message = await Message.create({
            conversation: existing._id,
            sender: vendorSender,
            senderRole: 'vendor',
            senderName: vendorName,
            type: 'bid_received',
            content: `New bid received: ${formatRate(bid.unitPricePerKg)} for ${bid.quantityMT} MT (${formatINR(bid.amount)} total).${latest && latest.notes ? ` ${latest.notes}.` : ''}`,
            bid: bid._id,
            readBy: [vendorSender],
            isSeedData: true,
          });
          existing.lastMessage = message._id;
          existing.lastMessageText = message.content;
          existing.lastMessageType = 'bid_received';
          existing.lastMessageAt = message.createdAt;
          existing.unreadCountOperator = (existing.unreadCountOperator || 0) + 1;
          added += 1;
        }
        if (existing.documents.length === 0 && !documentsGiven) {
          SAMPLE_DOCUMENTS.forEach((doc) => existing.documents.push({
            ...doc,
            uploadedBy: vendorSender,
            uploadedByName: vendorName,
            uploadedAt: new Date(Date.now() - 20 * HOUR),
          }));
          documentsGiven = true;
        }
        await existing.save();
        console.log(`[Updated] ${vendor.companyName}: ${added} new bid card(s) added to the existing conversation.`);
        continue;
      }

      const specs = [];
      let clock = Date.now() - (vendorBids.length * 30 + 12) * HOUR;
      const tick = (hours) => {
        clock += hours * HOUR;
        return new Date(clock);
      };

      for (const bid of vendorBids) {
        specs.push({
          from: 'vendor',
          type: 'text',
          content: `Hello, this is ${vendorName} about batch ${bid.lotId}: ${bid.quantityMT} MT of ${bid.material}.`,
          createdAt: tick(1),
        });

        const history = bid.history || [];
        history.forEach((entry, i) => {
          const isLast = i === history.length - 1;
          const text = `${formatRate(entry.unitPricePerKg)} for ${entry.quantityMT} MT (${formatINR(entry.amount)} total).${entry.notes ? ` ${entry.notes}.` : ''}`;
          if (entry.proposedBy === 'vendor') {
            const openForBuyer = isLast && ['pending', 'open'].includes(bid.status) && bid.currentTurn === 'operator';
            specs.push({
              from: 'vendor',
              type: openForBuyer ? 'bid_received' : 'text',
              content: openForBuyer ? `New bid received: ${text}` : `Our offer: ${text}`,
              bid: openForBuyer ? bid._id : null,
              createdAt: entry.createdAt || tick(1),
            });
          } else {
            specs.push({
              from: 'operator',
              type: 'counter_offer',
              content: `Counter offer submitted: ${text}`,
              bid: bid._id,
              createdAt: entry.createdAt || tick(1),
            });
          }
        });

        if (bid.status === 'declined') {
          specs.push({
            from: 'operator',
            type: 'text',
            content: `Order declined: ${bid.lotId} was declined${bid.declineReason ? ` (Reason: "${bid.declineReason}")` : ''}.`,
            createdAt: tick(1),
          });
        }
      }
      specs.sort((a, b) => a.createdAt - b.createdAt);

      const conversation = await Conversation.create({
        operator: operator._id,
        vendor: vendor._id,
        lotTitle: vendorBids[vendorBids.length - 1].batchTitle || '',
        documents: index === 0 && !documentsGiven
          ? SAMPLE_DOCUMENTS.map((doc) => ({
              ...doc,
              uploadedBy: vendorSender,
              uploadedByName: vendorName,
              uploadedAt: new Date(Date.now() - 20 * HOUR),
            }))
          : [],
        lastMessageText: 'Conversation started',
        lastMessageAt: new Date(),
        isSeedData: true,
      });

      let last = null;
      for (const spec of specs) {
        const fromVendor = spec.from === 'vendor';
        last = await Message.create({
          conversation: conversation._id,
          sender: fromVendor ? vendorSender : operator._id,
          senderRole: spec.from,
          senderName: fromVendor ? vendorName : operator.fullName || 'Operator',
          type: spec.type,
          content: spec.content,
          bid: spec.bid || null,
          readBy: [fromVendor ? vendorSender : operator._id],
          createdAt: spec.createdAt,
          updatedAt: spec.createdAt,
          isSeedData: true,
        });
      }

      // The first conversation shows as unread so the highlighted row and bell dot can be checked
      conversation.lastMessage = last._id;
      conversation.lastMessageText = last.content;
      conversation.lastMessageType = last.type;
      conversation.lastMessageAt = last.createdAt;
      conversation.unreadCountOperator = last.senderRole === 'vendor' ? specs.filter((s) => s.from === 'vendor').slice(-2).length : 0;
      await conversation.save();

      console.log(`[Created] ${vendor.companyName}: ${specs.length} message(s), ${vendorBids.length} deal(s), unread ${conversation.unreadCountOperator}`);
      index += 1;
    }

    console.log('\nSeed finished. Open the Messages tab to see the conversations.');
  } catch (err) {
    console.error('Error during seed operation:', err);
  } finally {
    await mongoose.disconnect();
  }
};

run();
