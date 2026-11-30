// @ts-nocheck
// Correo diario (07:10 Lima) con los frentes que terminaron su reporte de AYER sin las fotos exigidas.
// Misma regla que el panel «Control de fotos» (función SQL fotos_control).
import { createClient } from 'npm:@supabase/supabase-js@2'

const sb = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const RESEND_KEY = Deno.env.get('RESEND_API_KEY')
const DESTINO = Deno.env.get('DESTINO_CORREO')
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })

function faltan(f) {
  if (!f.frente_id || f.es_correccion || f.sin_fotos_motivo) return []
  const r = []
  if (f.n_diarias === 0) r.push('fotos diarias')
  if (f.req_sketch && f.n_sketch === 0) r.push('sketch')
  if (f.req_redline && f.n_redline === 0) r.push('redline')
  if (f.req_cierre && f.n_cierre === 0) r.push('cierre de vía')
  return r
}

Deno.serve(async (req) => {
  const { data: ok } = await sb.rpc('puente_validar_clave', { p_clave: req.headers.get('x-puente-clave') ?? '' })
  if (!ok) return json({ ok: false, error: 'no autorizado' }, 401)
  try {
    let cuerpo = {}
    try { cuerpo = await req.json() } catch { /* sin cuerpo */ }
    const lima = new Date(Date.now() - 5 * 3600_000)
    const ayer = cuerpo.fecha ?? new Date(lima.getTime() - 24 * 3600_000).toISOString().slice(0, 10)
    const { data, error } = await sb.rpc('fotos_control', { p_desde: ayer, p_hasta: ayer })
    if (error) throw error
    const pendientes = (data ?? []).map((f) => ({ f, falta: faltan(f) })).filter((x) => x.falta.length)
    const sinFrente = (data ?? []).filter((f) => !f.frente_id)
    const total = (data ?? []).filter((f) => f.frente_id).length
    if (!pendientes.length && !sinFrente.length) return json({ ok: true, ayer, enviado: false, total })
    const l = [`Control de fotos del ${ayer.split('-').reverse().join('/')}: ${total} frente(s) con reporte finalizado.`, '']
    if (pendientes.length) {
      l.push('FRENTES CON FOTOS PENDIENTES:')
      for (const { f, falta } of pendientes) l.push(`  - ${f.frente_nombre}: falta ${falta.join(', ')}`)
    }
    if (sinFrente.length) l.push('', `Envíos sin frente asignado: ${sinFrente.length} (revisar en el panel Control de fotos).`)
    l.push('', 'Detalle completo: Sistema → Planeamiento → Fotos.')
    if (cuerpo.simular) return json({ ok: true, ayer, enviado: false, simulado: l })
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'DNV Puente <onboarding@resend.dev>', to: [DESTINO], subject: `Puente DNV: fotos pendientes ${ayer}`, text: l.join('\n') }),
    })
    if (!r.ok) throw new Error(`Resend ${r.status}`)
    return json({ ok: true, ayer, enviado: true, pendientes: pendientes.length })
  } catch (e) {
    return json({ ok: false, error: String(e?.message ?? e) }, 500)
  }
})
