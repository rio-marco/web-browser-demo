import type { NextFunction, Request, Response } from 'express';
import ipaddr from 'ipaddr.js';
import { config } from '../config/env.js';

function isAllowedClientAddress(address: string | undefined): boolean {
  if (!address) return false;
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.process(address);
  } catch {
    return false;
  }
  return config.allowedCaptureClientCidrs.some((cidr) => {
    try {
      return parsed.match(ipaddr.parseCIDR(cidr));
    } catch {
      return false;
    }
  });
}

export function requireTrustedCaptureClient(req: Request, res: Response, next: NextFunction) {
  const origin = req.get('origin');
  if (!origin || !config.allowedFrontendOrigins.includes(origin)) {
    res.status(403).json({ error: 'Capture requests must come from an approved application origin.' });
    return;
  }
  if (!isAllowedClientAddress(req.socket.remoteAddress)) {
    res.status(403).json({ error: 'Capture requests are only available from the configured trusted network.' });
    return;
  }
  next();
}
