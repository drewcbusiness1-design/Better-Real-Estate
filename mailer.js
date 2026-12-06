/* =========================================================================
   mailer.js — transactional email.

   Set these in Netlify → Site settings → Environment variables:

     RESEND_API_KEY=re_xxxxxxxx
     MAIL_FROM=Better Real Estate <noreply@yourdomain.com>
     APP_URL=https://yourdomain.com

   With no RESEND_API_KEY set, emails print to the function log instead,
   so local development works with no mail account at all.

   The FROM address must be on a domain you have verified with Resend
   (add their DNS records at your registrar). You cannot send "from"
   a gmail.com address through any provider — Gmail's DMARC policy
   rejects it. Use noreply@yourdomain.com and set your Gmail as the
   reply-to.
   ========================================================================= */
/* On Netlify Functions we send over HTTPS rather than SMTP. Lambda
   containers are slow to open SMTP connections and many providers
   throttle or block them outright; an HTTP API call is fast, gives you a
   real status code, and works from a cold start. Resend is the default
   because its free tier covers 3,000 emails/month, which is well past
   what signup and reset mail needs. */

const APP_NAME = 'Better Real Estate';
const APP_URL = process.env.APP_URL || 'http://localhost:3000';
const NOTIFICATIONS_FROM = process.env.MAIL_NOTIFICATIONS_FROM || `${APP_NAME} <notifications@betterrealestate.org>`;
const PARTNERS_FROM = process.env.MAIL_PARTNERS_FROM || `${APP_NAME} <partners@betterrealestate.org>`;
const CONTACT_EMAIL = 'partners@betterrealestate.org';
const RESEND_KEY = process.env.RESEND_API_KEY;
const REPLY_TO = process.env.MAIL_REPLY_TO || CONTACT_EMAIL;
const MARKETING_LOGO_URL = `${APP_URL.replace(/\/$/, '')}/brand-logo-header.png`;
const LOGO_URL = `${APP_URL.replace(/\/$/, '')}/bre-email-logo.png`;

function senderAddress(sender = 'notifications') {
  return sender === 'partners' ? PARTNERS_FROM : NOTIFICATIONS_FROM;
}

function shell(title, bodyHtml) {
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;background:#FAF9F6;padding:32px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #DBD7CD;border-radius:14px;overflow:hidden">
    <div style="background:#12222D;padding:18px 24px;text-align:center"><img src="${LOGO_URL}" width="190" alt="Better Real Estate" style="display:block;max-width:190px;height:auto;margin:0 auto"></div>
    <div style="padding:26px 24px;color:#14181C;font-size:15px;line-height:1.6">
      <h2 style="margin:0 0 12px;font-size:20px">${title}</h2>
      ${bodyHtml}
    </div>
    <div style="padding:16px 24px;border-top:1px solid #DBD7CD;color:#40474F;font-size:12px">
      ${APP_NAME} · <a href="mailto:${CONTACT_EMAIL}" style="color:#1F3B4D">${CONTACT_EMAIL}</a>
    </div>
  </div>
</div>`;
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function marketingShell(title, bodyHtml, { unsubscribeUrl, preferencesUrl, postalAddress }) {
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;background:#FAF9F6;padding:32px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #DBD7CD;border-radius:14px;overflow:hidden">
    <div style="background:#FAF9F6;padding:18px 24px;text-align:center"><img src="${MARKETING_LOGO_URL}" width="190" alt="Better Real Estate" style="display:block;max-width:190px;height:auto;margin:0 auto"></div>
    <div style="padding:26px 24px;color:#14181C;font-size:15px;line-height:1.6">
      <h2 style="margin:0 0 12px;font-size:20px">${esc(title)}</h2>
      ${bodyHtml}
    </div>
    <div style="padding:16px 24px;border-top:1px solid #DBD7CD;color:#5A6168;font-size:11.5px;line-height:1.55;text-align:center">
      <div>${esc(APP_NAME)} · ${esc(postalAddress)}</div>
      <div style="margin-top:6px"><a href="${esc(preferencesUrl)}" style="color:#1F3B4D">Email preferences</a> · <a href="${esc(unsubscribeUrl)}" style="color:#1F3B4D">Unsubscribe</a></div>
    </div>
  </div>
</div>`;
}

