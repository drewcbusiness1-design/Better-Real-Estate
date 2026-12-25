const {test}=require('node:test'),assert=require('node:assert/strict');
const {register,create,transition,board,removeMember}=require('../opportunities');
const users=['poster','worker','rival'].map(id=>({id,name:id,emailVerified:true,roles:['service'],investmentMarkets:['NJ']}));
const visible=id=>users.find(u=>u.id===id);
const clean=xs=>xs.filter(s=>s==='NJ');
const task={title:'Property photos',scope:'Five exterior photos',market:'NJ',city:'Trenton',budget:80,deadline:'2099-12-31',role:'service'};
const start=()=>create(users[0],task,clean);
const act=(j,id,key,delivery)=>transition(j,id,{key,delivery},visible);
test('required terms, eligible deadline and fixed dollar price',()=>{
 for(const field of [{market:'ZZ'},{deadline:'2027-02-29'},{budget:-1},{scope:''},{budget:0.1}])assert.throws(()=>create(users[0],{...task,...field},clean));
 const j=start();j.deadline='2001-01-01';assert.throws(()=>act(j,'worker','accept'));
});
test('single worker and private work, no self assignment',()=>{
 const j=start();assert.throws(()=>act(j,'poster','accept'));
 const a=act(j,'worker','accept');assert.throws(()=>act(a,'rival','accept'));
 assert.equal(act(a,'worker','leave').stage,'Open');
 const b=act(a,'worker','submit','delivered');
 assert.equal(board({users,opportunities:[b]},users[2],visible).jobs.length,0);
 assert.throws(()=>act(b,'rival','approve'));
 assert.equal(act(b,'poster','revise').stage,'In progress');
});
test('poster reports sent and only worker confirms once',()=>{
 let j=act(start(),'worker','accept');
 assert.throws(()=>act(j,'worker','receipt'));
 j=act(act(j,'worker','submit','delivered'),'poster','approve');
 assert.throws(()=>act(j,'worker','sent'));
 j=act(j,'poster','sent');assert.throws(()=>act(j,'poster','receipt'));
 j=act(act(j,'worker','missing'),'poster','recheck');
 j=act(j,'worker','receipt');assert(j.receivedAt);assert.throws(()=>act(j,'worker','receipt'));
 const db={opportunities:[j]};removeMember(db,'worker');assert(!j.delivery);removeMember(db,'poster');assert(!db.opportunities.length);
});
test('conditional database update rejects two simultaneous acceptances',async()=>{
 const j=start(),db={users,opportunities:[j]},routes={};let row=JSON.stringify(j);
 const store={tableFor:()=> 'kv_opportunities',sql:async(q,[next,id,old])=>{
  assert.match(q,/AND data=\$3::jsonb RETURNING id/);if(old!==row)return [];row=next;return [{id}]}};
 register({get(){},post:(p,m,h)=>routes[p]=h},{store,isAffiliateOnlyUser:u=>u.affiliate});
 async function claim(user){
  const res={code:200,set(){},status(n){this.code=n;return this},json(){}};
  await routes['/api/jobs/:id']({user,db,method:'POST',params:{id:j.id},body:{key:'accept',revision:0}},res);return res.code;
 }
 assert.equal(await claim({...users[1],emailVerified:false}),403);assert.equal(await claim({...users[1],affiliate:true}),403);
 assert.deepEqual(await Promise.all([claim(users[1]),claim(users[2])]),[200,409]);
});
