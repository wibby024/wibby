import { ObjectId } from 'mongodb';
import { getDb } from '../lib/mongodb.js';

/**
 * Verifies that the authenticated user is a member of the given conversation.
 * Returns the conversation projection if authorized, otherwise null.
 */
export async function verifyConversationMember(
  conversationId: string | undefined,
  uid: string | undefined
): Promise<{ _id: ObjectId; members: string[] } | null> {
  if (!conversationId || !uid || !ObjectId.isValid(conversationId)) {
    return null;
  }

  const db = getDb();
  const conversation = await db.collection('conversations').findOne(
    { _id: new ObjectId(conversationId) },
    { projection: { _id: 1, members: 1 } }
  );

  if (!conversation || !Array.isArray(conversation.members) || !conversation.members.includes(uid)) {
    return null;
  }

  return conversation as { _id: ObjectId; members: string[] };
}
