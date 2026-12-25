'use strict';
const {randomUUID}=require('node:crypto');
function check(ok,message='This action is no longer available.',status=409){
 if(!ok) throw Object.assign(new Error(message),{status});
}
function field(value,min,max){
 const s=typeof value==='string'?value.trim():'';
 check(s.length>=min&&s.length<=max,'Check the length of each field.',400);
 return s;
}
const roles=['service','buyer','seller','lender'];
const eligible=u=>u&&!u.demo&&!u.suspended&&!u.banned&&!u.deletedAt;
const active=j=>j.stage==='Open'&&j.deadline>=new Date().toISOString().slice(0,10);
function create(user,b,cleanStates){
 const market=cleanStates([b.market])[0];
 check(market&&roles.includes(b.role),'Choose a state and role.',400);
 check(Number.isSafeInteger(b.budget)&&b.budget>0&&b.budget<=100000,'Enter $1 to $100,000 in whole dollars.',400);
 const deadline=field(b.deadline,10,10);
 const date=new Date(deadline+'T00:00:00Z');
 check(Number.isFinite(+date)&&date.toISOString().slice(0,10)===deadline&&deadline>=new Date().toISOString().slice(0,10),'Choose today or later (UTC).',400);
 return {id:randomUUID(),owner:user.id,title:field(b.title,3,80),scope:field(b.scope,10,1000),city:field(b.city,2,60),market,role:b.role,budget:b.budget,deadline,created:Date.now(),stage:'Open',history:[]};
}
function actions(j,id,visible){
 const mine=j.owner===id, worker=j.worker===id, a=[];
 const add=(key,label)=>a.push({key,label});
 if(j.stage==='Open'){
   if(mine)add('close','Close job');
   else if(active(j)&&visible(j.owner))add('accept','Accept job');
 }
 if(worker&&j.stage==='In progress'){
   add('submit','Submit work');
   if(!j.delivery)add('leave','Give up job');
 }
 if(mine&&j.stage==='Submitted'){
   add('approve','Approve work');
   add('revise','Request changes');
 }
 if(mine&&j.stage==='Payment due')add('sent','Mark payment sent');
 if(worker&&j.stage==='Payment sent')add('receipt','Confirm payment received');
 if(worker&&j.stage==='Payment sent')add('missing','Payment missing');
 if(mine&&j.stage==='Check payment')add('recheck','Ask worker to check again');
 if(worker&&j.stage==='Check payment')add('receipt','Confirm payment received');
 return a;
}
function transition(original,id,b,visible){
 const j=structuredClone(original);
 check(actions(j,id,visible).some(x=>x.key===b.key),'This job has changed. Refresh and try again.');
 switch(b.key){
  case 'accept':j.worker=id;j.stage='In progress';break;
  case 'leave':check(!j.delivery);delete j.worker;j.stage='Open';break;
  case 'close':j.stage='Closed';break;
  case 'submit':j.delivery=field(b.delivery,5,1000);j.stage='Submitted';break;
  case 'revise':j.stage='In progress';break;
  case 'approve':j.stage='Payment due';break;
  case 'sent':j.stage='Payment sent';j.sentAt=Date.now();break;
  case 'missing':j.stage='Check payment';break;
  case 'recheck':j.stage='Payment sent';break;
  case 'receipt':j.stage='Receipt confirmed';j.receivedAt=Date.now();break;
 }
 j.history.push({at:Date.now(),actor:id,action:b.key});
 return j;
}
function board(db,user,visible){
 const markets=user.investmentMarkets||[], selected=user.roles?.length?user.roles:[user.role];
 const jobs=[];
 for(const j of db.opportunities){
  const mine=j.owner===user.id,assigned=j.worker===user.id;
  if(!mine&&(!visible(j.owner)||(!active(j)&&!assigned)))continue;
  const {id,title,scope,city,market,role,budget,deadline,created}=j;
  jobs.push({id,title,scope,city,market,role,budget,deadline,created,mine,assigned,revision:j.history.length,
   poster:mine?null:visible(j.owner),match:!mine&&active(j)&&markets.includes(market)&&selected.includes(role),
   stage:j.stage==='Open'&&!active(j)?'Expired':j.stage,
   worker:mine&&j.worker?visible(j.worker):null,sentAt:j.sentAt,receivedAt:j.receivedAt,delivery:mine||assigned?j.delivery:undefined,
   actions:actions(j,user.id,visible)});
 }
 jobs.sort((a,b)=>Number(b.match)-Number(a.match)||b.created-a.created);
 const people=db.users.filter(u=>u.id!==user.id&&visible(u.id)&&markets.some(m=>u.investmentMarkets?.includes(m)))
 .sort((a,b)=>score(b)-score(a)).slice(0,3).map(u=>visible(u.id));
 function score(u){return Number((u.roles||[u.role]).some(r=>selected.includes(r==='buyer'?'seller':r==='seller'?'buyer':'service')));}
 return {jobs,people,roles,markets};
}
function register(app,{requireAuth,saveDB,cleanStates,isAffiliateOnlyUser,US_STATES,store=require('./store')}){
 const route=()=>async(req,res)=>{
  try{
   res.set('Cache-Control','no-store');

   const {user,db}=req;
   check(eligible(user)&&!isAffiliateOnlyUser(user),'Member account required.',403);
   // Search results stop at 60. Resolve participants against the full member index.
   const cards=new Map(db.users.map(u=>[u.id,u]));
   const visible=id=>{
    const u=cards.get(id);
    if(u&&id!==user.id&&eligible(u)&&!isAffiliateOnlyUser(u))return {id,name:u.name||u.username||'Member'};
   };
   if(req.method==='GET'||req.method==='HEAD')return res.json({...board(db,user,visible),states:[...US_STATES]});
   check(user.emailVerified===true,'Verify your email first.',403);
   const b=req.body||{};
   check(!Array.isArray(b)&&typeof b==='object','Invalid request.',400);
   if(!req.params.id)check(db.opportunities.filter(j=>j.owner===user.id&&j.created>Date.now()-3600000).length<10,'Please wait before posting more jobs.',429);
   const old=req.params.id&&db.opportunities.find(x=>x.id===req.params.id);
   if(req.params.id)check(old&&(old.owner===user.id||visible(old.owner)),'Listing unavailable.',404);
   if(old)check(b.revision===old.history.length,'Job changed. Refresh before continuing.');
   const next=old?transition(old,user.id,b,visible):create(user,b,cleanStates);
   if(store.FILE_MODE){
    const fresh=await store.loadDB();
    if(old)check(JSON.stringify(fresh.opportunities.find(x=>x.id===old.id))===JSON.stringify(old));
    fresh.opportunities=fresh.opportunities.filter(x=>x.id!==next.id).concat(next);
    fresh.__writeJobs=true;await saveDB(fresh);
   }else if(!old)await store.sql('INSERT INTO '+store.tableFor('opportunities')+' (id,data,updated_at) VALUES ($1,$2::jsonb,now())',[next.id,JSON.stringify(next)]);
   else{
    const rows=await store.sql('UPDATE '+store.tableFor('opportunities')+' SET data=$1::jsonb,updated_at=now() WHERE id=$2 AND data=$3::jsonb RETURNING id',[JSON.stringify(next),old.id,JSON.stringify(old)]);
    check(rows.length===1,'This job changed. Refresh and try again.');
   }
   res.json({id:next.id,stage:next.stage});
  }catch(e){res.status(e.status||500).json({error:e.status?e.message:'Could not load or save jobs.'});}
 };
 app.get('/api/jobs',requireAuth,route());
 app.post('/api/jobs',requireAuth,route());
 app.post('/api/jobs/:id',requireAuth,route());
}
function removeMember(db,id){
 db.__writeJobs=true;
 db.opportunities=(db.opportunities||[]).filter(j=>j.owner!==id).map(j=>{

  j.history=j.history.filter(event=>event.actor!==id);
  if(j.worker===id){delete j.worker;delete j.delivery;j.stage='Closed';delete j.sentAt;delete j.receivedAt;}
  return j;
 });
}
module.exports={register,create,board,transition,removeMember};
