// Run: node --test tests/
// Exit Initiated tag, Update Home block, booking-save block.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  availabilityLabel, updateHomeBlockReason, bookingBlockReason,
  isBlockedCoreStatus, activeExitUids, hasActiveExit,
} = require('../api/_exits');

// ── pure helpers ──────────────────────────────────────────────────────────

test('label: Dead with an active TMD exit reads Exit Initiated; stored value untouched', () => {
  assert.equal(availabilityLabel('Dead', true), 'Exit Initiated');
  assert.equal(availabilityLabel('Dead', false), 'Dead');
  assert.equal(availabilityLabel('Available', true), 'Available'); // called off: back on sale
  assert.equal(availabilityLabel(null, false), 'Available');
});

test('core statuses that block Update Home — codes and labels', () => {
  for (const s of ['EI', 'Exit Initiated', 'Dead', 'Frf', 'Forfeit', 'CPA', 'Cancelled Post AMA', 'Sd', 'Sold', ' sold ']) {
    assert.equal(isBlockedCoreStatus(s), true, s);
  }
  for (const s of ['CS', 'Coming soon', 'Rdy', 'Ready', 'Bkd', 'Booked', 'Arc', 'Archive', 'BH', '', null]) {
    assert.equal(isBlockedCoreStatus(s), false, String(s));
  }
});

test('Update Home: blocked on Dead / Sold / exit / blocked core / hidden on core', () => {
  assert.match(updateHomeBlockReason({ availability: 'Dead' }), /Dead/);
  assert.match(updateHomeBlockReason({ availability: 'Sold' }), /Sold/);
  assert.match(updateHomeBlockReason({ availability: 'Dead', exitActive: true }), /Exit initiated/);
  assert.match(updateHomeBlockReason({ availability: 'Available', coreStatus: 'Forfeit' }), /Forfeit/);
  assert.match(updateHomeBlockReason({ availability: 'Available', coreStatus: 'CPA' }), /CPA/);
  assert.match(updateHomeBlockReason({ availability: 'Available', coreStatus: 'EI' }), /EI/);
  assert.match(updateHomeBlockReason({ availability: 'Available', coreHidden: true }), /hidden on the app/);
});

test('Update Home: allowed on live homes', () => {
  assert.equal(updateHomeBlockReason({ availability: 'Available', coreStatus: 'Coming soon' }), null);
  assert.equal(updateHomeBlockReason({ availability: 'Available', coreStatus: 'Ready' }), null);
  assert.equal(updateHomeBlockReason({ availability: 'Booked', coreStatus: 'Booked' }), null);
  assert.equal(updateHomeBlockReason({ availability: null }), null);
  assert.equal(updateHomeBlockReason({}), null);
});

test('booking: refused on Dead and on an active exit, allowed otherwise', () => {
  assert.match(bookingBlockReason({ availability: 'Dead' }), /not for sale/);
  assert.match(bookingBlockReason({ availability: 'Dead', exitActive: true }), /exit/);
  assert.match(bookingBlockReason({ availability: 'Available', exitActive: true }), /exit/);
  assert.equal(bookingBlockReason({ availability: 'Available' }), null);
  assert.equal(bookingBlockReason({ availability: 'Booked' }), null);
  assert.equal(bookingBlockReason({ availability: null }), null);
});

test('activeExitUids: reads only active rows; null when TMD is missing or fails', async () => {
  let seen;
  const fake = { query: async (sql, params) => { seen = { sql, params }; return { rows: [{ property_uid: 'OHGC1177' }] }; } };
  const s = await activeExitUids(() => fake, ['OHGC1177', 'OHGD1270', 'OHGC1177', '']);
  assert.deepEqual([...s], ['OHGC1177']);
  assert.match(seen.sql, /status = 'active'/);
  assert.deepEqual(seen.params, [['OHGC1177', 'OHGD1270']]);
  assert.equal(await activeExitUids(() => null, ['X']), null);
  const broken = { query: async () => { throw new Error('down'); } };
  assert.equal(await activeExitUids(() => broken, ['X']), null);
  assert.equal(await hasActiveExit(() => broken, 'X'), false);
  assert.deepEqual([...(await activeExitUids(() => fake, []))], []);
});

// ── route handlers with stubbed DB / core / auth ──────────────────────────

