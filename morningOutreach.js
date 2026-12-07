const store = require('./store');
const ai = require('./ai');
const mailer = require('./mailer');
const policy = require('./policy');
const communications = require('./communications');
const {memberSegments} = require('./memberSegments');

const prefix = 'morning-outreach-';
const audiences = {
  unstarted: 'Help members take one first action, such as saving buying criteria or starting the free course.',
  active: 'Invite members to download the iPhone app to stay connected and share Better with a collaborator.',
  dormant: 'Invite previously engaged members to return with one current task or tell us where they got stuck.',
  property: 'Ask how their listing went and offer help reviewing it. Do not assume the listing failed or is still available.'
};

const standardCopy = {
  unstarted: {
    subject:'One way to get started on Better',
    headline:'Put your Better account to work',
    body:'Hi,\n\nIf you’re buying, add what you’re looking for so people know what kinds of properties to bring you. If you’re wholesaling, look at Buyers Looking before sharing your next property. Just getting started? Try the first lesson of the free wholesaling course.\n\nReply and tell me what you’re working on if you’d like a hand getting started.'
  },
  active: {
    subject:'Keep Better handy on your iPhone',
    headline:'Bring your real estate network with you',
    body:'Hi,\n\nIf you use an iPhone, you can browse properties and keep up with conversations in the Better app. Sign in with the account you already use. If you know someone you’d like to work with on Better, feel free to pass this along.'
  },
  dormant: {
    subject:'What would bring you back to Better?',
    headline:'Pick up where you left off',
    body:'Hi,\n\nIf you have a deal you’re evaluating, open Better and bring one thing you want to move forward. You can update what you’re buying or pick up an existing conversation. If there’s something that made Better hard to use, I’d like to hear about it.'
  },
  property: {
    subject:'How did your property post go?',
    headline:'Let’s check in on your listing',
    body:'Hi,\n\nI wanted to see how your property post went. Did you hear from anyone useful? If there’s something you wish had worked differently, reply and let me know. If the property is still available, I’m happy to look at what you were hoping to get from the post.'
  }
};

function easternTime(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type,part.value]));
  return {day:values.year+'-'+values.month+'-'+values.day, hour:values.hour};
}

async function insert(row) {
  if (store.FILE_MODE) {
    const db = await store.loadDB();
    if (db.emailBroadcasts.some(item => item.id === row.id)) return false;
    db.emailBroadcasts.push(row);
    await store.saveDB(db);
    return true;
  }
  const table = store.tableFor('emailBroadcasts');
  const result = await store.sql(
    `INSERT INTO ${table}(id,data,updated_at) VALUES($1,$2,now()) ON CONFLICT(id) DO NOTHING RETURNING id`,
    [row.id,JSON.stringify(row)]
  );
  return result.length === 1;
}

async function replace(row, previous) {
  if (store.FILE_MODE) {
    const db = await store.loadDB();
    const i = db.emailBroadcasts.findIndex(item => item.id === previous.id && item.status === previous.status && item.revision === previous.revision);
    if (i < 0) return false;
    db.emailBroadcasts[i] = row;
    await store.saveDB(db);
    return true;
  }
  const table = store.tableFor('emailBroadcasts');
  const result = await store.sql(
    `UPDATE ${table} SET data=$2,updated_at=now() WHERE id=$1 AND data->>'status'=$3 AND data->>'revision'=$4 RETURNING id`,
    [row.id,JSON.stringify(row),previous.status,String(previous.revision)]
  );
  return result.length === 1;
}

function reviewRows(db) {
  return (db.emailBroadcasts || []).filter(row => row.status === 'morning_review');
}

