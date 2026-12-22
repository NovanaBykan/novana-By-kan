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
  queue_type: 'normal' | 'urgent';
  line_notified_at: string | null;
  line_customer_notified_at: string | null;
};

type AuthUser = {
  id: string;
};

type VerifiedLineIdentity = {
  sub: string;
  name?: string;
  picture?: string;
};

const encoder = new TextEncoder();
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
    lineStandardImageUrl: Deno.env.get('LINE_STANDARD_IMAGE_URL'),
    lineLoginChannelId: Deno.env.get('LINE_LOGIN_CHANNEL_ID'),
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

async function authenticateSupabaseUser(
  supabaseUrl: string,
  apiKey: string | null,
  authorization: string | null
): Promise<AuthUser | null> {
  if (!authorization?.startsWith('Bearer ') || !apiKey) return null;
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: apiKey, authorization }
  });
  if (!response.ok) return null;
  const user = await response.json() as AuthUser;
  return user.id ? user : null;
}

async function fetchLinkedLineUser(
  supabaseUrl: string,
  serviceRoleKey: string,
  userId: string
): Promise<string | null> {
  const query = new URLSearchParams({
    user_id: `eq.${userId}`,
    select: 'line_user_id'
  });
  const rows = await supabaseRequest(
    supabaseUrl,
    serviceRoleKey,
    `line_user_links?${query}`
  ) as Array<{ line_user_id: string }>;
  return rows[0]?.line_user_id || null;
}

async function fetchLineLinkedUserId(
  supabaseUrl: string,
  serviceRoleKey: string,
  lineUserId: string
): Promise<string | null> {
  const rows = await supabaseRequest(
    supabaseUrl,
    serviceRoleKey,
    `line_user_links?line_user_id=eq.${encodeURIComponent(lineUserId)}&select=user_id`
  ) as Array<{ user_id: string }>;
  return rows[0]?.user_id || null;
}

async function verifyLineIdToken(
  idToken: string,
  lineLoginChannelId: string
): Promise<VerifiedLineIdentity | null> {
  const response = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      id_token: idToken,
      client_id: lineLoginChannelId
    })
  });
  if (!response.ok) return null;

  const token = await response.json() as {
    sub?: unknown;
    name?: unknown;
    picture?: unknown;
  };
  if (typeof token.sub !== 'string' || !/^U[0-9a-f]{32}$/i.test(token.sub)) {
    return null;
  }
  return {
    sub: token.sub,
    ...(typeof token.name === 'string' ? { name: token.name.slice(0, 100) } : {}),
    ...(typeof token.picture === 'string' ? { picture: token.picture } : {})
  };
}

async function adminAuthRequest(
  supabaseUrl: string,
  serviceRoleKey: string,
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: Record<string, unknown>
): Promise<{ response: Response; data: unknown }> {
  const response = await fetch(`${supabaseUrl}/auth/v1/${path}`, {
    method,
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
      'content-type': 'application/json'
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const responseText = await response.text();
  let data: unknown = null;
  if (responseText) {
    try {
      data = JSON.parse(responseText);
    } catch {
      data = responseText;
    }
  }
  return { response, data };
}

async function deleteLineLoginUser(
  supabaseUrl: string,
  serviceRoleKey: string,
  userId: string
): Promise<void> {
  const { response, data } = await adminAuthRequest(
    supabaseUrl,
    serviceRoleKey,
    `admin/users/${encodeURIComponent(userId)}`,
    'DELETE'
  );
  if (!response.ok) {
    console.error('Could not clean up an unused LINE login account:', data);
  }
}

async function processLineLink(
  rawBody: string,
  headers: Headers,
  environment: ReturnType<typeof getEnvironment>
): Promise<Response> {
  const user = await authenticateSupabaseUser(
    environment.supabaseUrl,
    headers.get('apikey'),
    headers.get('authorization')
  );
  if (!user) return jsonResponse({ error: 'Authentication required' }, 401);
  if (!environment.lineLoginChannelId) {
    return jsonResponse({ error: 'LINE Login is not configured' }, 503);
  }

  let body: { idToken?: unknown };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  if (typeof body.idToken !== 'string' || body.idToken.length > 10_000) {
    return jsonResponse({ error: 'Invalid LINE ID token' }, 400);
  }

  const verifiedToken = await verifyLineIdToken(
    body.idToken,
    environment.lineLoginChannelId
  );
  if (!verifiedToken) {
    return jsonResponse({ error: 'LINE account verification failed' }, 401);
  }

  const existingLink = await supabaseRequest(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    `line_user_links?line_user_id=eq.${encodeURIComponent(verifiedToken.sub)}&select=user_id`
  ) as Array<{ user_id: string }>;
  if (existingLink[0] && existingLink[0].user_id !== user.id) {
    return jsonResponse({ error: 'This LINE account is linked to another member' }, 409);
  }

  await supabaseRequest(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    'line_user_links?on_conflict=user_id',
    {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        user_id: user.id,
        line_user_id: verifiedToken.sub,
        linked_at: new Date().toISOString()
      })
    }
  );
  return jsonResponse({ ok: true, linked: true });
}

