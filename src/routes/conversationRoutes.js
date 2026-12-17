import express from 'express';
import {
  getConversations,
  getConversationById,
  getOrCreateConversation,
  uploadConversationDocument,
} from '../controllers/conversationController.js';
import {
  getMessages,
  sendMessage,
  markConversationRead,
} from '../controllers/messageController.js';
import { protect, requirePermission, requireModule } from '../middleware/authMiddleware.js';
import { MODULES } from '../config/modules.js';
import { uploadConversationDocumentMiddleware } from '../middleware/uploadMiddleware.js';
import { PERMISSIONS } from '../config/permissions.js';

const router = express.Router();

// All conversation & message routes require authentication
router.use(protect, requireModule(MODULES.MESSAGES));

router.route('/')
  .get(requirePermission(PERMISSIONS.MESSAGES_READ), getConversations);

router.route('/vendor/:vendorId')
  .post(requirePermission(PERMISSIONS.MESSAGES_SEND), getOrCreateConversation);

router.route('/:id')
  .get(requirePermission(PERMISSIONS.MESSAGES_READ), getConversationById);

router.post(
  '/:id/documents',
  requirePermission(PERMISSIONS.MESSAGES_SEND),
  uploadConversationDocumentMiddleware,
  uploadConversationDocument
);

router.patch('/:id/read', requirePermission(PERMISSIONS.MESSAGES_READ), markConversationRead);

router.route('/:id/messages')
  .get(requirePermission(PERMISSIONS.MESSAGES_READ), getMessages)
  .post(requirePermission(PERMISSIONS.MESSAGES_SEND), sendMessage);

export default router;

