import { MongoClient, Db } from 'mongodb';
import * as dotenv from 'dotenv';

dotenv.config();

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const dbName = process.env.MONGODB_DB_NAME || 'wibby';

let client: MongoClient | null = null;
let db: Db | null = null;

export async function connectToDatabase(): Promise<{ client: MongoClient; db: Db }> {
  if (db && client) {
    return { client, db };
  }

  try {
    client = new MongoClient(uri, {
      maxPoolSize: 10,
      minPoolSize: 1,
      maxIdleTimeMS: 60000,
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 30000
    });
    await client.connect();
    db = client.db(dbName);
    console.log('Connected to MongoDB');
    
    // Ensure indexes in background so cold-start server readiness is not blocked
    void Promise.allSettled([
      // Users collection
      db.collection('users').createIndex({ firebaseUid: 1 }, { unique: true }),
      db.collection('users').createIndex({ username: 1 }, { unique: true, sparse: true }),
      db.collection('users').createIndex({ email: 1 }),
      db.collection('users').createIndex({ pairedUserId: 1 }),

      // Pairing Codes collection
      db.collection('pairingCodes').createIndex({ code: 1 }, { unique: true }),
      db.collection('pairingCodes').createIndex({ expiresAt: 1 }),
      db.collection('pairingCodes').createIndex({ creatorId: 1 }),

      // Conversations collection
      db.collection('conversations').createIndex({ members: 1 }),
      db.collection('conversations').createIndex({ pairingCode: 1 }),
      db.collection('conversations').createIndex({ updatedAt: -1 }),

      // Messages collection
      db.collection('messages').createIndex({ conversationId: 1, seq: -1, createdAt: -1, _id: -1 }),
      db.collection('messages').createIndex({ conversationId: 1, seq: -1 }, { sparse: true }),
      db.collection('messages').createIndex({ conversationId: 1, createdAt: -1 }),
      db.collection('messages').createIndex({ conversationId: 1, createdAt: 1 }),
      db.collection('messages').createIndex({ conversationId: 1, _id: -1 }),
      db.collection('messages').createIndex({ conversationId: 1, seq: -1, _id: -1 }),
      db.collection('messages').createIndex({ senderId: 1 }),
      db.collection('messages').createIndex({ conversationId: 1, isPinned: 1 }),
      db.collection('messages').createIndex({ conversationId: 1, isStarred: 1 }),
      db.collection('messages').createIndex(
        { senderId: 1, clientMessageId: 1 },
        { unique: true, partialFilterExpression: { clientMessageId: { $type: 'string' } } }
      ),

      // Calls collection (Audio & Video Reliability)
      db.collection('calls').createIndex({ callId: 1 }, { unique: true }),
      db.collection('calls').createIndex({ conversationId: 1, startedAt: -1 }),
      db.collection('calls').createIndex({ callerId: 1 }),
      db.collection('calls').createIndex({ calleeId: 1 }),
      db.collection('calls').createIndex({ receiverId: 1 }),
      db.collection('calls').createIndex({ status: 1 }),
      db.collection('calls').createIndex({ callerId: 1, status: 1 }),
      db.collection('calls').createIndex({ calleeId: 1, status: 1 }),
      db.collection('calls').createIndex({ status: 1, reconnectUntil: 1 }),

      // Stories collection (Phase 7)
      db.collection('stories').createIndex({ conversationId: 1, createdAt: -1 }),
      db.collection('stories').createIndex({ userId: 1 }),
      db.collection('stories').createIndex({ expiresAt: 1 }),

      // Devices & Settings collection
      db.collection('devices').createIndex({ userId: 1, deviceId: 1 }, { unique: true, sparse: true }),
      db.collection('settings').createIndex({ userId: 1 }, { unique: true, sparse: true })
    ]);
    
    return { client, db };
  } catch (error) {
    console.error('Failed to connect to MongoDB', error);
    throw error;
  }
}

export function getDb(): Db {
  if (!db) {
    throw new Error('Database not initialized. Call connectToDatabase first.');
  }
  return db;
}

export function getClient(): MongoClient {
  if (!client) {
    throw new Error('Database not initialized. Call connectToDatabase first.');
  }
  return client;
}

export async function closeDatabase(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
