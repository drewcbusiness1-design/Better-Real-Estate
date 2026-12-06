const assert = require('node:assert/strict');
const {memberSegments} = require('../memberSegments');

const now = Date.parse('2026-12-06T12:00:00Z');
const ago = days => new Date(now-days*86400000).toISOString();
const users = ['fresh','poster','inquiry','removed','past','active','duplicate','optout','demo','admin','sold','expired'].map(id => ({
  id, name:id, email:id+'@example.test', createdAt:ago(5), emailVerified:id!=='fresh',
  role:id==='admin'?'admin':'buyer', demo:id==='demo'
}));
users.find(u=>u.id==='duplicate').email='POSTER@example.test';
users.find(u=>u.id==='removed').lastRemovedListingAt=ago(1);
users.find(u=>u.id==='fresh').buyBoxes=[{active:true,updatedAt:null,states:[]}];
const listing = (id, extra={}) => ({id,ownerId:id,createdAt:ago(8),...extra});
const db = {users,listings:[
  listing('poster'), listing('inquiry'), listing('sold',{sold:true}), listing('expired',{expiresAt:ago(1)})
],saves:[
  {userId:'past',createdAt:ago(31)}, {userId:'active',createdAt:ago(2)}, {userId:'duplicate',createdAt:ago(2)}
],buyerResponses:[{userId:'active', listingId:'inquiry', status:'question',updatedAt:ago(2)}]};
const result = memberSegments(db,users.filter(u=>!['optout','fresh'].includes(u.id)),now);
const by = id => result.segments.find(group=>group.id===id);
const ids = id => by(id).members.map(u=>u.id);
assert.deepEqual(ids('property'),['poster','removed']);
assert.deepEqual(ids('unstarted'),['fresh','optout']);
assert.deepEqual(ids('active'),['active','duplicate','expired','inquiry','sold']);
assert.deepEqual(ids('dormant'),['past']);
assert.equal(result.metrics.members,10);
assert.equal(result.metrics.firstAction,8);
assert.equal(result.metrics.emailEligible,7);
assert.equal(result.metrics.unverified,1);
assert(!Object.hasOwn(by('active').members.find(u=>u.id==='duplicate'),'email'));

const {app,cookie,getDB} = require('./connected-fixture');
(async () => {
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const send = (url, id, method='GET') => fetch('http://127.0.0.1:'+server.address().port+url,{
    method, headers:id?{cookie:cookie(id)}:{}
  });
  try {
    assert.equal((await send('/api/admin/member-segments')).status,401);
    assert.equal((await send('/api/admin/member-segments','buyer')).status,403);
    getDB().users.find(u=>u.id==='seller').marketingOptIn=true;
    assert.equal((await send('/api/listings/listing','seller','DELETE')).status,200);
    const response=await send('/api/admin/member-segments','admin');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const report=await response.json();
    const property=report.segments.find(group=>group.id==='property');
    assert.deepEqual(property.members.map(u=>u.id),['seller']);
    assert.equal(property.eligible,1);
    assert.equal(getDB().listings.some(l=>l.id==='listing'),false);
    console.log('PASS member segments: grouping, inquiry signals, eligibility, deduplication, admin access and removal history.');
  } finally { await new Promise(resolve=>server.close(resolve)); }
})().catch(error=>{console.error(error);process.exitCode=1;});
