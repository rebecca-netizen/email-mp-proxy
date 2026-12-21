// Contains Parliamentary information licensed under the Open Parliament Licence v3.0.
// https://www.parliament.uk/site-information/copyright-parliament/open-parliament-licence/
const directory = new Map(require('./data/emails.json').map(row=>[row.constituency,row]));
const parliament = 'https://members-api.parliament.uk/api/';
const finder = 'https://members.parliament.uk/FindYourMP';
const unavailable = (res, reason, choices=[]) => send(res, 200, {
  name: reason, party: null, email: null, constituency: choices.map(c=>c.name).join(' / '),
  contact_url: finder, person_id: null, choices: choices.map(({id,name})=>({id,name}))
});

const { lookup: emergencyLookup } = require('../lib/postcode-fallback');

// Bound upstream waits, including response-body reads. No upstream URL/error logging.
async function readJSON(url, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { cache: 'no-store', redirect: "error", signal: controller.signal });
    return { ok: r.ok, status: r.status, body: r.ok ? await r.json() : null };
  } finally {
    clearTimeout(timer);
  }
}

function emergencyResponse(postcode, res) {
  try {
    const mp = emergencyLookup(postcode);
    if (mp) {
      console.info('MP lookup: emergency success');
      return send(res, 200, mp);
    }
    console.warn('MP lookup: emergency unavailable');
  } catch (_) {
    console.warn('MP lookup: emergency data error');
  }
  return send(res, 503, { error: "We couldn't look up your MP just now. Please try again shortly." });
}

// ----- Build client allow-list from environment variables -----
function buildClientsFromEnv() {
  const result = {};

  const c1Id = process.env.CLIENT_1_ID;
  const c1Token = process.env.CLIENT_1_TOKEN;
  if (c1Id && c1Token) {
    result[c1Id] = {
      token: c1Token,
      active: true,
    };
  }

  const c2Id = process.env.CLIENT_2_ID;
  const c2Token = process.env.CLIENT_2_TOKEN;
  if (c2Id && c2Token) {
    result[c2Id] = {
      token: c2Token,
      active: true,
    };
  }

  return result;
}

const CLIENTS = buildClientsFromEnv();

// ----- Helpers -----
function setCORS(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, X-Client-Id, X-Client-Token"
  );
}

function send(res, status, body) {
  setCORS(res);
  res.setHeader('Cache-Control','private, no-store');
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

// ----- Serverless function (CommonJS export) -----
module.exports = async function (req, res) {
  try {
    // CORS preflight
    if (req.method === "OPTIONS") {
      setCORS(res);
      res.statusCode = 200;
      return res.end();
    }

    // ===== CLIENT AUTH via env-driven CLIENTS map =====
    const clientId = req.headers["x-client-id"] || req.query.client_id || null;
    const clientToken = req.headers["x-client-token"] || req.query.token || null;

    if (!clientId || !clientToken) {
      return send(res, 401, { error: "Missing client credentials" });
    }

    const client = CLIENTS[clientId];
    if (!client || !client.active || client.token !== clientToken) {
      return send(res, 403, { error: "Invalid or inactive client" });
    }
    // ===== END CLIENT AUTH =====

    const { postcode } = req.query || {};
    if (!postcode) return send(res, 400, { error: "postcode is required" });


    if (typeof postcode !== 'string' || postcode.length > 32) return send(res,400,{error:'Invalid postcode'});
    const pc = postcode.toUpperCase().replace(/\s/g,'');
    if (!/^(?:[A-Z]{1,2}\d[A-Z0-9]?\d[A-Z]{2}|GIR0AA)$/.test(pc)) return send(res,400,{error:'Invalid postcode'});
    const choice = req.query.constituency_id;
    const result = await readJSON(parliament+'Location/Constituency/Search?searchText='+pc)
      .catch(()=>null);
    if (!result?.ok || !Array.isArray(result.body?.items) || !result.body.items.length) {
      if (choice) return unavailable(res,'Please confirm your constituency with Parliament');
      return emergencyResponse(pc,res);
    }
    const seats = result.body.items.map(item=>item.value);
    if (result.body.totalResults!==seats.length || seats.some(s=>!Number.isInteger(s?.id)||!s.name||s.endDate))
      return unavailable(res,'Please check your constituency with Parliament');
    const seat = choice ? seats.find(s=>String(s.id)===choice) : seats.length===1 ? seats[0] : null;
    if (!seat) return unavailable(res,'Check your constituency before contacting an MP',seats);
    const member = seat.currentRepresentation?.member?.value;
    const h = member?.latestHouseMembership;
    if (!Number.isInteger(member?.id) || !member.nameDisplayAs || h?.membershipFromId!==seat.id ||
        h.house!==1 || h.membershipEndDate || !h.membershipStatus?.statusIsActive)
      return unavailable(res,'No current MP confirmed',[seat]);
    const row = directory.get(seat.name);
    // Never attach a predecessor's address to a newly elected member.
    let email = row?.mp_name===member.nameDisplayAs ? row.email : null;
    if (!email) {
      const contacts = await readJSON(parliament+'Members/'+member.id+'/Contact',2000).catch(()=>null);
      if (contacts?.ok && Array.isArray(contacts.body?.value)) {
        const list = contacts.body.value.filter(x=>[1,4].includes(x.typeId)&&x.email?.trim());
        const office = list.find(x=>x.isPreferred)||list.find(x=>x.typeId===1)||list[0];
        email = office?.email.trim();
      }
    }
    return send(res,200,{
      name:member.nameDisplayAs, party:member.latestParty?.name || null,
      email:email && /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email) ? email : null,
      constituency:seat.name, person_id:null, parliament_member_id:member.id,
      contact_url:'https://members.parliament.uk/member/'+member.id+'/contact'
    });
  } catch {
    return send(res,503,{error:'MP lookup unavailable'});
  }
};