const button = (url, label) =>
  `<p style="margin:22px 0"><a href="${url}" style="background:#12222D;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;display:inline-block;font-weight:600">${label}</a></p>
   <p style="font-size:12.5px;color:#40474F">Or paste this link into your browser:<br><span style="word-break:break-all">${url}</span></p>`;

async function send(to, subject, html, text, extra = {}) {
  if (!RESEND_KEY) {
    console.log('\n──────── EMAIL (not sent — RESEND_API_KEY not set) ────────');
    console.log('To:', to, '\nSubject:', subject);
    console.log(text || html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500));
    console.log('──────────────────────────────────────────────────────────\n');
    return { simulated: true };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    ...(extra.signal ? { signal: extra.signal } : {}),
    headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', ...(extra.idempotencyKey?{'Idempotency-Key':extra.idempotencyKey}:{}) },
    body: JSON.stringify({ from: extra.from || senderAddress(extra.sender), to: [to], subject, html, text, reply_to: extra.replyTo || REPLY_TO, ...(extra.headers ? { headers: extra.headers } : {}) })
  });
  if (!res.ok) {
    const body = await res.text();
    const error = new Error(`Email send failed (${res.status}): ${body.slice(0, 200)}`);
    error.status = res.status;
    error.retryAfter = res.headers.get('retry-after');
    throw error;
  }
  return res.json();
}

exports.sendVerification = (to, name, token, options = {}) => {
  const url = `${APP_URL}/?verify=${token}`;
  return send(to, `Confirm your ${APP_NAME} account`,
    shell('Confirm your email',
      `<p>Hi ${name}, thanks for joining ${APP_NAME}. Confirm your email so you can post listings, make offers and reset your password if you ever need to.</p>${button(url, 'Confirm email')}
       <p style="font-size:12.5px;color:#40474F">If you didn't create this account, ignore this email.</p>`),
    `Confirm your email: ${url}`, { idempotencyKey: options.idempotencyKey });
};

exports.sendPasswordReset = (to, name, token) => {
  const url = `${APP_URL}/?reset=${token}`;
  return send(to, `Reset your ${APP_NAME} password`,
    shell('Reset your password',
      `<p>Hi ${name} — use the button below to set a new password. This link expires in one hour.</p>${button(url, 'Set a new password')}
       <p style="font-size:12.5px;color:#40474F">If you didn't ask for this, you can ignore it. Your password won't change.</p>`),
    `Reset your password: ${url}`);
};

exports.sendWelcome = (to, name) =>
  send(to, `Welcome to ${APP_NAME}`,
    shell('You\'re in',
      `<p>Hi ${name} — your email is confirmed. Here's where to start:</p>
       <ul style="padding-left:18px">
         <li>Set your <b>buy box</b> so the feed ranks around what you actually buy</li>
         <li><b>Post a property</b> to get it in front of cash buyers</li>
         <li>Browse the <b>marketplace</b> for appliances and materials</li>
       </ul>${button(APP_URL, 'Open the feed')}`),
    `Welcome to ${APP_NAME}. Open ${APP_URL}`);

exports.sendOfferNotice = (to, name, amount, address) =>
  send(to, `New offer on ${address}`,
    shell('You have a new offer',
      `<p>Hi ${name}, someone offered <b>$${Number(amount).toLocaleString()}</b> on ${address}.</p>${button(APP_URL, 'Review the offer')}`),
    `New offer of $${amount} on ${address}. ${APP_URL}`);

exports.sendShippedNotice = (to, name, itemTitle, tracking) =>
  send(to, `Your order has shipped — ${itemTitle}`,
    shell('On its way',
      `<p>Hi ${name}, "${itemTitle}" has been marked shipped.</p>
       ${tracking ? `<p style="font-size:15px"><b>Tracking number:</b> ${tracking}</p>` : '<p style="font-size:13.5px;color:#40474F">No tracking number was provided.</p>'}
       ${button(APP_URL, 'View your orders')}`),
    `${itemTitle} has shipped.${tracking ? ' Tracking: ' + tracking : ''} ${APP_URL}`);

