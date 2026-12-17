import mongoose from 'mongoose';

const conversationSchema = new mongoose.Schema(
  {
    operator: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Operator is required'],
      index: true,
    },
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
      required: [true, 'Vendor is required'],
      index: true,
    },
    lastMessage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
    },
    // Batch / lot the latest order was placed on, shown under the vendor name in the list
    lotTitle: {
      type: String,
      default: '',
      trim: true,
    },
    // Documents shared in this thread (certificates, insurance, manifests...)
    documents: [
      {
        name: { type: String, required: true, trim: true },
        url: { type: String, required: true, trim: true },
        contentType: { type: String, default: '' },
        size: { type: Number, default: 0 },
        uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        uploadedByName: { type: String, default: '' },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],
    lastMessageText: {
      type: String,
      default: '',
      trim: true,
    },
    lastMessageType: {
      type: String,
      enum: ['text', 'bid_received', 'counter_offer', 'order_received', 'system'],
      default: 'text',
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    unreadCountOperator: {
      type: Number,
      default: 0,
    },
    unreadCountVendor: {
      type: Number,
      default: 0,
    },
    isSeedData: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index to ensure 1 conversation per operator & vendor pair
conversationSchema.index({ operator: 1, vendor: 1 }, { unique: true });

export const Conversation = mongoose.model('Conversation', conversationSchema);
export default Conversation;
