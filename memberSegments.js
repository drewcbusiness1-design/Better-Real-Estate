// Admin-only member outreach cohorts based on retained product records.
const DAY = 86400000;
const toTime = value => Date.parse(value || '') || 0;
const groups = [
  ['property', 'Property check-in'],
  ['unstarted', 'No recorded first action'],
  ['active', 'Active members'],
  ['dormant', 'Previously engaged']
];

function memberSegments(db, eligibleUsers, now = Date.now()) {
  const recent = now - 30 * DAY;
  const users = (db.users || []).filter(user => user.role !== 'admin' && !user.demo);
  const usersById = new Map(users.map(user => [user.id, user]));
  const eligibleIds = new Set(eligibleUsers.map(user => user.id));
  const actions = new Map();
  const action = (id, date) => {
    if (usersById.has(id)) actions.set(id, Math.max(actions.get(id) || 0, toTime(date)));
  };
  const listings = new Map((db.listings || []).map(listing => [listing.id, listing]));
  const inquiries = new Set();
  for (const message of db.messages || []) {
    action(message.fromUserId, message.at || message.createdAt);
    const listing = listings.get(message.listingId);
    if (listing && message.toUserId === listing.ownerId && message.fromUserId !== listing.ownerId) inquiries.add(listing.id);
  }
  for (const offer of db.offers || []) {
    action(offer.buyerId, offer.createdAt || offer.at);
    if (offer.listingId) inquiries.add(offer.listingId);
  }
  for (const response of db.buyerResponses || []) {
    action(response.userId, response.updatedAt || response.createdAt);
    if (['interested', 'conditional', 'question', 'walkthrough'].includes(response.status)) inquiries.add(response.listingId);
  }
  for (const records of [db.saves, db.savedSearches, db.dealAnalyses]) {
    for (const record of records || []) action(record.userId, record.createdAt || record.at);
  }
  for (const friend of db.friendships || []) {
    action(friend.userAId, friend.at);
    action(friend.userBId, friend.at);
  }
  const propertyReasons = new Map();
  const recordPropertyReason = (id, date, reason) => {
    if (date >= recent && date <= now && date >= (propertyReasons.get(id)?.date || 0)) {
      propertyReasons.set(id, {date, reason});
    }
  };
  for (const listing of listings.values()) {
    if (listing.demo) continue;
    action(listing.ownerId, listing.createdAt);
    if (listing.sold || listing.soldAt || listing.availabilityStatus === 'sold') continue;
    if (listing.archivedAt) {
      recordPropertyReason(listing.ownerId, toTime(listing.archivedAt), 'A property was archived in the last 30 days.');
      continue;
    }
    const posted = toTime(listing.createdAt);
    if ((!listing.availabilityStatus || listing.availabilityStatus === 'active') &&
        (!listing.expiresAt || toTime(listing.expiresAt) > now) &&
        posted <= now - 7 * DAY && !inquiries.has(listing.id)) {
      recordPropertyReason(listing.ownerId, posted, 'A property posted 7 to 30 days ago has no recorded inquiry.');
    }
  }
  const rows = new Map(groups.map(([id]) => [id, []]));
  const metrics = {members:users.length, firstAction:0, newSignups:0, unverified:0, emailEligible:0, appSignInUnknown:users.length};
  for (const user of users) {
    const boxes = Array.isArray(user.buyBoxes) && user.buyBoxes.length ? user.buyBoxes : [user.buyBox];
    for (const box of boxes) {
      if (box?.updatedAt || box?.cities?.length || box?.states?.length || box?.propertyTypes?.length) action(user.id, box.updatedAt);
    }
    if (user.lastRemovedListingAt) {
      action(user.id, user.lastRemovedListingAt);
      recordPropertyReason(user.id, toTime(user.lastRemovedListingAt), 'A property was removed in the last 30 days.');
    }
    const didAct = actions.has(user.id);
    if (didAct) metrics.firstAction++;
    if (toTime(user.createdAt) >= now - 7 * DAY && toTime(user.createdAt) <= now) metrics.newSignups++;
    if (!user.emailVerified) metrics.unverified++;
    const property = propertyReasons.get(user.id);
    const lastActivity = Math.max(toTime(user.lastActiveAt), actions.get(user.id) || 0);
    const active = lastActivity >= recent && lastActivity <= now;
    const id = property ? 'property' : !didAct ? 'unstarted' : active ? 'active' : 'dormant';
    const reason = property?.reason || ({
      unstarted:'No meaningful action found in retained records.',
      active:'A meaningful action is on record and activity was recorded in the last 30 days.',
      dormant:'A meaningful action is on record. No activity was recorded in the last 30 days.'
    })[id];
    const email = String(user.email || '').trim();
    rows.get(id).push({id:user.id, name:user.name || user.username || 'Member', email, reason, eligible:!!email && eligibleIds.has(user.id)});
  }
  const seen = new Set();
  const segments = groups.map(([id, label]) => {
    const members = rows.get(id).sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    for (const member of members) {
      const address = member.email.toLowerCase();
      if (member.eligible && seen.has(address)) member.eligible = false;
      if (member.eligible) seen.add(address);
      else delete member.email;
    }
    const eligible = members.filter(member => member.eligible).length;
    metrics.emailEligible += eligible;
    return {id, label, count:members.length, eligible, members};
  });
  return {metrics, segments};
}

module.exports = {memberSegments};
