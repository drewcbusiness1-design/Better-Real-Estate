const assert = require('node:assert/strict');
const {app,cookie,getDB} = require('./connected-fixture');
const ai = require('../ai');
const mailer = require('../mailer');
const outreach = require('../morningOutreach');
const {summaryFor} = require('../notificationCounts.cjs');
let generated = 0;
let alerts = 0;
ai.configured = () => true;
ai.generateMorningOutreach = async groups => {
  generated++;
  assert(groups.every(g=>Object.keys(g).sort().join() === 'goal,key'));
  return groups.map(g=>({key:g.key,subject:g.key+' subject',headline:'Better Real Estate',body:'Hi, here is one thing to try today.'}));
};
mailer.configured = () => true;
mailer.sendMorningOutreachAlert = async (email,count,key) => {
  assert.equal(email,'admin@example.test');
  assert(count>=3);
  assert.match(key,/morning-outreach-.*-admin/);
  alerts++;
};
const db = getDB();
for (const u of db.users) u.marketingOptIn = true;
const at = new Date();
at.setTime(at.getTime()-9*86400000);
db.listings[0].archivedAt=at.toISOString();
db.listings[0].availabilityStatus='archived';
const now = new Date();
(async()=>{
  assert.deepEqual(outreach.easternTime(new Date('2026-03-08T12:00:00Z')),{day:'2026-03-08',hour:'08'});
  assert.deepEqual(outreach.easternTime(new Date('2026-11-01T13:00:00Z')),{day:'2026-11-01',hour:'08'});
  await outreach.run(now,{manual:true});
  await outreach.run(now,{manual:true});
  assert.equal(generated,1);
  assert.equal(alerts,1);
  const drafts=outreach.pending(getDB());
  assert(drafts.length>=3);
  assert(getDB().emailBroadcasts.every(row=>!['queued','sending'].includes(row.status)));
  assert.equal(summaryFor(getDB(),getDB().users.find(u=>u.id==='admin')).destinations.emailcenter,drafts.length);
  assert.equal(summaryFor(getDB(),getDB().users.find(u=>u.id==='buyer')).destinations.emailcenter,undefined);
  const [one,two,three]=drafts;
  const save={...one,body:'Edited copy',audience:{kind:'selected',userIds:[]}};
  await outreach.decide(getDB(),one.id,0,'save','admin',save);
  assert.equal(outreach.pending(getDB()).find(d=>d.id===one.id).body,'Edited copy');
  await assert.rejects(outreach.decide(getDB(),one.id,0,'decline','admin'),/changed/);
  await outreach.decide(getDB(),one.id,1,'decline','admin');
  const approve={...two,audience:{kind:'selected',userIds:two.recipients.map(p=>p.id)}};
  if (approve.audience.userIds.length) {
    await outreach.decide(getDB(),two.id,0,'approve','admin',approve);
    await assert.rejects(outreach.decide(getDB(),two.id,0,'approve','admin',approve),/changed/);
    assert.equal(getDB().emailBroadcasts.filter(row=>row.status==='queued').length,1);
  }
  assert(outreach.pending(getDB()).some(d=>d.id===three.id));
  ai.generateMorningOutreach = async () => { throw new Error('fixture AI unavailable'); };
  await outreach.run(new Date(now.getTime()+86400000),{manual:true});
  assert(outreach.pending(getDB()).some(d=>d.segment.includes('Standard copy')));
  assert.equal(alerts,2);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  try {
    const base='http://127.0.0.1:'+server.address().port+'/api/admin/email-center';
    const url=base+'/morning-drafts/generate';
    const admin={cookie:cookie('admin')};
    const response=await fetch(base,{headers:admin});
    assert.equal(response.status,200);
    const center=await response.json();
    assert(center.morningDrafts.some(row=>row.id===three.id));
    assert(!center.morningHistory.some(row=>row.id===three.id));
    assert(center.morningHistory.some(row=>row.id===one.id&&row.status==='morning_declined'));
    assert(!center.broadcasts.some(row=>row.id===two.id));
    assert(center.morningHistory.every(row=>!row.recipients&&!row.audience&&!row.body));
    assert.equal((await fetch(base,{headers:{cookie:cookie('buyer')}})).status,403);
    const saved=await fetch(base+'/broadcasts/'+one.id,{headers:admin});
    assert.equal((await saved.json()).broadcast.body,'Edited copy');

    for (const [user,status] of [[null,401],['buyer',403]]) {
      assert.equal((await fetch(url,{method:'POST',headers:user?{cookie:cookie(user)}:{}})).status,status);
    }
  } finally {await new Promise(resolve=>server.close(resolve));}
  console.log('PASS morning outreach: Eastern clock, daily deduplication, individual edits and decisions, admin alert and access, no unapproved sending.');
})().catch(error=>{console.error(error);process.exitCode=1;});
