import { Router, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { requireAuth } from '../middleware/auth.js';
import { getDb } from '../lib/mongodb.js';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { getStorageProvider, pipeStreamSafe } from '../services/storage/index.js';
import { auth as adminAuth } from '../lib/firebaseAdmin.js';
import { ObjectId } from 'mongodb';

const router = Router();

const userUploadDir = path.join(os.tmpdir(), 'wibby-uploads');
fs.mkdirSync(userUploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, userUploadDir),
    filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.tmp`)
  }),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB avatar
    files: 1
  }
});

const profileSchema = z.object({
  username: z.string().min(3).max(30),
  displayName: z.string().min(1).max(50),
  email: z.string().email(),
});

const updateProfileSchema = z.object({
  displayName: z.string().min(1).max(50).optional(),
  username: z.string().min(3).max(30).regex(/^[a-zA-Z0-9_]+$/, 'Username can only contain letters, numbers, and underscores').optional(),
  bio: z.string().max(200).optional(),
  avatarUrl: z.string().nullable().optional(),
  customAvatarUrl: z.string().nullable().optional(),
  avatarType: z.enum(['initial', 'photo']).optional(),
  customStatus: z.string().max(100).optional()
});

const privacySchema = z.object({
  lastSeen: z.enum(['everyone', 'partner', 'nobody']).optional(),
  readReceipts: z.boolean().optional(),
  typingIndicator: z.boolean().optional(),
  storyVisibility: z.enum(['partner', 'nobody']).optional()
});

router.get('/profile', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    const db = getDb();
    let existing = await db.collection('users').findOne({ firebaseUid: user.uid });
    
    // Check if user exists by email (e.g. registered with email or re-authenticated)
    if (!existing && user.email) {
      existing = await db.collection('users').findOne({ email: user.email.toLowerCase() });
      if (existing) {
        await db.collection('users').updateOne(
          { _id: existing._id },
          { $set: { firebaseUid: user.uid, updatedAt: new Date() } }
        );
      }
    }

    // If still not found, auto-create a user profile document from Firebase user token data
    if (!existing) {
      const emailPrefix = user.email ? user.email.split('@')[0] : '';
      const rawUsername = (emailPrefix || `user_${user.uid.slice(0, 6)}`).replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
      const cleanName = user.name || (emailPrefix ? emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1) : 'Wibby User');
      
      const newUser = {
        firebaseUid: user.uid,
        username: rawUsername || `user_${Date.now()}`,
        email: user.email || '',
        displayName: cleanName,
        display_name: cleanName,
        avatarUrl: user.picture || null,
        bio: '',
        customStatus: '',
        privacy: {
          lastSeen: 'partner',
          readReceipts: true,
          typingIndicator: true,
          storyVisibility: 'partner'
        },
        createdAt: new Date(),
        updatedAt: new Date()
      };
      
      const insertRes = await db.collection('users').insertOne(newUser);
      existing = { _id: insertRes.insertedId, ...newUser };
    }

    const isBadValue = (val: any): boolean => {
      if (!val || typeof val !== 'string') return true;
      const n = val.trim().toLowerCase();
      return n === '' || n === 'partner' || n === 'unknown' || n === 'wibby user' || n === 'user' || n === 'you' || n === 'null' || n === 'undefined';
    };

    const currentName = existing.displayName || existing.display_name;
    const isBadCurrentName = isBadValue(currentName);
    const isBadCurrentUsername = isBadValue(existing.username);

    let resolvedDisplayName = !isBadCurrentName ? currentName.trim() : '';
    let resolvedUsername = !isBadCurrentUsername ? existing.username.trim().replace(/^@+/, '').toLowerCase() : '';

    if (!resolvedDisplayName || !resolvedUsername) {
      const emailPrefix = user.email ? user.email.split('@')[0] : '';
      if (!resolvedDisplayName) {
        if (!isBadValue(user.name)) {
          resolvedDisplayName = user.name;
        } else if (!isBadValue(resolvedUsername)) {
          resolvedDisplayName = resolvedUsername.charAt(0).toUpperCase() + resolvedUsername.slice(1);
        } else if (!isBadValue(emailPrefix)) {
          resolvedDisplayName = emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1);
        } else {
          resolvedDisplayName = `User ${user.uid.slice(0, 4).toUpperCase()}`;
        }
      }

      if (!resolvedUsername) {
        if (!isBadValue(emailPrefix)) {
          resolvedUsername = emailPrefix.toLowerCase().replace(/[^a-z0-9_]/g, '');
        } else if (!isBadValue(user.name)) {
          resolvedUsername = user.name.toLowerCase().replace(/[^a-z0-9_]/g, '');
        } else {
          resolvedUsername = `user_${user.uid.slice(0, 6).toLowerCase()}`;
        }
      }

      await db.collection('users').updateOne(
        { _id: existing._id },
        {
          $set: {
            displayName: resolvedDisplayName,
            display_name: resolvedDisplayName,
            username: resolvedUsername,
            updatedAt: new Date()
          }
        }
      );
    }

    const profileResponse = {
      ...existing,
      displayName: resolvedDisplayName,
      display_name: resolvedDisplayName,
      username: resolvedUsername
    };

    res.json(profileResponse);
  } catch (error) {
    console.error('Error fetching profile:', error);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

router.put('/profile', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    const parsed = updateProfileSchema.parse(req.body);
    const db = getDb();

    const currentUser = await db.collection('users').findOne({ firebaseUid: user.uid });
    if (!currentUser) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const updateFields: any = { updatedAt: new Date() };

    // 14-Day Username Change Limit Check
    if (parsed.username !== undefined) {
      const normalizedNew = parsed.username.trim().toLowerCase();
      const currentUsername = (currentUser.username || '').toLowerCase();

      if (normalizedNew !== currentUsername) {
        const lastChanged = currentUser.lastUsernameChangedAt ? new Date(currentUser.lastUsernameChangedAt).getTime() : 0;
        const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
        const now = Date.now();

        if (lastChanged && (now - lastChanged) < FOURTEEN_DAYS_MS) {
          const daysRemaining = Math.ceil((FOURTEEN_DAYS_MS - (now - lastChanged)) / (24 * 60 * 60 * 1000));
          res.status(400).json({ 
            error: `You can only change your username once every 14 days. Please try again in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}.` 
          });
          return;
        }

        // Check if taken by another user
        const taken = await db.collection('users').findOne({ 
          username: normalizedNew,
          firebaseUid: { $ne: user.uid }
        });
        if (taken) {
          res.status(409).json({ error: 'This username is already taken by another user' });
          return;
        }

        updateFields.username = normalizedNew;
        updateFields.lastUsernameChangedAt = new Date();
      }
    }

    if (parsed.displayName !== undefined) {
      updateFields.displayName = parsed.displayName;
      updateFields.display_name = parsed.displayName;
    }
    if (parsed.bio !== undefined) updateFields.bio = parsed.bio;
    if (parsed.customStatus !== undefined) updateFields.customStatus = parsed.customStatus;

    if (parsed.avatarType !== undefined) {
      updateFields.avatarType = parsed.avatarType;
      if (parsed.avatarType === 'initial') {
        updateFields.avatarUrl = null;
      } else if (parsed.avatarType === 'photo') {
        const existing = await db.collection('users').findOne(
          { firebaseUid: user.uid },
          { projection: { customAvatarUrl: 1 } }
        );
        if (existing?.customAvatarUrl) {
          updateFields.avatarUrl = existing.customAvatarUrl;
        }
      }
    }
    if (parsed.customAvatarUrl !== undefined) updateFields.customAvatarUrl = parsed.customAvatarUrl;
    if (parsed.avatarUrl !== undefined) {
      updateFields.avatarUrl = parsed.avatarUrl;
      if (parsed.avatarUrl) {
        updateFields.customAvatarUrl = parsed.avatarUrl;
        updateFields.avatarType = 'photo';
      } else {
        updateFields.avatarType = 'initial';
      }
    }

    await db.collection('users').updateOne(
      { firebaseUid: user.uid },
      { $set: updateFields }
    );

    const updated = await db.collection('users').findOne({ firebaseUid: user.uid });
    res.json(updated);
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: error.issues[0]?.message || 'Invalid input' });
      return;
    }
    console.error('Error updating profile:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// Public cached avatar stream endpoint (allows cross-origin img tags in browser & mobile)
router.get('/avatar-file/*key', async (req: Request, res: Response) => {
  try {
    const rawKey = req.params.key as string;
    const key = rawKey.startsWith('avatars/') ? rawKey : `avatars/${rawKey}`;
    if (!key || key.includes('..')) {
      return res.status(400).json({ error: 'Invalid avatar key' });
    }

    const storage = getStorageProvider();
    const result = await storage.getStream(key);

    res.setHeader('Content-Type', result.mimeType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    if (result.size) {
      res.setHeader('Content-Length', result.size);
    }

    pipeStreamSafe(result.stream, res);
  } catch {
    res.status(404).json({ error: 'Avatar not found' });
  }
});

// Avatar upload
router.post('/avatar', requireAuth, upload.single('avatar'), async (req: Request, res: Response) => {
  const user = (req as any).user;
  const tempFilePath = req.file?.path;
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No avatar image provided' });
    }

    const { mimetype } = req.file;
    if (!mimetype.startsWith('image/')) {
      return res.status(400).json({ error: 'Avatar must be an image file' });
    }

    const storage = getStorageProvider();
    const randomUuid = crypto.randomUUID();
    const storageKey = `avatars/${user.uid}/${randomUuid}.jpg`;

    if (storage.uploadFile && tempFilePath) {
      await storage.uploadFile(tempFilePath, storageKey, mimetype, {
        userId: user.uid,
        type: 'avatar'
      });
    } else if (tempFilePath) {
      const buf = await fs.promises.readFile(tempFilePath);
      await storage.upload(buf, storageKey, mimetype, {
        userId: user.uid,
        type: 'avatar'
      });
    } else {
      await storage.upload(req.file.buffer, storageKey, mimetype, {
        userId: user.uid,
        type: 'avatar'
      });
    }

    const avatarUrl = `/api/users/avatar-file/${storageKey}`;
    const db = getDb();
    await db.collection('users').updateOne(
      { firebaseUid: user.uid },
      { 
        $set: { 
          avatarUrl, 
          customAvatarUrl: avatarUrl,
          avatarType: 'photo',
          updatedAt: new Date() 
        } 
      }
    );

    res.json({ avatarUrl, customAvatarUrl: avatarUrl, avatarType: 'photo' });
  } catch (error) {
    console.error('Avatar upload error:', error);
    res.status(500).json({ error: 'Failed to upload avatar' });
  } finally {
    if (tempFilePath) {
      fs.promises.unlink(tempFilePath).catch(() => {});
    }
  }
});

router.post('/profile', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  
  try {
    const parsed = profileSchema.parse(req.body);
    const db = getDb();
    
    const cleanUsername = parsed.username.replace(/^@+/, '').toLowerCase();
    const cleanDisplayName = parsed.displayName.trim();

    // Check if user already exists
    const existing = await db.collection('users').findOne(
      { firebaseUid: user.uid },
      { projection: { privacy: 1 } }
    );
    if (existing) {
      await db.collection('users').updateOne(
        { _id: existing._id },
        {
          $set: {
            displayName: cleanDisplayName,
            display_name: cleanDisplayName,
            username: cleanUsername,
            email: parsed.email.trim().toLowerCase(),
            updatedAt: new Date()
          }
        }
      );
      const updated = await db.collection('users').findOne({ _id: existing._id });
      res.json(updated);
      return;
    }
    
    const newUser = {
      firebaseUid: user.uid,
      username: cleanUsername,
      email: parsed.email.trim().toLowerCase(),
      displayName: cleanDisplayName,
      display_name: cleanDisplayName,
      avatarUrl: null,
      bio: '',
      customStatus: '',
      privacy: {
        lastSeen: 'partner',
        readReceipts: true,
        typingIndicator: true,
        storyVisibility: 'partner'
      },
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    await db.collection('users').insertOne(newUser);
    res.status(201).json(newUser);
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: error.issues });
      return;
    }
    if ((error as any).code === 11000) {
      res.status(409).json({ error: 'Username is already taken' });
      return;
    }
    console.error('Error creating profile:', error);
    res.status(500).json({ error: 'Failed to create profile' });
  }
});

// Privacy Settings
router.get('/privacy', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    const db = getDb();
    const existing = await db.collection('users').findOne(
      { firebaseUid: user.uid },
      { projection: { privacy: 1 } }
    );
    const privacy = existing?.privacy || {
      lastSeen: 'partner',
      readReceipts: true,
      typingIndicator: true,
      storyVisibility: 'partner'
    };
    res.json(privacy);
  } catch (error) {
    console.error('Get privacy error:', error);
    res.status(500).json({ error: 'Failed to get privacy settings' });
  }
});

router.put('/privacy', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    const parsed = privacySchema.parse(req.body);
    const db = getDb();

    await db.collection('users').updateOne(
      { firebaseUid: user.uid },
      { $set: { privacy: parsed, updatedAt: new Date() } }
    );

    res.json({ success: true, privacy: parsed });
  } catch (error) {
    console.error('Update privacy error:', error);
    res.status(500).json({ error: 'Failed to update privacy settings' });
  }
});

// Devices / Sessions
router.get('/devices', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    const userAgent = req.headers['user-agent'] || 'Unknown Browser';
    let browser = 'Desktop Browser';
    if (/mobile/i.test(userAgent)) browser = 'Mobile Browser';
    else if (/chrome/i.test(userAgent)) browser = 'Chrome on Desktop';
    else if (/safari/i.test(userAgent)) browser = 'Safari on Desktop';
    else if (/firefox/i.test(userAgent)) browser = 'Firefox on Desktop';

    const currentDevice = {
      deviceId: 'current-session',
      browser,
      userAgent: userAgent.slice(0, 150),
      ip: req.ip || '127.0.0.1',
      lastActive: new Date().toISOString(),
      isCurrent: true
    };

    res.json({ devices: [currentDevice] });
  } catch (error) {
    console.error('Get devices error:', error);
    res.status(500).json({ error: 'Failed to fetch devices' });
  }
});

router.delete('/devices/:deviceId', requireAuth, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, message: 'Session revoked' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke session' });
  }
});

// Account Deletion
router.delete('/account', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    const db = getDb();

    // 1. Delete user from MongoDB
    await db.collection('users').deleteOne({ firebaseUid: user.uid });

    // 2. Delete pairing codes created by this user
    await db.collection('pairingCodes').deleteMany({ creatorId: user.uid });

    // 3. Remove from conversations or delete conversations
    await db.collection('conversations').deleteMany({ members: user.uid });

    // 4. Delete messages by user
    await db.collection('messages').deleteMany({ senderId: user.uid });

    // 5. Delete stories by user
    await db.collection('stories').deleteMany({ creatorId: user.uid });

    // 6. Delete Firebase auth user
    try {
      await adminAuth.deleteUser(user.uid);
    } catch (firebaseErr) {
      console.warn('Firebase user delete note:', firebaseErr);
    }

    res.json({ success: true, message: 'Account deleted successfully' });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

const resolveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 15 : 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many lookup attempts, please try again later' }
});

router.post('/resolve-username', resolveLimiter, async (req: Request, res: Response) => {
  const { username } = req.body;
  if (!username || typeof username !== 'string') {
    res.status(400).json({ error: 'Username is required' });
    return;
  }
  
  try {
    const db = getDb();
    const raw = username.trim();
    const clean = raw.replace(/^@+/, '').toLowerCase();
    const lowerRaw = raw.toLowerCase();

    // Look for matching user by username (clean or @), or by email, prioritizing docs with valid email
    let existing = await db.collection('users').findOne(
      {
        $or: [
          { username: clean },
          { username: `@${clean}` },
          { email: clean },
          { email: lowerRaw }
        ],
        email: { $exists: true, $type: 'string', $ne: '' }
      },
      { projection: { _id: 1, email: 1, firebaseUid: 1 } }
    );

    if (!existing) {
      existing = await db.collection('users').findOne(
        {
          $or: [
            { username: clean },
            { username: `@${clean}` },
            { email: clean },
            { email: lowerRaw }
          ]
        },
        { projection: { _id: 1, email: 1, firebaseUid: 1 } }
      );
    }
    
    if (!existing) {
      res.status(404).json({ error: 'Invalid username or password' });
      return;
    }

    let email = existing.email;

    if (!email && existing.firebaseUid) {
      try {
        const userRecord = await adminAuth.getUser(existing.firebaseUid);
        if (userRecord.email) {
          email = userRecord.email;
          await db.collection('users').updateOne(
            { _id: existing._id },
            { $set: { email: userRecord.email } }
          );
        }
      } catch (authError) {
        console.error('Error fetching user email from Firebase:', authError);
      }
    }
    
    if (!email) {
      res.status(404).json({ error: 'Invalid username or password' });
      return;
    }
    
    res.json({ email });
  } catch (error) {
    console.error('Error resolving username:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/users/ice-servers
 * Generates dynamic, secure STUN & coturn TURN credentials for authenticated users.
 * Protects TURN secret from ever being exposed to frontend code or client bundles.
 */
router.get('/ice-servers', requireAuth, async (req: Request, res: Response) => {
  const user = (req as any).user;
  const turnUrl = process.env.TURN_SERVER_URL;
  const turnSecret = process.env.TURN_SHARED_SECRET;
  const staticUser = process.env.TURN_SERVER_USERNAME;
  const staticCred = process.env.TURN_SERVER_CREDENTIAL;

  const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302'
      ]
    }
  ];

  if (turnUrl && turnSecret) {
    // Standard RFC 5766 coturn REST API HMAC-SHA1 dynamic ephemeral credentials (TTL 24 hours)
    const ttlSeconds = 24 * 3600;
    const expiryTimestamp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const username = `${expiryTimestamp}:${user.uid}`;
    const credential = crypto
      .createHmac('sha1', turnSecret)
      .update(username)
      .digest('base64');

    const urls = turnUrl.split(',').map((u) => u.trim()).filter(Boolean);
    iceServers.push({
      urls,
      username,
      credential
    });
  } else if (turnUrl && staticUser && staticCred) {
    const urls = turnUrl.split(',').map((u) => u.trim()).filter(Boolean);
    iceServers.push({
      urls,
      username: staticUser,
      credential: staticCred
    });
  }

  res.json({ iceServers });
});

/**
 * POST /api/users/keys
 * Publish user's ECDH public key (and optional zero-knowledge client-encrypted key backup)
 */
const keyBackupSchema = z.object({
  ciphertext: z.string().min(1),
  iv: z.string().min(1),
  version: z.number().default(1)
});

router.post('/keys', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { publicKey, encryptedKeyBackup } = req.body;
    if (!publicKey || typeof publicKey !== 'string') {
      return res.status(400).json({ error: 'Public key string required' });
    }
    const updateSet: Record<string, any> = {
      e2eePublicKey: publicKey,
      updatedAt: new Date()
    };
    if (encryptedKeyBackup !== undefined && encryptedKeyBackup !== null) {
      const parsedBackup = keyBackupSchema.safeParse(encryptedKeyBackup);
      if (!parsedBackup.success) {
        return res.status(400).json({ error: 'Invalid encryptedKeyBackup format' });
      }
      updateSet.e2eeKeyBackup = parsedBackup.data;
    }

    const db = getDb();
    await db.collection('users').updateOne(
      { firebaseUid: user.uid },
      { $set: updateSet },
      { upsert: true }
    );

    // Notify partner in real time so they never encrypt with a stale cached public key
    try {
      const { getIo } = await import('../socket/index.js');
      const io = getIo();
      const convs = await db.collection('conversations')
        .find({ members: user.uid }, { projection: { _id: 1, members: 1 } })
        .toArray();
      const rooms: string[] = [];
      for (const conv of convs) {
        rooms.push(`conversation:${conv._id.toString()}`);
        for (const m of conv.members || []) {
          if (m !== user.uid) rooms.push(`user:${m}`);
        }
      }
      if (rooms.length > 0) {
        io.to(rooms).emit('e2ee:key_updated', { uid: user.uid, publicKey });
      }
    } catch {
      // Socket may not be initialized in isolated script runs
    }

    res.json({ success: true, publicKey });
  } catch (error) {
    console.error('Error saving E2EE public key:', error);
    res.status(500).json({ error: 'Failed to save public key' });
  }
});

/**
 * GET /api/users/keys/backup
 * Retrieve authenticated user's client-encrypted ECDH key backup (ciphertext only)
 */
router.get('/keys/backup', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const db = getDb();
    const userDoc = await db.collection('users').findOne(
      { firebaseUid: user.uid },
      { projection: { e2eePublicKey: 1, e2eeKeyBackup: 1 } }
    );
    res.json({
      publicKey: userDoc?.e2eePublicKey || null,
      encryptedKeyBackup: userDoc?.e2eeKeyBackup || null
    });
  } catch (error) {
    console.error('Error fetching E2EE key backup:', error);
    res.status(500).json({ error: 'Failed to fetch key backup' });
  }
});

/**
 * GET /api/users/:uid/keys
 * Retrieve a user's ECDH public key for establishing E2EE session
 */
router.get('/:uid/keys', requireAuth, async (req: Request, res: Response) => {
  try {
    const targetUid = req.params.uid;
    const db = getDb();
    const targetUser = await db.collection('users').findOne(
      { firebaseUid: targetUid },
      { projection: { e2eePublicKey: 1 } }
    );
    if (!targetUser || !targetUser.e2eePublicKey) {
      return res.status(404).json({ error: 'Public key not found' });
    }
    res.json({ uid: targetUid, publicKey: targetUser.e2eePublicKey });
  } catch (error) {
    console.error('Error fetching E2EE public key:', error);
    res.status(500).json({ error: 'Failed to fetch public key' });
  }
});

const ringtoneUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, userUploadDir),
    filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.tmp`)
  }),
  limits: {
    fileSize: 8 * 1024 * 1024, // 8MB limit
    files: 1
  },
  fileFilter: (_req, file, cb) => {
    const allowed = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/aac'];
    if (allowed.includes(file.mimetype) || file.originalname.match(/\.(mp3|m4a|ogg|wav|webm|aac|mp4)$/i)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid audio format. Allowed: MP3, M4A, OGG, WAV, WEBM, AAC'));
    }
  }
});

