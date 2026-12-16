const directory = require('../api/data/emails.json');
const seats = new Map();
for (const { email, constituency } of directory) {
  if (!email || !constituency) continue;
  const key = email.trim().toLowerCase();
  seats.set(key, seats.has(key) ? '' : constituency);
}

function line(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function postcodeFor(value, body) {
  // Older forms (including Defund the BBC) merge the postcode into the letter.
  // Only accept a labelled postcode or a postcode on the final line.
  const supplied = line(value);
  const match = supplied || body.match(/\bmy postcode is[ \t]+([a-z]{1,2}\d[a-z0-9]?[ \t]*\d[a-z]{2})\b/i)?.[1]
    || body.trimEnd().split('\n').pop().trim();
  const compact = match.replace(/[ \t]/g, '').toUpperCase();
  return /^(?:[A-Z]{1,2}\d[A-Z0-9]?|GIR)\d[A-Z]{2}$/.test(compact)
    ? compact.slice(0, -3) + ' ' + compact.slice(-3) : '';
}

module.exports = function withContactDetails({ body, userName, userEmail, postcode, constituency, to }) {
  // Replace only a previously generated trailing block, never the letter itself.
  const text = body.trimEnd().replace(/\r?\n\r?\nConstituent contact details\r?\n(?:Name: [^\r\n]+\r?\n)?Email: [^\r\n]+(?:\r?\nPostcode: [^\r\n]+)?(?:\r?\nConstituency: [^\r\n]+)?$/, '');
  const name = line(userName);
  const pc = postcodeFor(postcode, text);
  const seat = line(constituency) || seats.get(line(to).toLowerCase());
  return [text, '', 'Constituent contact details', ...[
    name && 'Name: ' + name,
    'Email: ' + userEmail,
    pc && 'Postcode: ' + pc,
    seat && 'Constituency: ' + seat,
  ].filter(Boolean)].join('\n');
};
