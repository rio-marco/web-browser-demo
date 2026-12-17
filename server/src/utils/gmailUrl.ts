import { config } from '../config/env.js';

const GMAIL_MESSAGE_ROUTE = /^#(?:inbox|all|sent|starred|important|drafts|spam|trash)\/([A-Za-z0-9_-]{8,})$/;

export interface ApprovedGmailRequest {
  url: string;
  messageId: string;
}

function parseGmailUrl(input: string): ApprovedGmailRequest {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw Object.assign(new Error('Enter one of the approved Gmail message URLs.'), { statusCode: 400 });
  }

  if (
    url.protocol !== 'https:'
    || url.hostname !== 'mail.google.com'
    || url.port
    || url.username
    || url.password
    || url.search
    || !/^\/mail\/u\/\d+\/?$/.test(url.pathname)
  ) {
    throw Object.assign(new Error('Only approved HTTPS Gmail message URLs are allowed.'), { statusCode: 400 });
  }

  const routeMatch = GMAIL_MESSAGE_ROUTE.exec(url.hash);
  if (!routeMatch) {
    throw Object.assign(new Error('The URL must identify one specific approved Gmail message.'), { statusCode: 400 });
  }

  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return { url: url.href, messageId: routeMatch[1] };
}

const approvedGmailRequests = new Map(
  config.approvedGmailUrls.map((approvedUrl) => {
    try {
      const request = parseGmailUrl(approvedUrl);
      return [request.url, request] as const;
    } catch {
      throw new Error('APPROVED_GMAIL_URLS contains a URL outside the supported Gmail message format.');
    }
  }),
);

export function validateApprovedGmailUrl(
  input: unknown,
  allowedUrls?: string[],
): ApprovedGmailRequest {
  if (typeof input !== 'string' || input.length > 2048) {
    throw Object.assign(new Error('Enter one of the approved Gmail message URLs.'), { statusCode: 400 });
  }
  const normalized = parseGmailUrl(input);
  const allowed = allowedUrls
    ? new Map(allowedUrls.map((approvedUrl) => {
      const request = parseGmailUrl(approvedUrl);
      return [request.url, request] as const;
    }))
    : approvedGmailRequests;
  const approved = allowed.get(normalized.url);
  if (!approved) {
    throw Object.assign(new Error('This Gmail message URL is not approved for capture.'), { statusCode: 403 });
  }
  return approved;
}

export function extractGmailMessageId(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (
      url.protocol !== 'https:'
      || url.hostname !== 'mail.google.com'
      || url.port
      || url.username
      || url.password
      || url.search
      || !/^\/mail\/u\/\d+\/?$/.test(url.pathname)
    ) return undefined;
    return GMAIL_MESSAGE_ROUTE.exec(url.hash)?.[1];
  } catch {
    return undefined;
  }
}