const preferencesSchema = z.object({
  themeMode: z.enum(['light', 'dark']).optional(),
  themeFamily: z.string().min(1).max(50).optional(),
  ringtone: z.object({
    id: z.string().min(1).max(50),
    name: z.string().max(100).optional(),
    version: z.number().optional(),
    customAudioUrl: z.string().optional()
  }).optional()
});

/**
 * GET /api/users/preferences
 * Fetch account-wide preferences (Theme & Ringtone)
 */
router.get('/preferences', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const db = getDb();
    const userDoc = await db.collection('users').findOne(
      { firebaseUid: user.uid },
      { projection: { preferences: 1 } }
    );

    const defaultPreferences = {
      themeMode: 'dark',
      themeFamily: 'classic',
      ringtone: {
        id: 'default',
        name: 'Wibby Classic',
        version: 1
      }
    };

    const preferences = userDoc?.preferences ? { ...defaultPreferences, ...userDoc.preferences } : defaultPreferences;
    res.json({ preferences });
  } catch (err) {
    console.error('[WIBBY PREFERENCES] Fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch user preferences' });
  }
});

/**
 * PATCH /api/users/preferences
 * Update account-wide preferences (Theme & Ringtone)
 */
router.patch('/preferences', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid preferences payload', details: parsed.error.issues });
    }

    const db = getDb();
    const updateFields: Record<string, any> = { updatedAt: new Date() };

    if (parsed.data.themeMode) {
      updateFields['preferences.themeMode'] = parsed.data.themeMode;
    }
    if (parsed.data.themeFamily) {
      updateFields['preferences.themeFamily'] = parsed.data.themeFamily;
    }
    if (parsed.data.ringtone) {
      updateFields['preferences.ringtone'] = parsed.data.ringtone;
    }

    await db.collection('users').updateOne(
      { firebaseUid: user.uid },
      { $set: updateFields },
      { upsert: true }
    );

    const updated = await db.collection('users').findOne({ firebaseUid: user.uid });
    res.json({ success: true, preferences: updated?.preferences });
  } catch (err) {
    console.error('[WIBBY PREFERENCES] Update error:', err);
    res.status(500).json({ error: 'Failed to update preferences' });
  }
});

