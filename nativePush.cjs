'use strict';
// Direct APNs delivery. No third-party notification provider. Secrets stay server-side.
const http2 = require('node:http2');
const crypto = require('node:crypto');
const notificationCounts = require('./notificationCounts.cjs');
const SOUND = 'better-bark.wav';
const configured = () => ['APNS_TEAM_ID','APNS_KEY_ID','APNS_PRIVATE_KEY','APNS_TOPIC'].every(k => Boolean(process.env[k]));
function deliveryError(stage,error) {
  // Never retain/log raw OpenSSL messages, stacks, keys, tokens or request data.
  const failure=new Error('APNs delivery failed.');
  const code=String(error?.code||'');
  failure.code=/^(ERR_[A-Z0-9_]{1,70}|E[A-Z]{2,30}|APNS_[A-Z_]{1,40})$/.test(code)?code:'APNS_OPERATION_FAILED';
  failure.apnsStage=['key-parse','key-validation','jwt-sign','http2-connect','http2-request','timeout'].includes(stage)?stage:'delivery';
  return failure;
}
function signingKey() {
  const raw=String(process.env.APNS_PRIVATE_KEY||'');
  let pem=raw.replace(/\\n/g,'\n');
  // Hosting settings can flatten PEM line breaks. Restore framing only for a
  // complete PKCS#8 block with canonical Base64; never extract or guess key data.
  if(!pem.includes('\n')) {
    const single=pem.match(/^\s*-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/);
    const body=single?.[1].replace(/\s+/g,'');
    if(body&&/^[A-Za-z0-9+/]+={0,2}$/.test(body)&&body.length%4===0&&Buffer.from(body,'base64').toString('base64')===body)
      pem=`-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
  }
  let key;
  try { key=crypto.createPrivateKey(pem); }
  catch(error) { throw deliveryError('key-parse',error); }
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')
    throw deliveryError('key-validation',{code:'APNS_INVALID_KEY_TYPE'});
  return key;
}
function jwt() {
  const head = Buffer.from(JSON.stringify({alg:'ES256',kid:process.env.APNS_KEY_ID})).toString('base64url');
  const body = Buffer.from(JSON.stringify({iss:process.env.APNS_TEAM_ID,iat:Math.floor(Date.now()/1000)})).toString('base64url');
  const data = `${head}.${body}`;
  const key=signingKey();
  let signature;
  try { signature=crypto.sign('sha256',Buffer.from(data),{key,dsaEncoding:'ieee-p1363'}); }
  catch(error) { throw deliveryError('jwt-sign',error); }
  if(signature.length!==64)throw deliveryError('jwt-sign',{code:'APNS_INVALID_SIGNATURE_LENGTH'});
  return `${data}.${signature.toString('base64url')}`;
}
async function send(device,payload,live=false) {
  // A signing failure must not leave an HTTP/2 session and timer behind.
  const authorization=`bearer ${jwt()}`;
  const badgeOnly=!live&&!payload.aps?.alert&&!payload.aps?.sound;
  return new Promise((resolve,reject) => {
    let client;
    try { client=http2.connect(device.environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com'); }
    catch(error) { reject(deliveryError('http2-connect',error));return; }
    let settled=false;
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);client.destroy();error?reject(error):resolve(result);};
    const timer=setTimeout(()=>finish(deliveryError('timeout',{code:'APNS_TIMEOUT'})),8000);
    client.on('error',error=>finish(deliveryError('http2-connect',error)));
    let req;
    try { req=client.request({':method':'POST',':path':`/3/device/${device.token}`,authorization,'apns-topic':process.env.APNS_TOPIC+(live?'.push-type.liveactivity':''),'apns-push-type':live?'liveactivity':'alert','apns-priority':live||badgeOnly?'5':'10',...(badgeOnly?{'apns-collapse-id':'bre-icon-badge'}:{}),'apns-expiration':String(Math.floor(Date.now()/1000)+3600),'content-type':'application/json'}); }
    catch(error) { finish(deliveryError('http2-request',error));return; }
    let status,body='';req.on('response',headers=>{status=Number(headers[':status']);});req.on('data',chunk=>{body+=chunk;});req.on('error',error=>finish(deliveryError('http2-request',error)));
    req.on('end',()=>{let reason='';try{reason=JSON.parse(body).reason||'';}catch{}finish(null,{status,reason});});req.end(JSON.stringify(payload));
  });
}
function pushAlertsPaused(preferences, now) {
  if (Date.parse(preferences.pausedUntil) > now.getTime()) return true;
  if (!preferences.sleepEnabled) return false;
  const start = preferences.sleepStart ?? 22 * 60;
  const end = preferences.sleepEnd ?? 7 * 60;
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:preferences.timeZone || 'UTC'
  }).formatToParts(now);
  const minutes = 60 * Number(parts.find(p=>p.type==='hour').value) + Number(parts.find(p=>p.type==='minute').value);
  return start < end ? minutes >= start && minutes < end : start > end && (minutes >= start || minutes < end);
}
function eventsFor(db,user,now=new Date()) {
  const prefs=user.settings?.notificationPrefs||{};
  const push=user.settings?.nativePushPreferences||{};
  if (pushAlertsPaused(push, now)) return [];
  const followed = push.followedOnly ? new Set((db.follows || []).filter(row=>row.followerId===user.id).map(row=>row.followingId)) : null;
  const messages=prefs.messages===false?[]:(db.messages||[]).filter(x=>x.toUserId===user.id&&!x.read&&(!followed||followed.has(x.fromUserId))).map(x=>{
    // Message previews are visible on the lock screen when the recipient enables
    // notification previews in iOS Settings. Never include message IDs or tokens.
    const sender=db.users.find(u=>u.id===x.fromUserId);
    const senderName=String(sender?.name||x.fromName||'Someone').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,60)||'Someone';
    const preview=String(x.body||'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,180);
    return {id:'message:'+x.id,at:x.at,title:senderName,body:preview||'Sent you a message.',view:'messages'};
  });
  const deals=push.messagesOnly||user.settings?.notifyOnMatch===false||prefs.deals===false||prefs.savedSearches===false?[]:(db.dealNotifications||[]).filter(x=>x.userId===user.id&&!x.read).map(x=>({id:'deal:'+x.id,at:x.at,title:'A new real estate update',body:'Open Better to see the latest opportunity.',view:'savedsearches'}));
  const canReviewOutreach = !push.messagesOnly && prefs.emailcenter !== false && !user.demo &&
    Number(notificationCounts.summaryFor(db,user).destinations.emailcenter || 0) > 0;
  const pendingDays = canReviewOutreach ? new Set((db.emailBroadcasts || [])
    .filter(row => row.status === 'morning_review')
    .map(row => row.id?.match(/^morning-outreach-\d{4}-\d{2}-\d{2}(?=-)/)?.[0]).filter(Boolean)) : new Set();
  const outreach = pendingDays.size ? (db.emailBroadcasts || [])
    .filter(row => pendingDays.has(row.id) && ['morning_generated','morning_alerted'].includes(row.status))
    .map(row => ({
      id:'outreach:'+row.id, at:row.readyAt || row.attemptedAt || row.createdAt,
      title:'Better outreach drafts are ready', body:'Open Email Center to review your drafts.', view:'emailcenter'
    })) : [];
  return [...messages,...deals,...outreach].filter(x=>x.id&&!Number.isNaN(Date.parse(x.at))).sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
}
function payloadFor(event,badgeCount=0) {
  return {aps:{alert:{title:event.title,body:event.body},sound:SOUND,badge:badgeCount},url:`https://betterrealestate.org/?view=${event.view}`};
}
function register(app,{requireAuth,saveDB,deliver=send}) {
  app.get('/api/native-push/status',requireAuth,async(req,res)=>res.json({ready:configured()}));
  const validate=(req,res)=>{
    const token=String(req.body?.token||'').toLowerCase();
    if(!/^[0-9a-f]{64,512}$/.test(token)){res.status(400).json({error:'Invalid device token.'});return null;}return token;
  };
  app.post('/api/native-push/devices',requireAuth,async(req,res)=>{
    if(!configured())return res.status(503).json({error:'Push delivery has not been configured.'});
    const token=validate(req,res);if(!token)return;
    const environment=req.body?.environment;if(!['sandbox','production'].includes(environment))return res.status(400).json({error:'Invalid push environment.'});
    req.db.nativePushDevices ||= [];
    const id=crypto.createHash('sha256').update(environment+':'+token).digest('hex');
    const existing=req.db.nativePushDevices.find(x=>x.id===id&&x.userId===req.user.id);
    req.db.nativePushDevices=req.db.nativePushDevices.filter(x=>x.token!==token);
    const owned=req.db.nativePushDevices.filter(x=>x.userId===req.user.id).sort((a,b)=>a.since.localeCompare(b.since));
    if(owned.length>=5)req.db.nativePushDevices=req.db.nativePushDevices.filter(x=>x.id!==owned[0].id);
    req.db.nativePushDevices.push(existing||{id,userId:req.user.id,token,environment,since:new Date().toISOString(),seen:[]});
    await saveDB(req.db);res.json({registered:true});
  });
  app.delete('/api/native-push/devices',requireAuth,async(req,res)=>{
    const token=validate(req,res);if(!token)return;
    const removed=(req.db.nativePushDevices||[]).filter(x=>x.userId===req.user.id&&x.token===token);
    req.db.nativePushDevices=(req.db.nativePushDevices||[]).filter(x=>!(x.userId===req.user.id&&x.token===token));
    await saveDB(req.db);
    // Clear this installation's badge when it unregisters/signs out. A provider
    // outage must not prevent sign-out; do not retain its token just to retry.
    for(const device of removed){try{await deliver(device,{aps:{badge:0}});}catch(error){const safe=deliveryError(error?.apnsStage,error);console.error('[native-push] badge clear failed',JSON.stringify({stage:safe.apnsStage,code:safe.code}));}}
    res.json({removed:true});
  });
}
async function dispatch({loadDB,saveDB,deliver=send}) {
  if(!configured())return {configured:false,sent:0};
  const db=await loadDB();let sent=0,failed=0,attempted=0,eligible=0,badgeUpdates=0;const deadline=Date.now()+18000;const devices=(db.nativePushDevices||[]).length;const unreadMessages=(db.messages||[]).filter(x=>!x.read).length;
  for(const user of db.users||[]){
    const userDevices=(db.nativePushDevices||[]).filter(x=>x.userId===user.id);
    if(!userDevices.length)continue;
    const badgeCount=notificationCounts.summaryFor(db,user).total;
    for(const device of userDevices){
      const seen=new Set(device.seen||[]);
      if(Date.now()>deadline)break;
      let deliveryFailed=false;
      const attempt=async payload=>{
        let result;attempted++;
        try{result=await deliver(device,payload);}catch(error){failed++;deliveryFailed=true;const safe=deliveryError(error?.apnsStage,error);console.error('[native-push] delivery error',JSON.stringify({stage:safe.apnsStage,code:safe.code}));return false;}
        if(result.status===410||['BadDeviceToken','Unregistered','DeviceTokenNotForTopic'].includes(result.reason)){
          console.error('[native-push] invalid device',JSON.stringify({status:result.status,reason:String(result.reason||'').slice(0,80)}));db.nativePushDevices=db.nativePushDevices.filter(x=>x!==device);deliveryFailed=true;return false;
        }
        if(result.status!==200){failed++;deliveryFailed=true;console.error('[native-push] APNs rejected',JSON.stringify({status:result.status,reason:String(result.reason||'').slice(0,80)}));return false;}
        device.badgeCount=badgeCount;sent++;return true;
      };
      const pending=eventsFor(db,user).filter(x=>x.at>=device.since&&!seen.has(x.id)).slice(0,20);eligible+=pending.length;for(const event of pending){
        if(Date.now()>deadline)break;
        if(!await attempt(payloadFor(event,badgeCount)))break;
        if(event.at>device.since){device.since=event.at;seen.clear();}
        seen.add(event.id);device.seen=[...seen];
      }
      // Badge-only APNs updates need no app execution or new alert. Sync old
      // unread items, network/admin changes, cross-device reads, and zero counts.
      // Persist only after APNs accepts it; retry failures on the next cron run.
      if(!deliveryFailed&&Date.now()<=deadline&&device.badgeCount!==badgeCount){
        if(await attempt({aps:{badge:badgeCount}}))badgeUpdates++;
      }
    }
  }
  db.nativePushDevices=(db.nativePushDevices||[]).filter(x=>(db.users||[]).some(u=>u.id===x.userId));
  await saveDB(db);return {configured:true,sent,failed,devices,eligible,attempted,unreadMessages,badgeUpdates};
}
module.exports={register,dispatch,eventsFor,payloadFor,configured,sendLive:(device,payload)=>send(device,payload,true)};
