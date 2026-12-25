import { Router, Request, Response } from 'express';
import { getDb } from '../lib/mongodb.js';

const router = Router();

// Liveness probe: confirms the Node process is responsive
export const livenessHandler = (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'wibby-api',
    timestamp: new Date().toISOString()
  });
};

// Readiness probe: confirms downstream dependencies (MongoDB) are reachable
export const readinessHandler = async (_req: Request, res: Response) => {
  try {
    const db = getDb();
    await db.command({ ping: 1 }, { timeoutMS: 3000 });

    res.json({
      status: 'ok',
      services: {
        api: 'ok',
        mongodb: 'ok'
      },
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Health check failed:', error);
    res.status(503).json({
      status: 'error',
      services: {
        api: 'ok',
        mongodb: 'error'
      },
      timestamp: new Date().toISOString()
    });
  }
};

router.get('/', readinessHandler);

export default router;
