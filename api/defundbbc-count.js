// Count accepted sends only. The Clicks sheet is shared across campaigns.
function* records(csv) {
  let row = [], field = '', quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (c === '"') {
      if (quoted && csv[i+1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ',') {
      row.push(field);
      field = '';
    } else if (!quoted && (c === '\n' || c === '\r')) {
      if (field || row.length) yield [...row, field];
      field = '';
      row = [];
    } else field += c;
  }
  if (quoted) throw Error('Incomplete CSV');
  if (field || row.length) yield [...row, field];
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    const response = await fetch(process.env.SHEET_CSV_URL);
    if (!response.ok) throw Error('Sheet unavailable');
    const rows = records(await response.text());
    const header = rows.next().value.map(h => h.trim());
    const columns = ['Timestamp','Event','Email','UserEmail','Body','Page'].map(h => header.indexOf(h));
    if (columns.includes(-1)) throw Error('Unexpected sheet');
    const [time,event,mp,sender,body,page] = columns;
    let count = 0;
    for (const row of rows) {
      if (row[event] !== 'mp-email-sent' || !row[time] || !row[mp]?.includes('@') ||
          !row[sender]?.includes('@') || !row[body]?.trim()) continue;
      const tag = row[page]?.trim();
      // Older forms omitted Page. Match their campaign text only on untagged sends.
      if (tag === 'defundbbc' || (!tag && /BBC|licen[cs]e fee|tv licen|household levy|british broadcasting/i.test(row[body]))) count++;
    }
    if (!count) throw Error('Empty log');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15');
    return res.status(200).json({ count });
  } catch {
    return res.status(503).json({ error: 'Count unavailable' });
  }
};
