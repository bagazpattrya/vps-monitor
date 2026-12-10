'use strict';
// Status penanganan episode CPU spike: open -> ack -> resolved (bisa di-reopen).
const STATUSES = ['open', 'ack', 'resolved'];

function setSpikeStatus(spikes, { id, status, note } = {}, user) {
  if (!STATUSES.includes(status)) return { error: 'Status tidak valid' };
  const ep = spikes.find((s) => s.id === id);
  if (!ep) return { error: 'Spike tidak ditemukan' };
  if (status === 'open') {
    delete ep.status; delete ep.statusBy; delete ep.statusAt; delete ep.note;
  } else {
    Object.assign(ep, { status, statusBy: user, statusAt: Date.now() });
    if (typeof note === 'string' && note.trim()) ep.note = note.trim().slice(0, 500);
  }
  return { ok: true, spike: ep };
}

module.exports = { setSpikeStatus };
