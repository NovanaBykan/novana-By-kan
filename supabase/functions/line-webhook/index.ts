type LineWebhookEvent = {
  type?: string;
  webhookEventId?: string;
  replyToken?: string;
  source?: {
    type?: string;
    userId?: string;
    groupId?: string;
    roomId?: string;
  };
  message?: {
    type?: string;
    text?: string;
  };
};

type StoredLineMessage = {
  line_event_id: string;
  source_type: string;
  source_id: string | null;
  message_type: string;
  message_text: string;
  queue_number: string | null;
  admin_notified_at: string | null;
  customer_replied_at: string | null;
};

type Booking = {
  id: string;
  customer_name: string;
  birth_date: string;
  birth_time: string | null;
  gender: string | null;
  packages: string;
  note: string;
  queue_number: string;
  line_notified_at: string | null;
};

type AuthUser = {
  id: string;
};

const encoder = new TextEncoder();
const defaultAutoReply = 'รอแอดมินตอบกลับยืนยันคิว';
const corsHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, x-client-info, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'content-type': 'application/json; charset=utf-8'
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders
  });
}

function signaturesMatch(expected: string, actual: string): boolean {
  let difference = expected.length ^ actual.length;
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (expected.charCodeAt(index) || 0) ^ (actual.charCodeAt(index) || 0);
  }
  return difference === 0;
}

async function createLineSignature(body: string, channelSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(channelSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(body))
  );
  let binary = '';
  signature.forEach(byte => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
}

function getEnvironment() {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const lineChannelSecret = Deno.env.get('LINE_CHANNEL_SECRET');
  const lineChannelAccessToken = Deno.env.get('LINE_CHANNEL_ACCESS_TOKEN');
  const lineAdminTarget = Deno.env.get('LINE_ADMIN_TARGET');

  if (!supabaseUrl || !serviceRoleKey || !lineChannelSecret ||
      !lineChannelAccessToken) {
    throw new Error('Required Supabase or LINE secrets are not configured');
  }

  return {
    supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
    serviceRoleKey,
    lineChannelSecret,
    lineChannelAccessToken,
    lineAdminTarget,
    autoReplyText: Deno.env.get('LINE_AUTO_REPLY_TEXT') || defaultAutoReply
  };
}

async function supabaseRequest(
  supabaseUrl: string,
  serviceRoleKey: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
): Promise<unknown> {
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
      'content-type': 'application/json',
      ...options.headers
    },
    body: options.body
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase request failed (${response.status}): ${responseText.slice(0, 300)}`);
  }
  return responseText ? JSON.parse(responseText) : null;
}

async function sendLineMessage(
  channelAccessToken: string,
  endpoint: 'reply' | 'push',
  body: Record<string, unknown>
): Promise<void> {
  const response = await fetch(`https://api.line.me/v2/bot/message/${endpoint}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${channelAccessToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(`LINE ${endpoint} request failed (${response.status}): ${responseText.slice(0, 300)}`);
  }
}

async function processMessageEvent(
  event: LineWebhookEvent,
  environment: ReturnType<typeof getEnvironment>
): Promise<void> {
  if (!event.webhookEventId || !event.message) {
    throw new Error('LINE message event is missing its event ID or message');
  }

  const messageType = event.message.type || 'unknown';
  const messageText = messageType === 'text'
    ? event.message.text || ''
    : `[ข้อความประเภท ${messageType}]`;
  const queueNumber = messageText.match(/Q-\d+/i)?.[0]?.toUpperCase() || null;
  const source = event.source || {};
  const eventId = encodeURIComponent(event.webhookEventId);

  await supabaseRequest(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    'line_inbound_messages?on_conflict=line_event_id',
    {
      method: 'POST',
      headers: { prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({
        line_event_id: event.webhookEventId,
        source_type: source.type || 'unknown',
        source_id: source.userId || source.groupId || source.roomId || null,
        message_type: messageType,
        message_text: messageText,
        queue_number: queueNumber
      })
    }
  );

  const rows = await supabaseRequest(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    `line_inbound_messages?line_event_id=eq.${eventId}&select=line_event_id,source_type,source_id,message_type,message_text,queue_number,admin_notified_at,customer_replied_at`
  ) as StoredLineMessage[];
  const storedMessage = rows[0];
  if (!storedMessage) throw new Error('Stored LINE message could not be loaded');

  if (!storedMessage.admin_notified_at && environment.lineAdminTarget) {
    const queueLabel = storedMessage.queue_number || 'ไม่พบเลขคิวในข้อความ';
    const messagePreview = storedMessage.message_text.length > 4_300
      ? `${storedMessage.message_text.slice(0, 4_300)}…`
      : storedMessage.message_text;
    await sendLineMessage(environment.lineChannelAccessToken, 'push', {
      to: environment.lineAdminTarget,
      messages: [{
        type: 'text',
        text: `มีข้อความใหม่จาก LINE OA\nเลขคิว: ${queueLabel}\nข้อความ: ${messagePreview}`
      }]
    });
    await supabaseRequest(
      environment.supabaseUrl,
      environment.serviceRoleKey,
      `line_inbound_messages?line_event_id=eq.${eventId}`,
      {
        method: 'PATCH',
        headers: { prefer: 'return=minimal' },
        body: JSON.stringify({ admin_notified_at: new Date().toISOString() })
      }
    );
  } else if (!environment.lineAdminTarget) {
    console.warn('LINE_ADMIN_TARGET is not configured; stored message was not pushed to an admin');
  }

  if (!storedMessage.customer_replied_at && event.replyToken) {
    await sendLineMessage(environment.lineChannelAccessToken, 'reply', {
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: environment.autoReplyText }]
    });
    await supabaseRequest(
      environment.supabaseUrl,
      environment.serviceRoleKey,
      `line_inbound_messages?line_event_id=eq.${eventId}`,
      {
        method: 'PATCH',
        headers: { prefer: 'return=minimal' },
        body: JSON.stringify({ customer_replied_at: new Date().toISOString() })
      }
    );
  }
}

