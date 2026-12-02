const fs=require('fs'),vm=require('vm'),assert=require('assert');
const source=fs.readFileSync('public/app.js','utf8');
class Element{
 constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs=attrs;this.children=[];this.events={};this.style={};this.dataset={};this.className=attrs.class||'';this.value=attrs.value||'';this.disabled=false;this.checked=false;this._text='';for(const [k,v]of Object.entries(attrs))if(k.startsWith('on'))this.events[k.slice(2)]=v;this.classList={add:(x)=>this.className+=' '+x,remove:()=>{},toggle:()=>{}};this.append(...(Array.isArray(children)?children:[children]));}
 append(...xs){this.children.push(...xs.filter(x=>x!==null&&x!==undefined));}appendChild(x){this.append(x);return x;}insertBefore(x){this.children.unshift(x);}get firstChild(){return this.children[0];}get childNodes(){return this.children;}replaceChildren(...xs){this.children=[];this.append(...xs);}setAttribute(key,value){this.attrs[key]=value;}addEventListener(k,fn){this.events[k]=fn;}dispatchEvent(e){this.events[e.type]?.(e);}focus(){}remove(){this.removed=true;}querySelector(){return null;}querySelectorAll(){return [];}get text(){return this._text+this.children.map(x=>x instanceof Element?x.text:String(x)).join(' ');}set textContent(x){this._text=x;this.children=[];}get textContent(){return this.text;}set innerHTML(x){this.children=[];this._text=x;}get innerHTML(){return this._text;}
}
let liveCalls=0, modal, notices=[];
const intro=new Element('div',{},[new Element('a',{href:'/?view=auth&mode=signup'},'Join Better')]);
intro.cloneNode=()=>{const anchor=new Element('a',{},'Join Better');const copy=new Element('div',{},[anchor]);copy.querySelector=()=>anchor;return copy;};
const state={view:'home',user:null};
const sandbox={homeIntro:intro,state,createBetterMascotRig:({variant,label})=>new Element('span',{class:'mascot-'+variant,'aria-label':label}),socialLinksBlock:()=>new Element('div'),URLSearchParams,location:{pathname:'/'},el:(...args)=>new Element(...args),iconSvg:()=>new Element('span'),twoUp:(...xs)=>new Element('div',{},xs),money:n=>'$'+Number(n).toLocaleString(),cents:n=>'$'+n/100,initials:s=>s.slice(0,2),avatarNode:()=>new Element('span'),formatChatTime:()=> 'Test time',roleLabel:u=>u.role,hasRole:(u,r)=>u.roles?.includes(r),membershipBadge:()=>null,toast:t=>notices.push(t),withButtonBusy:async(b,fn)=>fn(),buzz:()=>{},openFormModal:(...args)=>{modal=args;},go:(v,x)=>Object.assign(sandbox.state,{view:v},x),writeRoute:()=>{},render:()=>{},requestAnimationFrame:fn=>fn(),document:{querySelector:()=>null},window:{scrollTo:()=>{}},history:{length:1},setTimeout:()=>0,openListingDetail:()=>{},openPropertyShare:()=>{},refreshUnread:()=>{},renderTop:()=>{},renderTabs:()=>{}};
vm.createContext(sandbox);
function extract(name){const m=source.match(new RegExp('^(?:async )?function '+name+'\\(','m'));assert(m,name);const tail=source.slice(m.index+m[0].length),next=tail.search(/^(?:async )?function /m);return source.slice(m.index,next<0?source.length:m.index+m[0].length+next);}
vm.runInContext(source.slice(source.indexOf('const ROUTED_VIEWS'),source.indexOf('function writeRoute')),sandbox);
vm.runInContext(source.slice(source.indexOf('/* Shared screen context:'),source.indexOf('function renderHome()')),sandbox);
for(const name of ['renderHome','renderWhyBetter','renderHomeListing','renderDealPreview','renderPublicPropertyCard','capability','renderPublicNavigation','renderEarn','canEditProperty','renderFeed','propertyCard','renderDetail','dealCalculator','renderProfile','renderChat','renderPipeline','renderDealRoom'])vm.runInContext(extract(name),sandbox);
const all=(e,p)=>!(e instanceof Element)?[]:[...(p(e)?[e]:[]),...e.children.flatMap(x=>all(x,p))];
const tick=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  sandbox.applyRouteParams(new URLSearchParams('view=try&screen=detail'));
  assert.equal(sandbox.state.view,'home','old public demo links fall back to the homepage');
  assert(!source.includes('renderTryItOut'));
  sandbox.api=async(method,path)=>{
    assert.equal(method,'GET');
    assert.equal(path,'/api/public/deal-preview/buyer');
    return {property:{id:'live-property',market:'Trenton, NJ',propertyType:'Single family',asking:100000,confirmedDaysAgo:1,photo:'/api/img/11111111-1111-4111-8111-111111111111.jpg'}};
  };
  const home=sandbox.renderHome();
  await tick();
  const cards=all(home,e=>e.className.includes('public-property-card'));
  assert.equal(cards.length,1);
  assert(cards[0].text.includes('Trenton, NJ'));
  assert(cards[0].text.includes('Seller confirmed 1 day ago'));
  assert.equal(home.children[0].className,'homehero');
  assert.equal(all(home.children[0],e=>e.className.includes('public-property-card')).length,1);
  assert.equal(home.children[1].className,'home-tool-section home-scroll-section');
  for (const section of ['Try the tools','Better Dispo','Buyers Looking','Network & Messages','Wholesale Teams','Why Better','Social media built for real estate','Furnish and finish a property','See where the community is active','A community for the trades, too','Better teaches you how','Make better your standard.']) {
    assert(home.text.includes(section), section);
  }
  const nav=sandbox.renderPublicNavigation();
  for(const section of ['Earn','Listings','Tools','Download','Marketplace','AI Deal Analysis','Pricing']) assert(nav.text.includes(section),section);
  assert.equal(all(nav,e=>e.tag==='summary')[0].text,'Tools');
  assert.deepEqual(Array.from(nav.children, item => item.tag === 'details' ? item.children[0].text.trim().split(' ')[0] : item.attrs['aria-label'] || item.text),
    ['Earn', 'Listings', 'Pricing', 'Tools', 'Download']);
  assert.equal(all(nav,e=>e.tag==='a'&&e.text==='Earn')[0].attrs.href,'/?view=earn');
  sandbox.applyRouteParams(new URLSearchParams('view=earn'));
  assert.equal(sandbox.state.view,'earn');
  assert.equal(sandbox.routeUrl(),'/?view=earn');
  assert.equal(all(sandbox.renderPublicNavigation(),e=>e.tag==='a'&&e.text==='Earn')[0].attrs['aria-current'],'page');
  const earn=sandbox.renderEarn();
  assert.deepEqual(all(earn,e=>e.tag==='h2').map(e=>e.text),['Affiliate program','Referral program','Future jobs']);
  assert.equal(all(earn,e=>e.className==='earn-program-art').length,3);
  assert.equal(all(earn,e=>e.tag==='a'&&e.text==='Explore the affiliate program')[0].attrs.href,'/?view=affiliate');
  assert.equal(all(earn,e=>e.tag==='a'&&e.text==='Join Better to refer friends')[0].attrs.href,'/?view=auth&mode=signup');
  assert.equal(all(earn.children[1].children[2],e=>['a','button'].includes(e.tag)).length,0);
  assert(earn.text.includes('first qualifying purchase') && earn.text.includes('Credits cannot be withdrawn as cash'));
  sandbox.state.user={referralCode:'TEST'};
  assert.equal(all(sandbox.renderEarn(),e=>e.tag==='button'&&e.text==='Share your referral link').length,1);
  sandbox.state.user=null;
  assert.equal(all(home,e=>e.attrs.id==='why-better').length,1);
  assert.equal(all(nav,e=>e.tag==='a'&&e.text==='Pricing')[0].attrs.href,'/?view=pricing');
  assert.equal(all(nav,e=>e.tag==='a'&&e.text==='Download')[0].attrs.href,'https://apps.apple.com/us/app/better-real-estate/id6828996701');
  assert.equal(all(home,e=>e.tag==='a'&&e.text==='Learn wholesaling free')[0].attrs.href,'/?view=learn');
  const why=all(home,e=>e.attrs.id==='why-better')[0];
  assert.equal(all(why,e=>e.tag==='h3').length,5);
  assert.deepEqual(all(why,e=>e.className==='home-why-art').map(e=>e.attrs['data-art']),
    ['network','shop','markets','services']);
  assert.equal(all(why,e=>e.tag==='button'&&e.className==='btn-primary home-why-action'&&e.attrs['aria-haspopup']==='dialog').length,4);
  assert.equal(all(why,e=>e.className==='mascot-home').length,1);
  assert(!why.text.includes('buyer matching'));
  sandbox.applyRouteParams(new URLSearchParams('view=auth&mode=signup&next=learn'));
  assert.equal(sandbox.state.postAuthTarget.view,'learn');
  assert(sandbox.routeUrl().includes('next=learn'));
  sandbox.applyRouteParams(new URLSearchParams('view=auth&intent=buyer&property=listing&next=learn'));
  assert.equal(sandbox.state.postAuthTarget,null);
  assert(!sandbox.routeUrl().includes('next=learn'));
  assert.equal(all(cards[0],e=>e.tag==='img').length,1);
  assert.equal(all(cards[0],e=>e.tag==='img')[0].attrs.src,'/api/img/11111111-1111-4111-8111-111111111111.jpg');
  const noPhoto=sandbox.renderPublicPropertyCard({id:'live-property',market:'Trenton, NJ',asking:100000,confirmedDaysAgo:null,photo:null});
  assert.equal(all(noPhoto,e=>e.tag==='img').length,0);
  const signup=all(home,e=>e.tag==='a'&&e.text==='Join Better')[0];
  signup.events.click({button:0,preventDefault(){}});
  assert.equal(sandbox.state.authMode,'signup');
  const detail=all(cards[0],e=>e.tag==='a')[0];
  assert(detail.className.includes('btn-primary'));
  assert(detail.attrs.href.includes('property=live-property'));
  detail.events.click({button:0,preventDefault(){}});
  assert.equal(sandbox.state.authDealIntent,'buyer');
  assert.equal(sandbox.state.authPreviewId,'live-property');
  sandbox.api=async()=>({property:null});
  const empty=sandbox.renderHome();
  await tick();
  assert(empty.text.includes('No current listings to preview.'));
  assert.equal(all(empty,e=>e.className.includes('public-property-card')).length,0);
  sandbox.api=async()=>{throw Error('offline');};
  const unavailable=sandbox.renderHome();
  await tick();
  assert(unavailable.text.includes('The latest listing is temporarily unavailable.'));
  assert(unavailable.text.includes('Try the tools'));
  sandbox.api=async(method,path)=>{
    assert.equal(path,'/api/public/deal-preview/buyer?limit=3');
    return {properties:['latest','second','third'].map(id=>({ id, confirmedDaysAgo:null }))};
  };
  const preview=sandbox.renderDealPreview();
  await tick();
  assert.deepEqual(all(preview,e=>e.className.includes('property-preview-link')).map(link=>new URLSearchParams(link.attrs.href.slice(2)).get('property')),
    ['latest','second','third']);
  console.log('PASS homepage latest listing, CTA, selected-property signup, empty and unavailable states, and retired demo route');
