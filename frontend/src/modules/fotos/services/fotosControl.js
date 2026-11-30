import { supabase } from '../../../services/supabaseClient'
import { db } from './fotosDb'

// Primer día en que las fotos son OBLIGATORIAS para finalizar el RDC. Antes de
// esa fecha (3 días de aviso: 30-nov, 1-dic y 2-dic) el supervisor ve lo que
// falta pero puede finalizar igual. Se cambia solo aquí.
export const FECHA_OBLIGATORIO_DESDE = '2026-12-03'

export const MIN_CARACTERES_MOTIVO = 10

export const esObligatorio = (hoy) => hoy >= FECHA_OBLIGATORIO_DESDE

/** Qué fotos exige este reporte. Las correcciones no exigen nada nuevo. */
export function requisitosFotos(reporte) {
  if (!reporte || reporte.esCorreccion) return []
  const elementos = reporte.elementos ?? []
  const huboSketch = elementos.some((e) => (e.elemento === 'Perno' && (e.actividad === 'Perforación' || e.actividad === 'Inyección')) || e.elemento === 'Malla')
  const r = [{ clave: 'diarias', categoria: 'Fotos RDC', etiqueta: 'fotos diarias de avance' }]
  if (huboSketch) r.push({ clave: 'sketch', categoria: 'Sketch', etiqueta: 'sketch de avance (perforación, inyección o malla)' })
  if (reporte.redline) r.push({ clave: 'redline', categoria: 'Redlines', etiqueta: 'Redline' })
  if (reporte.restriccionAcceso) r.push({ clave: 'cierre', categoria: 'Cierre de vía', etiqueta: 'control de cierre de vía' })
  return r
}

/** Categorías con al menos un archivo para ese frente y fecha: lo ya subido al
 * Sistema más lo que está en la cola de este dispositivo (sin señal también
 * cuenta como entregado). Si no hay red, se usa solo lo local. */
export async function categoriasSubidas(frenteId, fecha) {
  const hay = new Set()
  try {
    const locales = await db.envios.toArray()
    for (const e of locales) if (e.frenteId === frenteId && e.fecha === fecha && (e.fotos?.length ?? 0) > 0) hay.add(e.categoria)
  } catch { /* sin base local: se sigue con lo remoto */ }
  try {
    const { data } = await supabase.from('rdc_fotos_envios').select('categoria, archivos').eq('frente_id', frenteId).eq('fecha', fecha)
    for (const e of data ?? []) if ((e.archivos?.length ?? 0) > 0) hay.add(e.categoria)
  } catch { /* sin red */ }
  return hay
}

export async function faltantesFotos(reporte) {
  const reqs = requisitosFotos(reporte)
  if (!reqs.length || !reporte.frenteId || !reporte.fecha) return []
  const hay = await categoriasSubidas(reporte.frenteId, reporte.fecha)
  return reqs.filter((r) => !hay.has(r.categoria))
}

export async function cargarControl(desde, hasta) {
  const { data, error } = await supabase.rpc('fotos_control', { p_desde: desde, p_hasta: hasta })
  if (error) throw error
  return data ?? []
}