async function processLineLogin(
  rawBody: string,
  environment: ReturnType<typeof getEnvironment>
): Promise<Response> {
  if (!environment.lineLoginChannelId) {
    return jsonResponse({ error: 'LINE Login is not configured' }, 503);
  }

  let body: { idToken?: unknown };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  if (typeof body.idToken !== 'string' || body.idToken.length > 10_000) {
    return jsonResponse({ error: 'Invalid LINE ID token' }, 400);
  }

  const identity = await verifyLineIdToken(
    body.idToken,
    environment.lineLoginChannelId
  );
  if (!identity) return jsonResponse({ error: 'LINE account verification failed' }, 401);

  let userId = await fetchLineLinkedUserId(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    identity.sub
  );
  let createdUserId: string | null = null;

  if (!userId) {
    const email = `line-${identity.sub.toLowerCase()}@line-login.invalid`;
    const { response: createResponse, data: createdUser } = await adminAuthRequest(
      environment.supabaseUrl,
      environment.serviceRoleKey,
      'admin/users',
      'POST',
      {
        email,
        password: crypto.randomUUID(),
        email_confirm: true,
        user_metadata: {
          name: identity.name || 'สมาชิก LINE',
          ...(identity.picture ? { avatar_url: identity.picture } : {}),
          auth_provider: 'line'
        }
      }
    );

    if (!createResponse.ok) {
      userId = await fetchLineLinkedUserId(
        environment.supabaseUrl,
        environment.serviceRoleKey,
        identity.sub
      );
      if (!userId) {
        console.error('Could not create a Supabase account for LINE login:', createdUser);
        return jsonResponse({ error: 'Could not create a LINE member account' }, 409);
      }
    } else {
      createdUserId = (createdUser as { id?: string } | null)?.id || null;
      if (!createdUserId) {
        throw new Error('Supabase did not return the new LINE member account ID');
      }

      try {
        await supabaseRequest(
          environment.supabaseUrl,
          environment.serviceRoleKey,
          'line_user_links?on_conflict=line_user_id',
          {
            method: 'POST',
            headers: { prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: JSON.stringify({
              user_id: createdUserId,
              line_user_id: identity.sub
            })
          }
        );
      } catch (error) {
        await deleteLineLoginUser(
          environment.supabaseUrl,
          environment.serviceRoleKey,
          createdUserId
        );
        throw error;
      }

      userId = await fetchLineLinkedUserId(
        environment.supabaseUrl,
        environment.serviceRoleKey,
        identity.sub
      );
      if (!userId) {
        await deleteLineLoginUser(
          environment.supabaseUrl,
          environment.serviceRoleKey,
          createdUserId
        );
        throw new Error('Could not confirm the LINE account link');
      }
      if (userId !== createdUserId) {
        await deleteLineLoginUser(
          environment.supabaseUrl,
          environment.serviceRoleKey,
          createdUserId
        );
      }
    }
  }

  if (!userId) {
    return jsonResponse({ error: 'Could not resolve the LINE member account' }, 500);
  }

  const { response: userResponse, data: authUserData } = await adminAuthRequest(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    `admin/users/${encodeURIComponent(userId)}`,
    'GET'
  );
  const email = (authUserData as { email?: string } | null)?.email;
  if (!userResponse.ok || !email) {
    console.error('Could not load the linked Supabase account for LINE login:', authUserData);
    return jsonResponse({ error: 'The linked account cannot sign in with LINE' }, 409);
  }

  const { response: linkResponse, data: generatedLink } = await adminAuthRequest(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    'admin/generate_link',
    'POST',
    { type: 'magiclink', email }
  );
  const generatedLinkData = generatedLink as {
    hashed_token?: string;
    properties?: { hashed_token?: string };
  } | null;
  const tokenHash = generatedLinkData?.hashed_token ||
    generatedLinkData?.properties?.hashed_token;
  if (!linkResponse.ok || !tokenHash) {
    console.error('Could not create a Supabase session for LINE login:', generatedLink);
    return jsonResponse({ error: 'Could not complete LINE sign-in' }, 500);
  }

  return jsonResponse({
    ok: true,
    tokenHash,
    verificationType: 'magiclink'
  });
}

async function processLineLinkStatus(
  headers: Headers,
  environment: ReturnType<typeof getEnvironment>
): Promise<Response> {
  const user = await authenticateSupabaseUser(
    environment.supabaseUrl,
    headers.get('apikey'),
    headers.get('authorization')
  );
  if (!user) return jsonResponse({ error: 'Authentication required' }, 401);
  const lineUserId = await fetchLinkedLineUser(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    user.id
  );
  return jsonResponse({ linked: Boolean(lineUserId) });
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
    `line_inbound_messages?line_event_id=eq.${eventId}&select=customer_replied_at`
  ) as StoredLineMessage[];
  const storedMessage = rows[0];
  if (!storedMessage) throw new Error('Stored LINE message could not be loaded');

  const isStandardKeyword = messageType === 'text' &&
    messageText.trim().toLowerCase() === 'standard';
  if (isStandardKeyword && source.type === 'user') {
    if (storedMessage.customer_replied_at) return;
    if (!event.replyToken) throw new Error('LINE Standard keyword event is missing its reply token');
    if (!environment.lineStandardImageUrl) {
      throw new Error('LINE_STANDARD_IMAGE_URL is not configured for the Standard keyword');
    }

    const imageUrl = new URL(environment.lineStandardImageUrl);
    if (imageUrl.protocol !== 'https:') {
      throw new Error('LINE_STANDARD_IMAGE_URL must use HTTPS');
    }

    await sendLineMessage(environment.lineChannelAccessToken, 'reply', {
      replyToken: event.replyToken,
      messages: [{
        type: 'image',
        originalContentUrl: imageUrl.toString(),
        previewImageUrl: imageUrl.toString()
      }]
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
    select: 'id,customer_name,birth_date,birth_time,gender,packages,note,queue_number,queue_type,line_notified_at,line_customer_notified_at'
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
    ...(booking.queue_type === 'urgent'
      ? ['🔴 คิวด่วน (รับคำทำนายภายใน 1–2 ชม.)']
      : []),
    'มีการจองคิวใหม่จากเว็บไซต์ Novana',
    `เลขคิว: ${booking.queue_number}`,
    `ประเภทคิว: ${booking.queue_type === 'urgent' ? 'คิวด่วน' : 'คิวปกติ'}`,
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

function formatCustomerBookingMessage(booking: Booking): string {
  return [
    'จองคิวกับ Novana สำเร็จค่ะ',
    `เลขคิว: ${booking.queue_number}`,
    `ประเภทคิว: ${booking.queue_type === 'urgent' ? 'คิวด่วน' : 'คิวปกติ'}`,
    `แพ็กเกจ: ${booking.packages}`,
    'แอดมินจะตอบกลับในแชตนี้ค่ะ'
  ].join('\n');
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

  const user = await authenticateSupabaseUser(
    environment.supabaseUrl,
    apiKey,
    authorization
  );
  if (!user) return jsonResponse({ error: 'Invalid user session' }, 401);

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

  if (!booking.line_notified_at) {
    const adminResponse = await fetch('https://api.line.me/v2/bot/message/push', {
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
    if (!adminResponse.ok) {
      const errorText = await adminResponse.text();
      console.error(`LINE booking push failed (${adminResponse.status}):`, errorText.slice(0, 300));
      return jsonResponse({ error: 'Could not send booking to LINE admin' }, 502);
    }

    const adminUpdateResponse = await fetch(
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
    if (!adminUpdateResponse.ok) {
      console.error(`Could not mark admin booking notification as sent (${adminUpdateResponse.status})`);
      return jsonResponse({ error: 'Admin was notified but delivery status could not be saved' }, 500);
    }
  }

  const lineUserId = await fetchLinkedLineUser(
    environment.supabaseUrl,
    environment.serviceRoleKey,
    user.id
  );
  if (!lineUserId) {
    return jsonResponse({
      ok: true,
      adminNotified: true,
      customerNotified: false,
      linkRequired: true
    });
  }

  if (!booking.line_customer_notified_at) {
    const customerResponse = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${environment.lineChannelAccessToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        to: lineUserId,
        messages: [{ type: 'text', text: formatCustomerBookingMessage(booking) }]
      })
    });
    if (!customerResponse.ok) {
      const errorText = await customerResponse.text();
      console.error(`LINE customer booking push failed (${customerResponse.status}):`, errorText.slice(0, 300));
      return jsonResponse({ error: 'Could not send booking to customer LINE' }, 502);
    }

    const customerUpdateResponse = await fetch(
      `${environment.supabaseUrl}/rest/v1/bookings?id=eq.${encodeURIComponent(booking.id)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: environment.serviceRoleKey,
          authorization: `Bearer ${environment.serviceRoleKey}`,
          'content-type': 'application/json',
          prefer: 'return=minimal'
        },
        body: JSON.stringify({ line_customer_notified_at: new Date().toISOString() })
      }
    );
    if (!customerUpdateResponse.ok) {
      console.error(`Could not mark customer LINE notification as sent (${customerUpdateResponse.status})`);
      return jsonResponse({ error: 'Customer was notified but delivery status could not be saved' }, 500);
    }
  }

  return jsonResponse({ ok: true, adminNotified: true, customerNotified: true });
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
      let action: unknown;
      try {
        action = (JSON.parse(rawBody) as { action?: unknown }).action;
      } catch {
        action = undefined;
      }
      if (action === 'line-login') {
        return await processLineLogin(rawBody, environment);
      }
      if (action === 'link-line') {
        return await processLineLink(rawBody, request.headers, environment);
      }
      if (action === 'line-link-status') {
        return await processLineLinkStatus(request.headers, environment);
      }
      return await processBookingNotification(rawBody, request.headers, environment);
    } catch (error) {
      console.error('LINE request processing failed:', error);
      return jsonResponse({ error: 'Could not process LINE request' }, 500);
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