exports.sendMatchAlert = (to, name, listing) =>
  send(to, `First look: ${listing.address} matches your buy box`,
    shell('A new listing just matched — Platinum first look',
      `<p>Hi ${name}, this just went up and fits what you're looking for:</p>
       <p style="font-size:17px;font-weight:600;margin:14px 0 2px">${listing.address}</p>
       <p style="font-size:13.5px;color:#40474F;margin:0 0 12px">${listing.city} · $${Number(listing.asking).toLocaleString()}${listing.arv ? ' · Est. ARV $' + Number(listing.arv).toLocaleString() : ''}</p>
       ${button(APP_URL, 'View it now')}
       <p style="font-size:12px;color:#40474F">You're seeing this before it's visible to anyone else — that's the Platinum first-look alert.</p>`),
    `New match: ${listing.address}, ${listing.city}, $${listing.asking}. ${APP_URL}`);


exports.sendBuyerMatchNotice = (to, name, listing, listingUrl, idempotencyKey) =>
  send(to, `New deal matching your buy box — ${listing.city}`,
    shell('A deal matches what you buy',
      `<p>Hi ${esc(name || 'there')}, a Better Real Estate seller just shared a property that matches one of your active buy boxes.</p>
       <p style="font-size:17px;font-weight:600;margin:14px 0 2px">${esc(listing.city || 'New property')}</p>
       <p style="font-size:13.5px;color:#40474F;margin:0 0 12px">Asking $${Number(listing.asking || 0).toLocaleString()}${listing.arv ? ' · Seller ARV estimate $' + Number(listing.arv).toLocaleString() : ''}</p>
       ${button(listingUrl || APP_URL, 'View the deal')}
       <p style="font-size:12px;color:#40474F">Property figures are seller-provided. Verify all deal information independently.</p>`),
    `New Better Real Estate buy-box match in ${listing.city || 'your market'} — asking $${Number(listing.asking || 0).toLocaleString()}. ${listingUrl || APP_URL}`, {idempotencyKey,signal:AbortSignal.timeout(12000)});

exports.configured = () => !!RESEND_KEY;



exports.sendCompanyInvite = (to, companyName, inviterName, inviteUrl) =>
  send(to, `You're invited to join ${companyName} on ${APP_NAME}`,
    shell('Join your company workspace',
      `<p>${esc(inviterName || 'A teammate')} invited you to join <b>${esc(companyName || 'their company')}</b> on ${APP_NAME}.</p>
       <p>Use your own secure login while sharing the company workspace, listings and team tools.</p>${button(inviteUrl, 'Join company workspace')}
       <p style="font-size:12.5px;color:#40474F">This invitation expires in 7 days.</p>`),
    `${inviterName || 'A teammate'} invited you to join ${companyName} on ${APP_NAME}. Join here: ${inviteUrl}`);

