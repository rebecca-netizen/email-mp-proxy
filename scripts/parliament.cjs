// Contains Parliamentary information licensed under the Open Parliament Licence v3.0.
// https://www.parliament.uk/site-information/copyright-parliament/open-parliament-licence/
'use strict'
const assert = require('node:assert/strict')
const directory = require('../api/data/emails.json')
const apply = process.argv.includes('--apply')
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms))
const base='https://members-api.parliament.uk/api/'
const day=86400000
const iso=t=>new Date(t).toISOString().slice(0,10)
const today=iso(Date.now())
const since=process.env.PARLIAMENT_SINCE || iso(Date.now()-21*day)
assert(/^\d{4}-\d{2}-\d{2}$/.test(since)&&since<=today)
async function get(endpoint){
  for(let n=0;n<4;n++){
    try {
      const res=await fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(20000)})
      if(!res.ok)throw Error('Parliament HTTP '+res.status)
      return await res.json()
    } catch(e){if(n===3)throw e;await pause(1500*2**n)}
  }
}
async function db(path,body,prefer='return=minimal'){
  assert(url && key && new URL(url).origin===url && url.startsWith('https://') &&
    new URL(url).hostname.endsWith('.supabase.co'),'Missing or invalid database configuration')
  const res=await fetch(url+'/rest/v1/'+path,{redirect:'error',signal:AbortSignal.timeout(45000),
    method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
    headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:prefer}})
  const text=await res.text()
  if(!res.ok)throw Error('Database '+path.split('?')[0]+' '+res.status+' '+(text.startsWith('{')?JSON.parse(text).code:''))
  return text?JSON.parse(text):null
}
async function members(){
 const bySeat=new Map()
 for(let skip=0;skip<650;skip+=20){
   const page=await get(base+'Location/Constituency/Search?skip='+skip+'&take=20')
   assert.equal(page.totalResults,650)
   for(const {value:s} of page.items){
     const mp=s.currentRepresentation?.member?.value || null
     assert(!s.endDate && !bySeat.has(s.name) && (s.currentRepresentation===null ||
       (mp?.latestHouseMembership?.membershipFromId===s.id && mp.latestHouseMembership.membershipStatus.statusIsActive)))
     bySeat.set(s.name,{id:s.id,mp})
   }
 }
 assert.equal(bySeat.size,650)
 const seats=directory.map(row=>{
   const data=bySeat.get(row.constituency)
   assert(data && row.mp_name===(data.mp?.nameDisplayAs||null) && row.party===(data.mp?.latestParty?.name||null),
     'Directory needs review: '+row.constituency)
   return {...row,...data}
 })
 const current=new Map(seats.filter(s=>s.mp).map(s=>[s.mp.id,s.mp]))
 const posts=[]
 for(const category of ['Government','Opposition']){
   const list=await get(base+'Posts/'+category+'Posts')
   for(const {value:p} of list)for(const h of p.postHolders||[]){
     const member_id=h.member?.value?.id
     if(!current.has(member_id)||h.endDate)continue
     posts.push({member_id,role_name:p.name,role_type:String(p.type),organisation:p.governmentDepartments?.[0]?.name||category,
       start_date:h.startDate.slice(0,10),source:'members_api_'+category.toLowerCase(),raw_json:{id:p.id,name:p.name}})
   }
 }
 assert(posts.length>=20)
 console.log('Current MPs',current.size,'government and opposition posts',posts.length)
 if(apply)console.log('Synced office emails',await db('rpc/refresh_commons_directory',{seats,posts}))
 return current
}
function clean(text){
 return String(text||'').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim()
}
async function speeches(term,from,to,add){
 const params=new URLSearchParams({'queryParameters.house':'Commons','queryParameters.startDate':from,
   'queryParameters.endDate':to,'queryParameters.searchTerm':'"'+term+'"'})
 const page=await get('https://hansard-api.parliament.uk/search.json?'+params)
 assert(Array.isArray(page.Contributions)&&Number.isInteger(page.TotalContributions))
 if(page.TotalContributions>page.Contributions.length){
   assert(from<to,'Hansard daily result cap reached; review required')
   const mid=iso((Date.parse(from)+Date.parse(to))/2)
   await speeches(term,from,mid,add)
   return speeches(term,iso(Date.parse(mid)+day),to,add)
 }
 for(const x of page.Contributions){
   const date=x.SittingDate.slice(0,10)
   assert(date>=from&&date<=to&&x.House==='Commons')
   if(!x.MemberId||!x.MemberName||!x.ContributionTextFull)continue
   assert(/^[a-f0-9-]{36}$/i.test(x.ContributionExtId)&&/^[a-f0-9-]{36}$/i.test(x.DebateSectionExtId))
   const title=clean(x.DebateSection)||'Commons debate'
   const slug=title.replace(/[^a-zA-Z0-9]/g,'')||'Debate'
   add({source_external_id:'hansard-'+x.ContributionExtId,source_name:'Commons Debate',signal_type:'speech',
     title,content:clean(x.ContributionTextFull),signal_timestamp:date,actor_name:x.MemberName,mp_member_id:x.MemberId,
     source_url:'https://hansard.parliament.uk/commons/'+date+'/debates/'+x.DebateSectionExtId+'/'+slug+'#contribution-'+x.ContributionExtId})
 }
}
async function questions(term,current,add){
 for(let skip=0;skip<500;skip+=100){
   const params=new URLSearchParams({searchTerm:'"'+term+'"',take:100,skip,house:'Commons',tabledWhenFrom:since})
   const page=await get('https://questions-statements-api.parliament.uk/api/writtenquestions/questions?'+params)
   assert(Array.isArray(page.results)&&Number.isInteger(page.totalResults))
   for(const {value:q} of page.results){
     if(q.house!=='Commons'||!q.askingMemberId||q.isWithdrawn||q.dateTabled.slice(0,10)<since)continue
     let name=current.get(q.askingMemberId)?.nameDisplayAs
     if(!name)name=(await get(base+'Members/'+q.askingMemberId)).value.nameDisplayAs
     const date=q.dateTabled.slice(0,10)
     add({source_external_id:'written-question-'+q.id,source_name:'Written Questions',signal_type:'written_question',
       title:q.heading||'Question '+q.uin,content:[clean(q.questionText),clean(q.answerText)].filter(Boolean).join('\n\nAnswer: '),
       signal_timestamp:date,actor_name:name,mp_member_id:q.askingMemberId,
       source_url:'https://questions-statements.parliament.uk/written-questions/detail/'+date+'/'+q.uin})
   }
   if(skip+page.results.length>=page.totalResults)return
   assert(page.results.length===100,'Incomplete written question results')
 }
 throw Error('Question search cap reached')
}
async function signals(current){
 const seed=await db('signals?select=issue_tags&source_external_id=like.hansard-*&order=created_at.asc&limit=60')
 const terms=[...new Set(seed.flatMap(x=>x.issue_tags||[]))]
 assert(terms.length>0&&terms.length<=10&&terms.every(t=>/^[a-z -]{3,60}$/i.test(t)))
 const rows=new Map()
 function add(row){
   const text=(row.title+' '+row.content).toLowerCase()
   const tags=terms.filter(term=>text.includes(term.toLowerCase()))
   if(!tags.length||!row.content)return
   rows.set(row.source_external_id,{...row,actor_house:'Commons',source_type:'parliament',
     is_campaign_relevant:true,issue_tags:tags,relevance_reason:'Matched: '+tags.join(', '),
     evidence_excerpt:row.content.slice(0,500)})
 }
 for(const term of terms){
   await speeches(term,since,today,add)
   await questions(term,current,add)
 }
 console.log('Verified Commons speeches and questions',rows.size,'since',since)
 assert(rows.size<1500)
 if(apply){
   const all=[...rows.values()]
   for(let i=0;i<all.length;i+=50)await db('rpc/import_commons_signals',{batch:all.slice(i,i+50)})
 }
}
async function votes(){
 const active=await db('campaign_relevant_divisions?select=division_id&active=eq.true')
 const ids=[...new Set(active.map(x=>x.division_id))]
 assert(ids.length<=100)
 for(const id of ids){
   assert(Number.isInteger(id))
   const d=await get('https://commonsvotes-api.parliament.uk/data/division/'+id+'.json')
   assert.equal(d.DivisionId,id)
   // Published totals and named voters are distinct. Never invent a missing vote.
   if(id===2071 && d.AyeCount===314 && d.Ayes.length===313) console.log('2071: published 314 ayes, 313 named')
   else assert.equal(d.Ayes.length,d.AyeCount)
   assert.equal(d.Noes.length,d.NoCount)
   const rows=new Map()
   for(const [field,vote] of Object.entries({Ayes:'aye',Noes:'no',AyeTellers:'teller_aye',NoTellers:'teller_no',NoVoteRecorded:'no_vote_recorded'})){
     for(const m of d[field]||[]){
       if(!m.MemberId||rows.has(m.MemberId))continue
       rows.set(m.MemberId,{division_id:id,member_id:m.MemberId,mp_name:m.Name,constituency:m.MemberFrom,party:m.Party,vote,raw_json:m})
     }
   }
   assert(rows.size>=600&&rows.size<=650)
   console.log('Verified division',id,rows.size)
   if(apply){
     const previous=await db('parliament_divisions?select=aye_count,no_count,raw_json->>PublicationUpdated&division_id=eq.'+id)
     if(previous[0]?.PublicationUpdated===d.PublicationUpdated && previous[0]?.aye_count===d.AyeCount && previous[0]?.no_count===d.NoCount)continue
     const merge='resolution=merge-duplicates,return=minimal'
     await db('parliament_divisions?on_conflict=division_id',{division_id:id,house:'Commons',division_date:d.Date.slice(0,10),
       title:d.Title,aye_count:d.AyeCount,no_count:d.NoCount,official_url:'https://votes.parliament.uk/Votes/Commons/Division/'+id,raw_json:d},merge)
     await db('mp_division_votes?on_conflict=division_id,member_id',[...rows.values()],merge)
   }
 }
}
async function main(){
 const current=await members()
 await signals(current)
 await votes()
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