async function fetchBooking(
  supabaseUrl: string,
  serviceRoleKey: string,
  bookingId: string,
  userId: string
): Promise<Booking | null> {
  const query = new URLSearchParams({
    id: `eq.${bookingId}`,
    user_id: `eq.${userId}`,
    select: 'id,customer_name,birth_date,birth_time,gender,packages,note,queue_number,line_notified_at'
  });
  const response = await fetch(`${supabaseUrl}/rest/v1/bookings?${query}`, {
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`
    }
  });
  if (!response.ok) {
    throw new Error(`Could not load booking (${response.status})`);
  }
  const bookings = await response.json() as Booking[];
  return bookings[0] || null;
}

function formatBookingMessage(booking: Booking): string {
  const text = [
    'มีการจองคิวใหม่จากเว็บไซต์ Novana',
    `เลขคิว: ${booking.queue_number}`,
    `ชื่อ: ${booking.customer_name}`,
    `วันเดือนปีเกิด: ${booking.birth_date}`,
    `เวลาเกิด: ${booking.birth_time || 'ไม่ทราบเวลาเกิด'}`,
    `เพศ: ${booking.gender || 'ไม่ระบุ'}`,
    `แพ็กเกจ: ${booking.packages}`,
    `รายละเอียด: ${booking.note || '-'}`
  ].join('\n');

  const characters = Array.from(text);
  return characters.length > 4_900
    ? `${characters.slice(0, 4_899).join('')}…`
    : text;
}

async function processBookingNotification(
  rawBody: string,
  headers: Headers,
  environment: ReturnType<typeof getEnvironment>
): Promise<Response> {
  const authorization = headers.get('authorization');
  const apiKey = headers.get('apikey');
  if (!authorization?.startsWith('Bearer ') || !apiKey) {
    return jsonResponse({ error: 'Authentication required' }, 401);
  }
  if (!environment.lineAdminTarget) {
    return jsonResponse({ error: 'LINE_ADMIN_TARGET is not configured' }, 503);
  }

  const authResponse = await fetch(`${environment.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: apiKey, authorization }
  });
  if (!authResponse.ok) return jsonResponse({ error: 'Invalid user session' }, 401);

  const user = await authResponse.json() as AuthUser;
  if (!user.id) return jsonResponse({ error: 'Invalid user session' }, 401);

  let body: { bookingId?: unknown };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  if (typeof body.bookingId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.bookingId)) {
    return jsonResponse({ error: 'Invalid booking ID' }, 400);
  }

  const booking = await fetchBooking(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    body.bookingId,
    user.id
  );
  if (!booking) return jsonResponse({ error: 'Booking not found' }, 404);
  if (booking.line_notified_at) return jsonResponse({ ok: true, alreadySent: true });

  const lineResponse = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${environment.lineChannelAccessToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      to: environment.lineAdminTarget,
      messages: [{ type: 'text', text: formatBookingMessage(booking) }]
    })
  });
  if (!lineResponse.ok) {
    const errorText = await lineResponse.text();
    console.error(`LINE booking push failed (${lineResponse.status}):`, errorText.slice(0, 300));
    return jsonResponse({ error: 'Could not send booking to LINE' }, 502);
  }

  const updateResponse = await fetch(
    `${environment.supabaseUrl}/rest/v1/bookings?id=eq.${encodeURIComponent(booking.id)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: environment.serviceRoleKey,
        authorization: `Bearer ${environment.serviceRoleKey}`,
        'content-type': 'application/json',
        prefer: 'return=minimal'
      },
      body: JSON.stringify({ line_notified_at: new Date().toISOString() })
    }
  );
  if (!updateResponse.ok) {
    console.error(`Could not mark booking as sent (${updateResponse.status})`);
    return jsonResponse({ ok: true, notificationStatusSaved: false });
  }

  return jsonResponse({ ok: true });
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  let environment: ReturnType<typeof getEnvironment>;
  try {
    environment = getEnvironment();
  } catch (error) {
    console.error('LINE webhook configuration error:', error);
    return jsonResponse({ error: 'Webhook is not configured' }, 500);
  }

  const rawBody = await request.text();
  const suppliedSignature = request.headers.get('x-line-signature');
  if (!suppliedSignature) {
    try {
      return await processBookingNotification(rawBody, request.headers, environment);
    } catch (error) {
      console.error('LINE booking notification failed:', error);
      return jsonResponse({ error: 'Could not send booking to LINE' }, 500);
    }
  }

  const expectedSignature = await createLineSignature(rawBody, environment.lineChannelSecret);
  if (!signaturesMatch(expectedSignature, suppliedSignature)) {
    return jsonResponse({ error: 'Invalid LINE signature' }, 401);
  }

  let payload: { events?: LineWebhookEvent[] };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  if (!Array.isArray(payload.events)) {
    return jsonResponse({ error: 'Missing LINE events' }, 400);
  }

  try {
    for (const event of payload.events) {
      if (event.type === 'message') {
        await processMessageEvent(event, environment);
      }
    }
    return jsonResponse({ ok: true });
  } catch (error) {
    console.error('LINE webhook processing failed:', error);
    return jsonResponse({ error: 'Could not process LINE event' }, 500);
  }
});
