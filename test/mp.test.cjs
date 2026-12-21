const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..');
// Synthetic test credentials only. No calls to live services.
process.env.CLIENT_1_ID = 'test-client';
process.env.CLIENT_1_TOKEN = 'test-token';

const emails = require('../api/data/emails.json');
const helper = require('../lib/postcode-fallback');
const names = require('../lib/postcodes/names.json');
function fresh() {
  delete require.cache[require.resolve('../api/mp')];
  return require('../api/mp');
}
function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const auth = { 'x-client-id': 'test-client', 'x-client-token': 'test-token' };
async function call(handler, options = {}) {
  const res = { headers: {}, setHeader(k,v) { this.headers[k] = v; }, end(s) { this.body = s ? JSON.parse(s) : null; } };
  await handler({ method: 'GET', headers: auth, query: { postcode: 'SN15 1AA' }, ...options }, res);
  return res;
}
const data = zlib.gunzipSync(fs.readFileSync(path.join(root,'lib/postcodes/lookup.bin.gz')));
function findPostcode(con) {
  const id = names.indexOf(con);
  for (let at=0;at<data.length;at+=9) if(data.readUInt16LE(at+7)===id) return data.toString('ascii',at,at+7).trim();
}
const validPC = findPostcode('Chippenham');
const request = { query: { postcode: validPC } };

test('auth, preflight, missing input and invalid input preserve behavior without fetching', async () => {
  global.fetch = async () => { throw new Error('Unexpected fetch'); };
  const h = fresh();
  assert.equal((await call(h,{method:'OPTIONS',headers:{}})).statusCode,200);
  assert.equal((await call(h,{headers:{}})).statusCode,401);
  assert.equal((await call(h,{headers:{...auth,'x-client-token':'wrong'}})).statusCode,403);
  assert.equal((await call(h,{query:{}})).statusCode,400);

  assert.equal((await call(h,{query:{postcode:'London'}})).statusCode,400);
});
function seat(id=1,name='Chippenham',person=emails.find(x=>x.constituency===name)?.mp_name) {
  return {value:{id,name,currentRepresentation:{member:{value:{id:99,nameDisplayAs:person,
    latestParty:{name:'Test'},latestHouseMembership:{house:1,membershipFromId:id,membershipStatus:{statusIsActive:true}}}}}}};
}
const results=(...items)=>response({items,totalResults:items.length});
test('official primary and verified current directory',async()=>{
  global.fetch=async url=>{assert.match(url,/^https:\/\/members-api.parliament.uk\/api\/Location/);return results(seat())};
  let r=await call(fresh(),request);
  assert.equal(r.body.email,emails.find(x=>x.constituency==='Chippenham').email);
  assert.equal(r.body.parliament_member_id,99);
  assert.equal(r.body.contact_url,'https://members.parliament.uk/member/99/contact');
});
test('by-election and unavailable contact never use old email',async()=>{
  for(const email of [null,'new@example.org']){
    global.fetch=async url=>url.endsWith('/Contact')?response({value:[{typeId:1,email}]}):results(seat(1,'Chippenham','New MP'));
    assert.equal((await call(fresh(),request)).body.email,email);
  }
});
test('vacant seat suppresses former MP',async()=>{
 const item=seat();item.value.currentRepresentation=null;global.fetch=async()=>results(item);
 assert.equal((await call(fresh(),request)).body.email,null);
});
test('split postcode needs explicit valid choice',async()=>{
 global.fetch=async()=>results(seat(),seat(2,'Makerfield'));
 for(const id of [undefined,'222','2']){
  const r=await call(fresh(),{query:{postcode:validPC,constituency_id:id}});
  assert.equal(r.body.email,id==='2'?emails.find(x=>x.constituency==='Makerfield').email:null);
 }
});
test('exact fallback on service errors or no results',async()=>{
 for(const value of [response(null,429),response(null,500),results(),null]){
  global.fetch=async()=>{if(!value)throw Error('offline');return value};
  assert.equal((await call(fresh(),request)).body.constituency,'Chippenham');
 }
});
test('exact normalized lookup, reviewed filename aliases, and coverage exclusions',()=>{
  assert.deepEqual(helper.lookup(validPC.toLowerCase()),helper.lookup(validPC));
  assert.deepEqual(helper.lookup(validPC),helper.lookup(validPC.slice(0,-3)+' '+validPC.slice(-3)));
  for(const con of ['Ashford','Gorton and Denton','Montgomeryshire and Glyndŵr','Ynys Môn']){
    assert.equal(helper.lookup(findPostcode(con)).constituency,con);
  }
  for(const value of ['B1','ZZ99 9ZZ','SN15!1AA',null,[], 'x'.repeat(100)])assert.equal(helper.lookup(value),null);
  assert.equal(findPostcode('Birmingham Ladywood'),undefined);
  assert.equal(findPostcode('Aberafan Maesteg'),undefined);
  // Check sampled records including the first and last against decoded IDs.
  for(let i=0;i<data.length/9;i+=997){
    const pc=data.toString('ascii',i*9,i*9+7).trim();const con=names[data.readUInt16LE(i*9+7)];
    const row=emails.find(r=>r.constituency===con);const result=helper.lookup(pc);
    if(row.email)assert.equal(result.constituency,con);else assert.equal(result,null);
  }
  const end=data.length-9;const result=helper.lookup(data.toString('ascii',end,end+7).trim());
  assert.equal(result.constituency,names[data.readUInt16LE(end+7)]);
});


test('unknown postcode during outage fails safely',async()=>{
 global.fetch=async()=>response(null,503);
 assert.equal((await call(fresh(),{query:{postcode:'ZZ99 9ZZ'}})).statusCode,503);
});
