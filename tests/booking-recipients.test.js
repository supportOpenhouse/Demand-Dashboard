// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const { cityRecipients } = require('../api/_email');

test('Ghaziabad homes copy Priyanshi (CRM) on the booking mails', () => {
  assert.deepEqual(cityRecipients({ city: 'Ghaziabad' }), ['priyanshi.nema@openhouse.in']);
  assert.deepEqual(cityRecipients({ city: '  ghaziabad ' }), ['priyanshi.nema@openhouse.in']);
});

test('other cities and a missing home add nobody', () => {
  assert.deepEqual(cityRecipients({ city: 'Noida' }), []);
  assert.deepEqual(cityRecipients({ city: 'Gurgaon' }), []);
  assert.deepEqual(cityRecipients({ city: null }), []);
  assert.deepEqual(cityRecipients(null), []);
  assert.deepEqual(cityRecipients(undefined), []);
});