/**
 * POST /api/users/ringtone
 * Upload custom ringtone file (Persisted to GridFS in MongoDB Atlas)
 */
router.post('/ringtone', requireAuth, ringtoneUpload.single('file'), async (req: Request, res: Response) => {
  const tempFilePath = req.file?.path;
  try {
    const user = (req as any).user;
    if (!req.file) {
      return res.status(400).json({ error: 'No audio file uploaded' });
    }

    const storage = getStorageProvider();
    const key = `ringtones/${user.uid}`;
    const cleanName = req.file.originalname.replace(/\.[^/.]+$/, '').slice(0, 50) || 'Custom Ringtone';

    if (storage.uploadFile && tempFilePath) {
      await storage.uploadFile(tempFilePath, key, req.file.mimetype, {
        originalName: req.file.originalname,
        userId: user.uid
      });
    } else if (tempFilePath) {
      const buf = await fs.promises.readFile(tempFilePath);
      await storage.upload(buf, key, req.file.mimetype, {
        originalName: req.file.originalname,
        userId: user.uid
      });
    } else {
      await storage.upload(req.file.buffer, key, req.file.mimetype, {
        originalName: req.file.originalname,
        userId: user.uid
      });
    }

    const ringtoneMeta = {
      id: 'custom',
      name: cleanName,
      version: Date.now(),
      customAudioUrl: '/api/users/ringtone-audio'
    };

    const db = getDb();
    await db.collection('users').updateOne(
      { firebaseUid: user.uid },
      {
        $set: {
          'preferences.ringtone': ringtoneMeta,
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );

    res.json({ success: true, ringtone: ringtoneMeta });
  } catch (err: any) {
    console.error('[WIBBY RINGTONE] Upload error:', err);
    res.status(500).json({ error: err?.message || 'Failed to upload custom ringtone' });
  } finally {
    if (tempFilePath) {
      fs.promises.unlink(tempFilePath).catch(() => {});
    }
  }
});

/**
 * GET /api/users/ringtone-audio
 * Stream custom ringtone audio safely for authenticated user
 */
router.get('/ringtone-audio', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const storage = getStorageProvider();
    const key = `ringtones/${user.uid}`;

    const streamResult = await storage.getStream(key);
    res.setHeader('Content-Type', streamResult.mimeType || 'audio/mpeg');
    if (streamResult.size) {
      res.setHeader('Content-Length', streamResult.size);
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    pipeStreamSafe(streamResult.stream, res);
  } catch (err: any) {
    console.warn('[WIBBY RINGTONE] Audio not found or streaming error:', err?.message);
    res.status(404).json({ error: 'Custom ringtone audio not found' });
  }
});

export default router;
