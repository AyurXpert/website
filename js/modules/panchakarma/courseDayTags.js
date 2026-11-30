// Session 392 T1b re-rehearsal F30 (owner, 30 Nov 2026): which day of the Panchakarma course a session is -- "Day n of m", and
// "IPD · IP/…" once the course is on an admission (the T1b move at admission, or an admission-setting plan). Used by therapist.html's
// session rows and doctor.html's 🌸 PK list. Display only: a read that is refused leaves the tag out (never a wrong day).
// Reads: pk_care_plan_days (the session's day + every day of its protocol, so m counts the whole course), ipd_admissions (the IP number).

const CHUNK = 150   // ids per .in() -- keeps the request URL short

async function _inChunks(ids, read) {
  const out = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await read(ids.slice(i, i + CHUNK))
    if (error) return null
    out.push(...(data || []))
  }
  return out
}

/** Map(session id -> "Day n of m[ · IPD · IP/…]") for the given sessions (each needs id; ipd_admission_id when the row has it). */
export async function courseDayTags(supabase, sessions) {
  const tags = new Map()
  const list = (sessions || []).filter(s => s?.id)
  if (!list.length) return tags
  const days = await _inChunks([...new Set(list.map(s => s.id))],
    ids => supabase.from('pk_care_plan_days').select('session_id, day_number, protocol_instance_id').in('session_id', ids))
  if (!days) return tags
  const protos = [...new Set(days.map(d => d.protocol_instance_id).filter(Boolean))]
  const all = protos.length ? await _inChunks(protos,
    ids => supabase.from('pk_care_plan_days').select('protocol_instance_id, day_number').in('protocol_instance_id', ids)) : []
  if (!all) return tags
  const total = new Map()
  for (const d of all) {
    if (!total.has(d.protocol_instance_id)) total.set(d.protocol_instance_id, new Set())
    total.get(d.protocol_instance_id).add(d.day_number)
  }
  const admIds = [...new Set(list.map(s => s.ipd_admission_id).filter(Boolean))]
  const adms = admIds.length ? await _inChunks(admIds, ids => supabase.from('ipd_admissions').select('id, ip_number').in('id', ids)) : []
  const ipOf = new Map((adms || []).map(a => [a.id, a.ip_number]))
  const dayOf = new Map(days.map(d => [d.session_id, d]))
  for (const s of list) {
    const d = dayOf.get(s.id)
    if (!d || d.day_number == null) continue
    const m = total.get(d.protocol_instance_id)?.size
    let t = m ? `Day ${d.day_number} of ${m}` : `Day ${d.day_number}`
    if (s.ipd_admission_id) t += ipOf.get(s.ipd_admission_id) ? ` · IPD · ${ipOf.get(s.ipd_admission_id)}` : ' · IPD'
    tags.set(s.id, t)
  }
  return tags
}
