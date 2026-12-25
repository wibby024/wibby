import { Request, Response, NextFunction } from 'express';
import { auth } from '../lib/firebaseAdmin.js';

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid authorization token' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid authorization token' });
    return;
  }

  try {
    const decodedToken = await auth.verifyIdToken(token);
    // Attach user to request
    (req as any).user = decodedToken;
    next();
  } catch (error) {
    console.error('Auth verification error:', error);
    res.status(401).json({ error: 'Invalid token' });
  }
};

export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  const user = (req as any).user;
  if (!user || !user.uid) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const allowlist = (process.env.ADMIN_UIDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const isAdminClaim = user.admin === true;
  const isAllowlisted = allowlist.includes(user.uid);

  if (!isAdminClaim && !isAllowlisted) {
    res.status(403).json({ error: 'Forbidden: admin access required' });
    return;
  }

  next();
};
