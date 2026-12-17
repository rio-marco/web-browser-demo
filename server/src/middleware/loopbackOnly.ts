import type { NextFunction, Request, Response } from 'express';
import ipaddr from 'ipaddr.js';

export function requireLoopbackClient(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.socket.remoteAddress && ipaddr.process(req.socket.remoteAddress).range() === 'loopback') {
      next();
      return;
    }
  } catch {
    // Treat unparsable peer addresses as untrusted.
  }
  res.status(403).json({ error: 'This internal Playwright endpoint is only available to local server tools.' });
}
