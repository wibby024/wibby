import { Router, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ObjectId } from 'mongodb';
import { requireAuth } from '../middleware/auth.js';
import { getDb } from '../lib/mongodb.js';
import { getIo } from '../socket/index.js';
import { 
  MEDIA_LIMITS, 
  determineMediaType, 
  validateFileSize, 
  sanitizeFileName 
} from '../config/media.js';
import { getStorageProvider, pipeStreamSafe } from '../services/storage/index.js';
import { serializeMessage } from '../utils/serializer.js';
import { getNextMessageSeq } from '../utils/sequence.js';

const router = Router({ mergeParams: true });

// Stream multipart uploads to OS temp disk instead of buffering up to 50MB in Node RAM
const uploadDir = path.join(os.tmpdir(), 'wibby-uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.tmp`)
  }),
  limits: {
    fileSize: MEDIA_LIMITS.MAX_TOTAL_FILE_SIZE,
    files: 1
  }
});

// Middleware to verify conversation membership
async function verifyMembership(req: Request, res: Response, next: any) {
  try {
    const conversationId = req.params.conversationId as string;
    const user = (req as any).user;
    const db = getDb();

    if (!ObjectId.isValid(conversationId)) {
      return res.status(400).json({ error: 'Invalid conversation ID' });
    }

    const conversation = await db.collection('conversations').findOne(
      { _id: new ObjectId(conversationId) },
      { projection: { _id: 1, members: 1 } }
    );

    if (!conversation) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    if (!conversation.members.includes(user.uid)) {
      return res.status(403).json({ error: 'Not authorized for this conversation' });
    }

    (req as any).conversation = conversation;
    next();
  } catch (error) {
    console.error('Membership verification error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

router.use(requireAuth);
router.use(verifyMembership);

/**
 * POST /api/conversations/:conversationId/media
 * Uploads an image, video, or document file, stores it, creates a MongoDB message, and broadcasts it.
 */
router.post('/', upload.single('file'), async (req: Request, res: Response) => {
  const conversationId = req.params.conversationId as string;
  const user = (req as any).user;
  const db = getDb();
  const storage = getStorageProvider();
  let uploadedKey: string | null = null;
  const tempFilePath = req.file?.path;

  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file provided' });
    }

    const { originalname, mimetype, size } = req.file;
    const clientMessageId = req.body.clientMessageId as string | undefined;
    const rawCaption = typeof req.body.caption === 'string' ? req.body.caption.trim().slice(0, 2000) : '';
    let parsedE2ee: { ciphertext: string; iv: string; version: number; senderPub?: string; recipientPub?: string } | null = null;
    if (req.body.e2ee) {
      try {
        const rawE2ee = typeof req.body.e2ee === 'string' ? JSON.parse(req.body.e2ee) : req.body.e2ee;
        if (rawE2ee && typeof rawE2ee.ciphertext === 'string' && rawE2ee.ciphertext && typeof rawE2ee.iv === 'string' && rawE2ee.iv) {
          parsedE2ee = {
            ciphertext: rawE2ee.ciphertext,
            iv: rawE2ee.iv,
            version: typeof rawE2ee.version === 'number' ? rawE2ee.version : 1,
            ...(typeof rawE2ee.senderPub === 'string' ? { senderPub: rawE2ee.senderPub } : {}),
            ...(typeof rawE2ee.recipientPub === 'string' ? { recipientPub: rawE2ee.recipientPub } : {})
          };
        }
      } catch {
        parsedE2ee = null;
      }
    }
    const caption = parsedE2ee ? '[Encrypted Message]' : rawCaption;
    const replyToMessageId = req.body.replyToMessageId as string | undefined;
    const forwardedFromMessageId = req.body.forwardedFromMessageId as string | undefined;

    const duration = req.body.duration !== undefined ? parseFloat(req.body.duration) : undefined;
    let waveform: number[] | undefined = undefined;
    if (req.body.waveform) {
      try {
        const parsed = typeof req.body.waveform === 'string' ? JSON.parse(req.body.waveform) : req.body.waveform;
        if (Array.isArray(parsed)) {
          waveform = parsed.map(n => typeof n === 'number' && !isNaN(n) ? Number(Math.max(0, Math.min(1, n)).toFixed(3)) : 0);
        }
      } catch {
        waveform = undefined;
      }
    }

    // Idempotency check: If message already exists for this clientMessageId, return it
    if (clientMessageId) {
      const existingMsg = await db.collection('messages').findOne({
        clientMessageId,
        senderId: user.uid
      });
      if (existingMsg) {
        const serializedExisting = serializeMessage(existingMsg);
        return res.status(200).json({ message: serializedExisting });
      }
    }

    // 1. Determine media type (image | video | file)
    const mediaType = determineMediaType(mimetype, originalname);
    if (!mediaType) {
      return res.status(400).json({ 
        error: 'Unsupported file type. Please upload a supported image, video, or document.' 
      });
    }

    // 2. Validate file size according to media type
    const sizeValidation = validateFileSize(mediaType, size);
    if (!sizeValidation.valid) {
      return res.status(400).json({ error: sizeValidation.error });
    }

    // 3. Sanitize file name and generate partition key
    const sanitizedName = sanitizeFileName(originalname) || `file_${Date.now()}`;
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const randomUuid = crypto.randomUUID();
    const storageKey = `${conversationId}/${year}/${month}/${randomUuid}-${sanitizedName}`;

    // 4. Stream binary from temp disk file to StorageProvider (constant RAM usage)
    if (storage.uploadFile && tempFilePath) {
      await storage.uploadFile(tempFilePath, storageKey, mimetype, {
        conversationId,
        senderId: user.uid,
        originalName: sanitizedName
      });
    } else if (tempFilePath) {
      const fileBuffer = await fs.promises.readFile(tempFilePath);
      await storage.upload(fileBuffer, storageKey, mimetype, {
        conversationId,
        senderId: user.uid,
        originalName: sanitizedName
      });
    } else {
      await storage.upload(req.file.buffer, storageKey, mimetype, {
        conversationId,
        senderId: user.uid,
        originalName: sanitizedName
      });
    }
    uploadedKey = storageKey;

    // 5. Create MongoDB message document
    const seq = await getNextMessageSeq(conversationId);

    const messageDoc = {
      seq,
      clientMessageId: clientMessageId || null,
      serverReceivedAt: now,
      conversationId: new ObjectId(conversationId),
      senderId: user.uid,
      type: mediaType,
      text: caption,
      e2ee: parsedE2ee,
      mediaUrl: `/api/conversations/${conversationId}/media/${storageKey}`,
      mediaKey: storageKey,
      mimeType: mimetype,
      fileName: sanitizedName,
      fileSize: size,
      duration: duration !== undefined && !isNaN(duration) ? duration : null,
      waveform: waveform || null,
      thumbnailUrl: null,
      reactions: [],
      deletedFor: [],
      createdAt: now,
      updatedAt: now,
      editedAt: null,
      deletedAt: null,
      status: 'sent',
      deliveredAt: null,
      seenAt: null,
      replyToMessageId: replyToMessageId && ObjectId.isValid(replyToMessageId) ? new ObjectId(replyToMessageId) : null,
      forwardedFromMessageId: forwardedFromMessageId && ObjectId.isValid(forwardedFromMessageId) ? new ObjectId(forwardedFromMessageId) : null
    };

    let result;
    try {
      result = await db.collection('messages').insertOne(messageDoc);
    } catch (dbErr: any) {
      // Clean up uploaded file if DB insertion fails to prevent orphaned storage objects
      if (uploadedKey) {
        await storage.delete(uploadedKey).catch(cleanupErr => {
          console.error('Failed to cleanup orphaned storage file:', cleanupErr);
        });
      }
      if (dbErr?.code === 11000 && clientMessageId) {
        const existingMsg = await db.collection('messages').findOne({
          senderId: user.uid,
          clientMessageId
        });
        if (existingMsg) {
          return res.status(200).json({ message: serializeMessage(existingMsg) });
        }
      }
      throw dbErr;
    }

    const serializedMessage = serializeMessage({
      ...messageDoc,
      _id: result.insertedId,
      replyToMessageId: replyToMessageId || null,
      forwardedFromMessageId: forwardedFromMessageId || null
    });

    // Update conversation metadata
    await db.collection('conversations').updateOne(
      { _id: new ObjectId(conversationId) },
      { 
        $set: { 
          lastMessageAt: now,
          lastMessageId: result.insertedId,
          updatedAt: now
        } 
      }
    );

    // Broadcast message via Socket.IO to conversation room AND user rooms (atomic multi-room delivery without duplicate packets)
    const io = getIo();
    console.log(`[WIBBY REALTIME FORENSICS] Broadcasting media message: id=${serializedMessage._id}, type=${serializedMessage.type}, conversationId=${conversationId}, sender=${user.uid}`);
    
    const targetRooms: string[] = [`conversation:${conversationId}`];
    const conversation = (req as any).conversation;
    if (conversation && Array.isArray(conversation.members)) {
      for (const memberUid of conversation.members) {
        targetRooms.push(`user:${memberUid}`);
      }
    }
    io.to(targetRooms).emit('new_message', serializedMessage);

    io.to(`conversation:${conversationId}`).emit('typing:stop', {
      conversationId,
      userId: user.uid
    });

    res.status(201).json({ message: serializedMessage });
  } catch (error: any) {
    console.error('Media upload error:', error);
    if (uploadedKey) {
      storage.delete(uploadedKey).catch(() => {});
    }
    res.status(500).json({ error: error.message || 'Failed to upload media' });
  } finally {
    if (tempFilePath) {
      fs.promises.unlink(tempFilePath).catch(() => {});
    }
  }
});

/**
 * GET /api/conversations/:conversationId/media/storage-stats
 * Real-time conversation storage calculation & category breakdown.
 */
router.get('/storage-stats', async (req: Request, res: Response) => {
  try {
    const conversationId = req.params.conversationId as string;
    const db = getDb();
    const convObjId = new ObjectId(conversationId);

    // Aggregate conversation media by type
    const pipeline = [
      {
        $match: {
          conversationId: convObjId,
          mediaKey: { $exists: true, $ne: null },
          deletedAt: null
        }
      },
      {
        $group: {
          _id: '$type',
          count: { $sum: 1 },
          totalBytes: { $sum: { $ifNull: ['$fileSize', 0] } }
        }
      }
    ];

    const aggResults = await db.collection('messages').aggregate(pipeline).toArray();

    let photosBytes = 0, photosCount = 0;
    let videosBytes = 0, videosCount = 0;
    let documentsBytes = 0, documentsCount = 0;
    let voiceBytes = 0, voiceCount = 0;
    let otherBytes = 0, otherCount = 0;

    for (const row of aggResults) {
      const type = row._id;
      const count = row.count || 0;
      const bytes = row.totalBytes || 0;

      if (type === 'image') {
        photosBytes += bytes;
        photosCount += count;
      } else if (type === 'video') {
        videosBytes += bytes;
        videosCount += count;
      } else if (type === 'file') {
        documentsBytes += bytes;
        documentsCount += count;
      } else if (type === 'audio') {
        voiceBytes += bytes;
        voiceCount += count;
      } else {
        otherBytes += bytes;
        otherCount += count;
      }
    }

    const totalBytes = photosBytes + videosBytes + documentsBytes + voiceBytes + otherBytes;
    const totalCount = photosCount + videosCount + documentsCount + voiceCount + otherCount;

    // Retrieve system storage status for overall capacity context
    const { getStorageAudit } = await import('../services/storageMonitor.js');
    let systemStatus = 'Normal';
    let systemUsedMb = 0;
    let systemLimitMb = 512;
    try {
      const audit = await getStorageAudit();
      systemStatus = audit.status;
      systemUsedMb = audit.usedMb;
      systemLimitMb = audit.limitMb;
    } catch {
      // Fallback
    }

    res.json({
      conversationId,
      totalBytes,
      totalCount,
      categories: {
        photos: { count: photosCount, sizeBytes: photosBytes },
        videos: { count: videosCount, sizeBytes: videosBytes },
        documents: { count: documentsCount, sizeBytes: documentsBytes },
        voice: { count: voiceCount, sizeBytes: voiceBytes },
        other: { count: otherCount, sizeBytes: otherBytes }
      },
      systemStorage: {
        status: systemStatus,
        usedMb: systemUsedMb,
        limitMb: systemLimitMb
      }
    });
  } catch (error) {
    console.error('Storage stats error:', error);
    res.status(500).json({ error: 'Failed to retrieve storage stats' });
  }
});

/**
 * GET /api/conversations/:conversationId/media/gallery
 * Paginated media items for the conversation.
 */
router.get('/gallery', async (req: Request, res: Response) => {
  try {
    const conversationId = req.params.conversationId as string;
    const user = (req as any).user;
    const category = (req.query.category as string) || 'all';
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
    const before = req.query.before as string;
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const db = getDb();
    const convObjId = new ObjectId(conversationId);

    const query: any = {
      conversationId: convObjId,
      mediaKey: { $exists: true, $ne: null },
      deletedFor: { $ne: user.uid },
      deletedAt: null
    };

    if (category === 'photos') {
      query.type = 'image';
    } else if (category === 'videos') {
      query.type = 'video';
    } else if (category === 'documents') {
      query.type = 'file';
    } else if (category === 'voice') {
      query.type = 'audio';
    } else if (category === 'other') {
      query.type = { $nin: ['image', 'video', 'file', 'audio', 'text'] };
    } else {
      // 'all' includes any downloadable media attachment
      query.type = { $in: ['image', 'video', 'file', 'audio', 'sticker', 'gif'] };
    }

    if (search) {
      const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { fileName: { $regex: escapedSearch, $options: 'i' } },
        { text: { $regex: escapedSearch, $options: 'i' } }
      ];
    }

    if (before && ObjectId.isValid(before)) {
      query._id = { $lt: new ObjectId(before) };
    }

    const messages = await db.collection('messages')
      .find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();

    const hasMore = messages.length > limit;
    const resultMessages = hasMore ? messages.slice(0, limit) : messages;
    const nextCursor = hasMore && resultMessages.length > 0
      ? resultMessages[resultMessages.length - 1]._id.toString()
      : null;

    res.json({
      messages: resultMessages.map(serializeMessage),
      hasMore,
      nextCursor
    });
  } catch (error) {
    console.error('Media gallery fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch media gallery' });
  }
});