function archives(db) {
  return (db.emailBroadcasts || [])
    .filter(row => row.id?.startsWith(prefix) && row.segment &&
      ['queued','sending','sent','morning_declined'].includes(row.status))
    .sort((a,b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 60)
    .map(row => ({
      id:row.id, subject:row.subject, segment:row.segment, status:row.status,
      createdAt:row.createdAt, scheduledAt:row.scheduledAt, finishedAt:row.finishedAt,
      sentCount:Number(row.sentCount || 0), failedCount:Number(row.failedCount || 0)
    }));
}

function pending(db) {
  const users = new Map((db.users || []).map(user => [user.id,user]));
  return reviewRows(db).sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map(row => ({
    id:row.id, revision:row.revision, subject:row.subject, headline:row.headline, body:row.body,
    ctaLabel:row.ctaLabel, ctaUrl:row.ctaUrl, segment:row.segment+(row.source==='standard'?' · Standard copy':''), createdAt:row.createdAt,
    recipients:communications.eligibleBroadcastUsers(db,row.audience).map(({id}) => {
      const {name,username,email} = users.get(id);
      return {id,name,username,email};
    })
  }));
}

async function decide(db, id, revision, decision, adminId, input) {
  const previous = reviewRows(db).find(row => row.id === id);
  if (!previous || previous.revision !== revision) throw Object.assign(new Error('This draft changed. Refresh Email Center and review it again.'),{status:409});
  const revised = {...previous, revision:revision+1};
  if (decision === 'decline') revised.status = 'morning_declined';
  else {
    if (input.audience?.kind !== 'selected') throw new Error('Select the members for this draft before approving.');
    const emptySave = decision === 'save' && !input.audience.userIds?.length;
    const content = communications.normalizeBroadcastInput(emptySave ? {...input,audience:{kind:'all'}} : input,adminId);
    if (emptySave) content.audience = {kind:'selected',userIds:[]};
    if (decision === 'approve' && !communications.eligibleBroadcastUsers(db,content.audience).length) throw new Error('No eligible recipients selected.');
    Object.assign(revised,content,{id:previous.id,createdAt:previous.createdAt, status:decision === 'approve'?'queued':'morning_review'});
  }
  if (!(await replace(revised,previous))) throw Object.assign(new Error('This draft changed. Refresh Email Center and review it again.'),{status:409});
  return revised;
}

async function run(now = new Date(), {manual=false} = {}) {
  const {day,hour} = easternTime(now);
  if (!manual && hour !== '08') return {skipped:true};
  const db = await store.loadDB();
  const admins = (db.users || []).filter(user => user.role==='admin' && !user.demo && policy.isAdminEmail(user.email) && (manual || user.settings?.morningOutreachEnabled !== false));
  if (!admins.length) return {skipped:true};
  const id = prefix+day;
  let job = (db.emailBroadcasts || []).find(row => row.id === id);
  if (!job) {
    job = {id, revision:0, status:'morning_generating', createdAt:now.toISOString()};
    if (!(await insert(job))) return {skipped:true};
  } else if (job.status === 'morning_alerted' || job.status === 'morning_empty') return {skipped:true};
  else if (job.status !== 'morning_generated') {
    if (now.getTime()-Date.parse(job.attemptedAt || job.createdAt) < 2*60000) return {skipped:true};
    const claimed = {...job, revision:job.revision+1, status:'morning_generating', attemptedAt:now.toISOString()};
    if (!(await replace(claimed,job))) return {skipped:true};
    job = claimed;
  }
  if (job.status === 'morning_generating') {
    const excluded = new Set((db.emailBroadcasts || []).filter(row =>
      (row.status==='sending'||row.status==='queued'||Date.parse(row.finishedAt || row.createdAt)>=now.getTime()-7*86400000) &&
      ['sending','queued','sent'].includes(row.status)
    ).flatMap(row => [...(row.sentUserIds || []), ...(row.status==='sent'?[]:row.audience?.userIds || [])]));
    const groups = memberSegments(db,communications.eligibleBroadcastUsers(db),now.getTime()).segments
      .map(group => ({...group,members:group.members.filter(member => member.eligible && !excluded.has(member.id)).slice(0,200)}))
      .filter(group => group.count);
    if (!groups.length) {
      await replace({...job,status:'morning_empty',revision:job.revision+1},job);
      return {generated:0};
    }
    let copy, source = 'ai';
    try {
      copy = await ai.generateMorningOutreach(groups.map(group => ({key:group.id,goal:audiences[group.id]})));
      for (const group of groups) {
        const text = copy.find(value => value.key === group.id);
        if (!text?.subject || !text.headline || !text.body) throw new Error('Missing outreach copy for '+group.id);
      }
    } catch (error) {
      console.warn('[morning-outreach-copy]',error.message);
      source = 'standard';
      copy = groups.map(group => ({key:group.id,...standardCopy[group.id]}));
    }
    for (const group of groups) {
      const text = copy.find(value => value.key === group.id);
      const app = group.id === 'active';
      await insert({
        id:id+'-'+group.id, revision:0, status:'morning_review', segment:group.label, source, createdAt:now.toISOString(),
        subject:text.subject.slice(0,140), headline:text.headline.slice(0,160),
        body:text.body.slice(0,1800)+'\n\nAndrew Cox\nFounder, Better Real Estate',
        ctaLabel:app?'Download for iPhone':'Open Better Real Estate',
        ctaUrl:app?'https://apps.apple.com/us/app/better-real-estate/id6828996701':'https://betterrealestate.org/',
        sender:'partners', audience:{kind:'selected',userIds:group.members.map(member => member.id)}
      });
    }
    const generated = {...job,status:'morning_generated',readyAt:new Date().toISOString(),count:groups.length,revision:job.revision+1};
    if (!(await replace(generated,job))) return {skipped:true};
    job = generated;
  }
  if (mailer.configured()) {
    await Promise.all(admins.map(user => mailer.sendMorningOutreachAlert(user.email,job.count,id+'-'+user.id)));
    await replace({...job,status:'morning_alerted',revision:job.revision+1},job);
  }
  return {generated:job.count};
}

module.exports = {run,pending,archives,decide,easternTime};
