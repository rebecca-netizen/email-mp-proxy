const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../api/send-mp-email'), 'utf8');
const format = require('../lib/contact-details');
const data = { to: 'office@example.org', subject: 'Test', body: 'My own words.',
  userName: 'Jane Smith', userEmail: 'jane@example.org', postcode: 'se218ab',
  constituency: 'Dulwich and West Norwood' };

// Run the real handler with no network or live credentials.
async function submit(input, headers = {}) {
  let mail, log;
  const mod = {};
  vm.runInNewContext(source, {
    module: mod, console, URL,
    process: {env: { SENDGRID_API_KEY: 'fake', FROM_EMAIL: 'mailer@example.org', LOG_WEBHOOK_URL: 'mock' }},
    require(id) {
      if (id === '@sendgrid/mail') return {setApiKey() {}, async send(msg) {mail = msg;}};
      assert.equal(id, '../lib/contact-details');
      return format;
    },
    async fetch(url, options) { log = JSON.parse(options.body); }
  });
  const res = { setHeader() {}, end() {} };
  await mod.exports({method: 'POST', headers, body: input}, res);
  return {mail, log, status: res.statusCode};
}

for (const page of ['backourtroops', 'standup4brexit', 'no2eu', 'future', undefined]) {
  test('shared MP sender: ' + (page || 'legacy without page'), async () => {
    const {mail, log, status} = await submit({...data, page, consent: true});
    assert.equal(status, 200);
    assert.equal(mail.text, data.body + '\n\nConstituent contact details\nName: Jane Smith\nEmail: jane@example.org\nPostcode: SE21 8AB\nConstituency: Dulwich and West Norwood');
    assert.equal(mail.replyTo.email, data.userEmail);
    assert.equal(mail.from.email, 'mailer@example.org');
    assert.equal(mail.to, data.to);
    assert.equal(mail.subject, data.subject);
    assert.equal(log.body, mail.text);
    assert.equal(log.consent, true);
    assert.equal(format({...data, body: mail.text}), mail.text);
  });
}

test('Defund the BBC: read the template postcode and match the MP directory offline', async () => {
  const {mail} = await submit({...data, page: 'defundbbc', postcode: undefined,
    constituency: undefined, to: 'HELEN.HAYES.MP@parliament.uk',
    body: 'I am writing as your constituent and my postcode is SE218AB.\n\nEdited letter.'});
  assert.ok(mail.text.endsWith('Postcode: SE21 8AB\nConstituency: Dulwich and West Norwood'));
});

test('missing optional fields and an unrelated postcode in the letter', () => {
  assert.equal(format({body: 'I visited SW1A 1AA.', userEmail: data.userEmail}),
    'I visited SW1A 1AA.\n\nConstituent contact details\nEmail: jane@example.org');
});

test('missing or multiline contact email never reaches SendGrid', async () => {
  for (const userEmail of ['', '  ', 'a@example.org\nEmail: b@example.org']) {
    const result = await submit({...data, userEmail});
    assert.equal(result.status, 400);
    assert.equal(result.mail, undefined);
    assert.equal(result.log, undefined);
  }
});

for (const [domain, expected] of [
  ['www.standup4brexit.com', 'standup4brexit'],
  ['no2eu.co.uk', 'no2eu'],
  ['www.backourtroops.co.uk', 'backourtroops'],
  ['no2eu.co.uk.example.org', 'backourtroops'],
]) {
  test('campaign reporting for ' + domain, async () => {
    const origin = 'https://' + domain;
    const input = {...data, page: 'backourtroops'};
    assert.equal((await submit(input, {origin})).log.page, expected);
    assert.equal((await submit({...input, page: 'backourtroops-test'}, {referer: origin + '/email-your-mp'})).log.page, expected + '-test');
    assert.equal((await submit({...input, page: 'new-campaign'}, {origin})).log.page, 'new-campaign');
  });
}