const API = path.join(__dirname, '..', 'api');
function stub(rel, exportsObj) {
  const file = require.resolve(path.join(API, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
}
function fresh(rel) {
  const file = require.resolve(path.join(API, rel));
  delete require.cache[file];
  return require(file);
}
function fakeRes() {
  const res = { statusCode: 200, body: undefined, headersSent: false, headers: {} };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = c => { res.statusCode = c; return res; };
  res.json = b => { res.body = b; res.headersSent = true; return res; };
  res.end = () => { res.headersSent = true; return res; };
  return res;
}

// World the stubs read from, reset per test.
let world;
function setWorld(w) {
  world = Object.assign({ availability: 'Available', exits: [], core: { ok: true, status: 200, data: { home: { listingStatus: 'Coming soon' } } }, patches: [], writes: [] }, w);
}

const fakePool = {
  query: async (sql, params) => {
    if (/FROM properties WHERE core_home_id/.test(sql)) return { rows: [{ uid: 'OHTEST1', availability_status: world.availability || 'Available' }] };
    if (/SELECT availability_status FROM demand_details/.test(sql)) return { rows: world.availability ? [{ availability_status: world.availability }] : [] };
    if (/^\s*SELECT p\.\*/.test(sql)) return { rows: [{ uid: 'OHTEST1', city: 'Gurgaon', core_home_id: 536 }] };
    if (/\b(INSERT|UPDATE|DELETE)\b/.test(sql)) world.writes.push(sql);
    return { rows: [{ id: 1 }] };
  },
};
const fakeTmd = { query: async (sql, params) => ({ rows: params[0].filter(u => world.exits.includes(u)).map(u => ({ property_uid: u })) }) };

stub('_db.js', {
  pool: fakePool, tmdPool: () => fakeTmd, logActivity: () => {},
  isHiddenTestUnit: async () => false,
});
stub('_auth.js', {
  requireAuth: async () => ({ email: 'tester@example.com', role: 'admin' }),
  canEdit: () => true, setCors: () => {},
});
stub('_core.js', {
  coreFetch: async (p, opts) => {
    if (p === '/get-home-details/') return world.core;
    if (p === '/update-home/') { world.patches.push(opts.body); return { ok: true, status: 200, data: { message: 'ok' } }; }
    throw new Error('unexpected core call ' + p);
  },
});
stub('_cpdb.js', { saveChannelPartnerEmail: async () => {} });
stub('_email.js', {
  buildBookingEmail: () => ({ subject: 's', html: 'h' }), buildBrokerEmail: () => ({ subject: 's', html: 'h' }),
  cityRecipients: () => [], sendMail: async () => {},
});
stub('_whatsapp.js', { bookingAlert: async () => {} });

const updateHome = fresh('core-home/update.js');
const booking = fresh('booking-details/[uid].js');

async function publish(homeId = 536) {
  const res = fakeRes();
  await updateHome({ method: 'POST', body: { homeId }, query: {}, headers: {} }, res);
  return res;
}

test('Update Home route: refused (409) and nothing sent to core for not-for-sale homes', async () => {
  const cases = [
    [{ availability: 'Dead', exits: ['OHTEST1'] }, /Exit initiated/],
    [{ availability: 'Dead' }, /Dead/],
    [{ availability: 'Sold' }, /Sold/],
    [{ core: { ok: false, status: 404, data: { error: 'Home not found' } } }, /hidden on the app/],
    [{ core: { ok: true, status: 200, data: { home: { listingStatus: 'Sold' } } } }, /Sold/],
    [{ core: { ok: true, status: 200, data: { home: { listing_status: 'Forfeit' } } } }, /Forfeit/],
  ];
  for (const [w, re] of cases) {
    setWorld(w);
    const res = await publish();
    assert.equal(res.statusCode, 409, JSON.stringify(w));
    assert.equal(res.body.success, false);
    assert.match(res.body.error, re);
    assert.equal(world.patches.length, 0, 'must not PATCH core');
  }
});

test('Update Home route: a live home still publishes as Coming Soon', async () => {
  setWorld({ availability: 'Available' });
  const res = await publish();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(world.patches.length, 1);
  assert.equal(world.patches[0].listingStatus, 'CS');
  // core down (500) does not block a live home — the dashboard check covers Dead/Sold
  setWorld({ availability: 'Available', core: { ok: false, status: 500, data: {} } });
  const res2 = await publish();
  assert.equal(res2.statusCode, 200);
});

async function postBooking(action, extra = {}) {
  const res = fakeRes();
  await booking({ method: 'POST', query: { uid: 'OHTEST1' }, headers: {},
    body: { action, buyer_name: 'Test Buyer', consideration_amount: 5000000, ...extra } }, res);
  return res;
}

test('booking route: save / send / send_cp refused on Dead and on an active exit, nothing written', async () => {
  for (const w of [{ availability: 'Dead' }, { availability: 'Dead', exits: ['OHTEST1'] }]) {
    for (const action of ['save', 'send', 'send_cp']) {
      setWorld(w);
      const extra = action === 'save' ? {} : { booking_date: '2026-12-01', payment_screenshot_url: 'https://res.cloudinary.com/test/y.png' };
      const res = await postBooking(action, extra);
      assert.equal(res.statusCode, 409, `${action} ${JSON.stringify(w)}: ${JSON.stringify(res.body)}`);
      assert.match(res.body.error, /not for sale|exit/);
      assert.equal(world.writes.length, 0, 'no booking row / status write: ' + world.writes.join(' | '));
    }
  }
});

test('booking route: send_alert refused on Dead and on an active exit', async () => {
  for (const w of [{ availability: 'Dead' }, { availability: 'Dead', exits: ['OHTEST1'] }]) {
    setWorld(w);
    const res = await postBooking('send_alert', { booking_id: 7 });
    assert.equal(res.statusCode, 409, `${JSON.stringify(w)}: ${JSON.stringify(res.body)}`);
    assert.match(res.body.error, /not for sale|exit/);
    assert.equal(world.writes.length, 0);
  }
});

test('booking route: draft save on an Available home still works', async () => {
  setWorld({ availability: 'Available' });
  const res = await postBooking('save');
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
  // the Booked write never overwrites a Dead row, even if one slips in between check and write
  assert.ok(world.writes.some(sql => /IS DISTINCT FROM 'Dead'/.test(sql)));
});
