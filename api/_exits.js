// Exit Initiated (EI) and the "this home is not for sale" guards.
//
// When TMD starts an exit on a home it does three things in the same second:
//   * opens a row in TMD's property_exits with status 'active',
//   * sets our demand_details.availability_status to 'Dead',
//   * sets the core listing to 'EI' (hidden on the app and website).
// So in this dashboard an exit-in-progress home is stored as 'Dead', exactly like a
// home that really is dead. The ONLY place that tells the two apart is TMD's
// property_exits table. We read it (read-only, best effort) to:
//   * show admins an "Exit Initiated" tag instead of "Dead" — the stored value stays
//     'Dead', so every existing rule that hides Dead homes keeps working;
//   * give a clearer message when Update Home or a booking save is refused.
// If TMD is unreachable we fall back to the stored value: the home still reads
// "Dead" and is still blocked, because the block keys on 'Dead' itself.
//
// Pure helpers here are unit-tested in tests/exits.test.js.

const EXIT_LABEL = 'Exit Initiated';

// Core listing states in which a home must NOT be re-published by Update Home.
// get-home-details answers with the display label ("Sold", "Exit Initiated"...),
// update-home and the TMD push use the short code ("Sd", "EI"...) — accept both.
const BLOCKED_CORE_STATUSES = new Set([
  'ei', 'exit initiated',
  'dead',
  'frf', 'forfeit', 'forfeited',
  'cpa', 'cancelled post ama',
  'sd', 'sold',
]);

// Dashboard availability values on which Update Home is refused.
const BLOCKED_AVAILABILITY = new Set(['Dead', 'Sold']);

const norm = v => String(v == null ? '' : v).trim();

function isBlockedCoreStatus(code) {
  return BLOCKED_CORE_STATUSES.has(norm(code).toLowerCase());
}

// What the board shows: 'Exit Initiated' for a Dead home with an active TMD exit,
// otherwise the stored value.
function availabilityLabel(availability, exitActive) {
  const v = norm(availability) || 'Available';
  return (v === 'Dead' && exitActive) ? EXIT_LABEL : v;
}

// Reason Update Home is refused, or null when it is allowed.
//   availability  — our demand_details value (Dead / Sold / Booked / Available)
//   exitActive    — TMD has an active exit on the home
//   coreStatus    — the core listing status, code or label, if known
//   coreHidden    — core get-home-details answered 404, which it does only for
//                   homes hidden as Exit Initiated / Dead / Forfeit / CPA
function updateHomeBlockReason({ availability, exitActive, coreStatus, coreHidden } = {}) {
  const v = norm(availability);
  if (exitActive) return 'Exit initiated in TMD — this home is not for sale, so it cannot be re-listed.';
  if (BLOCKED_AVAILABILITY.has(v)) return `This home is ${v} — it cannot be re-listed from here.`;
  if (isBlockedCoreStatus(coreStatus)) {
    return `This home is ${norm(coreStatus)} on the app — it cannot be re-listed from here.`;
  }
  if (coreHidden) {
    return 'This home is hidden on the app (exit initiated, dead, forfeited or cancelled) — it cannot be re-listed from here.';
  }
  return null;
}

// Reason a booking save / send is refused, or null when it is allowed.
function bookingBlockReason({ availability, exitActive } = {}) {
  if (exitActive) return 'Exit initiated in TMD — this home is in exit and not for sale. The booking was not saved.';
  if (norm(availability) === 'Dead') return 'This home is Dead — it is not for sale. The booking was not saved.';
  return null;
}

// uids (from the list given) with an active TMD exit. Returns a Set, or null when
// TMD is not configured or the read failed — callers treat null as "unknown".
async function activeExitUids(tmdPool, uids) {
  const list = [...new Set((uids || []).map(norm).filter(Boolean))];
  if (!list.length) return new Set();
  const tp = typeof tmdPool === 'function' ? tmdPool() : tmdPool;
  if (!tp) return null;
  try {
    const { rows } = await tp.query(
      `SELECT DISTINCT property_uid FROM property_exits
        WHERE status = 'active' AND property_uid = ANY($1::text[])`,
      [list]
    );
    return new Set(rows.map(r => r.property_uid));
  } catch (err) {
    console.warn('[exits] TMD property_exits read failed:', err.message);
    return null;
  }
}

async function hasActiveExit(tmdPool, uid) {
  const s = await activeExitUids(tmdPool, [uid]);
  return s ? s.has(norm(uid)) : false;
}

module.exports = {
  EXIT_LABEL,
  BLOCKED_CORE_STATUSES,
  isBlockedCoreStatus,
  availabilityLabel,
  updateHomeBlockReason,
  bookingBlockReason,
  activeExitUids,
  hasActiveExit,
};