/**
 * POST /api/conversations/:conversationId/media/batch-delete
 * User-initiated batch deletion of selected media with reference safety.
 */
router.post('/batch-delete', async (req: Request, res: Response) => {
  try {
    const conversationId = req.params.conversationId as string;
    const user = (req as any).user;
    const { messageIds } = req.body || {};
    const db = getDb();
    const storage = getStorageProvider();
    const convObjId = new ObjectId(conversationId);

    if (!Array.isArray(messageIds) || messageIds.length === 0) {
      return res.status(400).json({ error: 'No message IDs provided' });
    }

    const validObjIds = messageIds
      .filter(id => typeof id === 'string' && ObjectId.isValid(id))
      .map(id => new ObjectId(id));

    if (validObjIds.length === 0) {
      return res.status(400).json({ error: 'No valid message IDs provided' });
    }

    // Find the targeted messages that belong to this conversation
    const messagesToDelete = await db.collection('messages').find(
      { _id: { $in: validObjIds }, conversationId: convObjId },
      { projection: { _id: 1, mediaKey: 1 } }
    ).toArray();

    let physicalDeletedCount = 0;

    for (const msg of messagesToDelete) {
      if (msg.mediaKey) {
        // Reference Safety Check: Ensure no OTHER message references this same mediaKey
        const otherRefs = await db.collection('messages').countDocuments({
          _id: { $ne: msg._id },
          mediaKey: msg.mediaKey
        });

        if (otherRefs === 0) {
          try {
            await storage.delete(msg.mediaKey);
            physicalDeletedCount++;
          } catch (storageErr) {
            console.warn(`GridFS deletion error for key ${msg.mediaKey}:`, storageErr);
          }
        }
      }
    }

    // Delete message documents from collection
    const deleteResult = await db.collection('messages').deleteMany({
      _id: { $in: messagesToDelete.map(m => m._id) }
    });

    // Notify connected conversation members via socket
    const io = getIo();
    io.to(`conversation:${conversationId}`).emit('messages:batch_deleted', {
      conversationId,
      messageIds: messagesToDelete.map(m => m._id.toString()),
      deletedBy: user.uid
    });

    res.json({
      success: true,
      deletedCount: deleteResult.deletedCount,
      physicalFilesReclaimed: physicalDeletedCount
    });
  } catch (error) {
    console.error('Batch delete media error:', error);
    res.status(500).json({ error: 'Failed to delete media items' });
  }
});
router.get('/*mediaKey', async (req: Request, res: Response) => {
  try {
    const conversationId = req.params.conversationId as string;
    const rawParam = req.params.mediaKey || (req.params as any)[0] || '';
    let rawKey = Array.isArray(rawParam) ? rawParam.join('/') : (rawParam as string);
    rawKey = rawKey.replace(/^\/+/, '');
    let mediaKey = rawKey;
    try {
      mediaKey = decodeURIComponent(rawKey);
    } catch {
      // keep rawKey
    }
    const storage = getStorageProvider();

    // Security check: mediaKey must belong to this conversation
    if (!mediaKey.startsWith(`${conversationId}/`)) {
      return res.status(403).json({ error: 'Access denied: Media does not belong to this conversation' });
    }


    const db = getDb();
    // Retrieve metadata from messages collection for content type and original filename
    const message = await db.collection('messages').findOne(
      { conversationId: new ObjectId(conversationId), mediaKey: mediaKey },
      { projection: { mimeType: 1, fileName: 1 } }
    );

    const isDownload = req.query.download === 'true';
    const storageResult = await storage.getStream(mediaKey);

    const mimeType = message?.mimeType || storageResult.mimeType || 'application/octet-stream';
    const fileName = message?.fileName || 'download';
    const totalSize = storageResult.size || 0;
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');

    const safeName = fileName.replace(/["\r\n]/g, '');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
    );

    if (rangeHeader && totalSize > 0 && !isDownload) {
      const parts = rangeHeader.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

      if (start >= totalSize || end >= totalSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`);
        return res.end();
      }

      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', chunkSize);

      if ((storage as any).getRangeStream) {
        const rangeStream = (storage as any).getRangeStream(mediaKey, start, end);
        return pipeStreamSafe(rangeStream, res);
      }
    }

    if (totalSize) {
      res.setHeader('Content-Length', totalSize);
    }
    pipeStreamSafe(storageResult.stream, res);
  } catch (error: any) {
    console.error('Stream media error:', error);
    if (error.message === 'File not found') {
      return res.status(404).json({ error: 'Media file not found' });
    }
    res.status(500).json({ error: 'Internal server error fetching media' });
  }
});

export default router;