sandbox.verifyBanner=()=>null;sandbox.trialBar=()=>null;sandbox.state={view:'feed',user:{id:'real-member'},feedMode:'for-you',access:{pro:true}};sandbox.api=async(method,path)=>{liveCalls++;assert.equal(path,'/api/feed?mode=for-you');return {feed:[{id:'live-property',address:'Live property',city:'Real market',ownerId:'real-owner',ownerName:'Real owner',propertyType:'Single family',asking:100000,photos:[]}],access:{pro:true}};};const live=await sandbox.renderFeed();assert(live.text.includes('Live property'));assert(!live.text.includes('SAMPLE'));assert.equal(liveCalls,1);assert.equal(sandbox.state.user.id,'real-member');console.log('PASS production renderer default retains live API context');
sandbox.state={view:'dealroom',detailId:'real-property',user:{id:'real-member'}};sandbox.renderVault=async()=>new Element('div');sandbox.api=async(method,path)=>{if(path.endsWith('/deal-room'))return {room:{stage:'intake',tasks:[]},listing:{address:'Live property',city:'Real market'},canManage:true,messages:[],offers:[]};if(path.endsWith('/comp-board'))return {board:{comps:[]}};if(path.endsWith('/activity'))return {activity:[]};throw Error(path);};const room=await sandbox.renderDealRoom();assert(room.text.includes('Transaction tools'));assert(room.text.includes('Collaborative comp board'));assert(all(room,e=>e.className==='ops-card deal-tools').length===1);console.log('PASS production Deal room retains full transaction tools');
const css=fs.readFileSync('public/style.css','utf8');assert(css.includes('height:62px'));assert(css.includes('height:48px'));assert(css.includes('#topbar .bar{padding:12px 14px;gap:8px}'));assert(!source.includes('better-preview.mp4'));
console.log('PASS existing logo dimensions and no public demo video');
})().catch(e=>{console.error(e);process.exit(1)});