exports.sendMarketing = (to, name, { subject, headline, body, ctaLabel, ctaUrl, unsubscribeUrl, preferencesUrl, postalAddress }) => {
  const safeName = esc(name || 'there');
  const safeBody = esc(body || '');
  const safeCta = esc(ctaLabel || 'Open Better Real Estate');
  const safeUrl = esc(ctaUrl || APP_URL);
  const html = marketingShell(headline || 'See what is new',
    `<p>Hi ${safeName},</p><p>${safeBody}</p><p style="margin:22px 0"><a href="${safeUrl}" style="background:#12222D;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;display:inline-block;font-weight:600">${safeCta}</a></p>`,
    { unsubscribeUrl, preferencesUrl, postalAddress });
  const text = `${headline || 'See what is new'}\n\nHi ${name || 'there'},\n\n${body || ''}\n\n${ctaLabel || 'Open Better Real Estate'}: ${ctaUrl || APP_URL}\n\nEmail preferences: ${preferencesUrl}\nUnsubscribe: ${unsubscribeUrl}\n${APP_NAME} · ${postalAddress}`;
  return send(to, subject || `What is new on ${APP_NAME}`, html, text, { headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
};


exports.sendUnreadMessageReminder = (to, name, { senderName, count = 1, listingLabel = null, conversationUrl }) => {
  const n = Math.max(1, Number(count) || 1);
  const context = listingLabel ? `<p style="font-size:13.5px;color:#40474F">Conversation about ${esc(listingLabel)}.</p>` : '';
  return send(to, `${n > 1 ? n + ' unread messages' : 'Unread message'} from ${senderName || 'a Better Real Estate member'}`,
    shell('You have an unread message',
      `<p>Hi ${esc(name || 'there')}, <b>${esc(senderName || 'a Better Real Estate member')}</b> sent you ${n > 1 ? `${n} messages` : 'a message'} that ${n > 1 ? 'are' : 'is'} still unread.</p>${context}${button(conversationUrl || APP_URL, 'Open conversation')}<p style="font-size:12.5px;color:#40474F">You can change or turn off unread-message email reminders in Settings.</p>`),
    `You have ${n > 1 ? n + ' unread messages' : 'an unread message'} from ${senderName || 'a Better Real Estate member'}. Open the conversation: ${conversationUrl || APP_URL}`);
};

exports.sendAdminBroadcast = (to, name, { subject, headline, body, ctaLabel, ctaUrl, unsubscribeUrl, preferencesUrl, postalAddress, sender = 'notifications', idempotencyKey, signal }) => {
  const safeName = esc(name || 'there');
  const safeBody = esc(body || '').replace(/\n/g, '<br>');
  const safeCta = esc(ctaLabel || 'Open Better Real Estate');
  const safeUrl = esc(ctaUrl || APP_URL);
  const html = marketingShell(headline || 'An update from Better Real Estate',
    `<p>Hi ${safeName},</p><p>${safeBody}</p><p style="margin:22px 0"><a href="${safeUrl}" style="background:#12222D;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;display:inline-block;font-weight:600">${safeCta}</a></p>`,
    { unsubscribeUrl, preferencesUrl, postalAddress });
  const text = `${headline || 'An update from Better Real Estate'}\n\nHi ${name || 'there'},\n\n${body || ''}\n\n${ctaLabel || 'Open Better Real Estate'}: ${ctaUrl || APP_URL}\n\nEmail preferences: ${preferencesUrl}\nUnsubscribe: ${unsubscribeUrl}\n${APP_NAME} · ${postalAddress}`;
  return send(to, subject || `Update from ${APP_NAME}`, html, text, { sender, idempotencyKey, signal, replyTo: sender === 'partners' ? CONTACT_EMAIL : REPLY_TO, headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
};

exports.sendNewSignupAlert = (to, user) => {
  const roleLabels = { buyer:'Buyer / Investor', seller:'Seller / Wholesaler', lender:'Lender / Funder', admin:'Admin' };
  const rawRoles = Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role || 'member'];
  const role = rawRoles.map(r => roleLabels[r] || String(r)).join(', ');
  const joined = user?.createdAt ? new Date(user.createdAt).toLocaleString('en-US', { timeZone: 'America/New_York' }) : 'Just now';
  const adminUrl = `${APP_URL.replace(/\/$/, '')}/?view=memberships`;
  return send(to, `New Better Real Estate signup — ${user?.name || 'New member'}`,
    shell('A new member just signed up',
      `<p><b>${esc(user?.name || 'New member')}</b> joined Better Real Estate.</p>
       <p style="margin:14px 0"><b>Email:</b> ${esc(user?.email || '')}<br>
       <b>Username:</b> @${esc(user?.username || 'pending')}<br>
       <b>Role:</b> ${esc(role)}<br>
       <b>Joined:</b> ${esc(joined)}</p>
       ${button(adminUrl, 'Open membership admin')}`),
    `New Better Real Estate signup\n\nName: ${user?.name || ''}\nEmail: ${user?.email || ''}\nUsername: @${user?.username || ''}\nRole: ${role}\nJoined: ${joined}\n\nMembership admin: ${adminUrl}`);
};

exports.sendMembershipGranted = (to, name, { tier, expiresAt, reason }) => {
  const label = tier === 'wholesale' ? 'Wholesale Teams' : tier === 'platinum' ? 'Platinum' : 'Pro';
  const until = expiresAt ? new Date(expiresAt).toLocaleDateString('en-US', { timeZone: 'America/New_York' }) : 'the end of the promotional period';
  return send(to, `You've been given complimentary ${label} on ${APP_NAME}`,
    shell(`Complimentary ${label} is active`,
      `<p>Hi ${esc(name || 'there')}, your Better Real Estate account has been upgraded to <b>${esc(label)}</b> at no charge through <b>${esc(until)}</b>.</p>
       ${reason ? `<p style="font-size:13.5px;color:#40474F">Reason: ${esc(reason)}</p>` : ''}
       <p>The complimentary access expires automatically. If you already have a paid plan, this does not cancel or change that subscription.</p>
       ${button(APP_URL, 'Use your membership')}`),
    `Complimentary ${label} is active on Better Real Estate through ${until}.${reason ? ` Reason: ${reason}.` : ''} ${APP_URL}`);
};

exports.sendMailTest = (to) => send(to, `${APP_NAME} email test`,
  shell('Email delivery test', `<p>If you received this, Better Real Estate can send transactional mail from the currently configured sender.</p>${button(APP_URL, 'Open Better Real Estate')}`),
  `Better Real Estate email delivery test. ${APP_URL}`);

// Only server-built, admin-approved snapshots reach this function.
exports.outreachSender = name => `${String(name||'Partner').replace(/[^\p{L}\p{N} .'-]/gu,'').slice(0,60)} | Better Real Estate <partners@betterrealestate.org>`;
exports.sendPartnerOutreach = snapshot => send(snapshot.to,snapshot.subject,snapshot.html,snapshot.text,{from:snapshot.from,replyTo:snapshot.replyTo,idempotencyKey:snapshot.key,signal:AbortSignal.timeout(12000),headers:{'List-Unsubscribe':`<${snapshot.unsubscribeUrl}>`,'List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}});

exports.health = () => ({
  configured: !!RESEND_KEY,
  provider: 'Resend',
  from: NOTIFICATIONS_FROM,
  notificationsFrom: NOTIFICATIONS_FROM,
  partnersFrom: PARTNERS_FROM,
  replyTo: REPLY_TO,
  appUrl: APP_URL,
  usingSandboxSender: /@resend\.dev[>\s]*$/i.test(NOTIFICATIONS_FROM)
});

exports.sendSupportRequest = (to, name, threadId) => {
 const url = APP_URL.replace(/\/$/, '') + '/?view=support&thread=' + encodeURIComponent(threadId);
 return send(to, 'Human support requested on Better Real Estate', shell('A member requested your help', '<p>'+esc(name || 'A member')+' requested human support. Sign in with your admin account to join the private conversation.</p>'+button(url, 'Open support conversation')), 'A member requested human support. Admin sign-in required: '+url, { signal: AbortSignal.timeout(8000) });
};

exports.previewMarketing = (name, {headline,body,ctaLabel,ctaUrl}, links) => marketingShell(headline || 'See what is new', `<p>Hi ${esc(name || 'there')},</p><p>${esc(body || '')}</p><p style="margin:22px 0"><a href="${esc(ctaUrl || APP_URL)}" style="background:#12222D;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;display:inline-block;font-weight:600">${esc(ctaLabel || 'Open Better Real Estate')}</a></p>`, links);

// Fetch only from the fixed provider API; never follow email-supplied URLs.
exports.retrieveReceivedEmail = async id => {
 if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw Error('Invalid received email ID');
 const r=await fetch('https://api.resend.com/emails/receiving/'+encodeURIComponent(id),{headers:{Authorization:'Bearer '+RESEND_KEY},signal:AbortSignal.timeout(12000),redirect:'error'});
 if(!r.ok)throw Error('Received email retrieval failed');return r.json();
};

exports.sendOutreachApprovalAlert = a => send(a.to,a.title,shell(a.title,'<p>'+esc(a.body)+'</p>'+button(a.url,'Review partner email')),a.body+'\n'+a.url,{idempotencyKey:a.key,signal:AbortSignal.timeout(8000)});

exports.sendMorningOutreachAlert = (to, count, idempotencyKey) => {
  const url = APP_URL.replace(/\/$/, '') + '/?view=emailcenter';
  const subject = 'Your Better outreach drafts are ready';
  const message = `${count} outreach draft${count === 1 ? ' is' : 's are'} ready in Email Center. You can edit, approve, or decline each one. No outreach has been sent.`;
  return send(to, subject, shell(subject, `<p>${esc(message)}</p><p><a href="${esc(url)}">Review drafts in Better</a></p>`),
    `${message}\n\n${url}`, {idempotencyKey, signal:AbortSignal.timeout(6000)});
};
