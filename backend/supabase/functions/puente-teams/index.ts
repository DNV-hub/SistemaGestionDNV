// @ts-nocheck
// PUENTE SUPABASE → TEAMS. Lo dispara pg_cron cada 10 minutos (ver migración
// 20261130010000_puente_teams.sql). No guarda nada: lee lo pendiente de
// `puente_envios`, arma el Excel o lee las fotos del bucket `rdc-fotos`, y manda
// un correo por destino (Resend) con la ruta en el asunto: "DNV|<ruta>". Un
// flujo de Power Automate del usuario recibe el correo y guarda los adjuntos en
// la carpeta de SharePoint/Teams correspondiente.
//
// Los módulos rdcExcel.js / rdcCalculos.js / rdcConstantes.js son COPIA EXACTA de
// frontend/src/modules/rdc/services (solo cambian las rutas de import): así el
// Excel que sale de acá es idéntico al que arma la app. Se refrescan con
// sincronizar-modulos.sh.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { construirWorkbook, nombreArchivo, workbookABase64 } from './rdcExcel.js'
import { nombreDe } from './rdcCalculos.js'

const sb = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false },
})
const RESEND_KEY = Deno.env.get('RESEND_API_KEY')
const DESTINO = Deno.env.get('DESTINO_CORREO')
const REMITENTE = 'DNV Puente <onboarding@resend.dev>'

const MAX_BYTES_CORREO = 12 * 1024 * 1024 // por correo, antes de base64
const MAX_ARCHIVOS_CORREO = 25
const MAX_INTENTOS = 8
const REINTENTOS_MIN = [1, 5, 15, 60, 180, 360, 720] // espera tras el intento 1, 2, 3…
const TIEMPO_MAX_MS = 100_000 // una corrida no pasa de esto; lo que falte lo toma la siguiente
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Setiembre', 'Octubre', 'Noviembre', 'Diciembre']

class ErrRevisar extends Error {}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })
const pausa = (ms) => new Promise((r) => setTimeout(r, ms))
const ahoraISO = () => new Date().toISOString()
const soloHora = (v) => (v ? v.slice(0, 5) : v)
const limpiar = (s) => String(s ?? '').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().replace(/\.+$/, '')

// ---------------------------------------------------------------------------
// Correo (Resend)
// ---------------------------------------------------------------------------
async function enviarCorreo(asunto, texto, adjuntos = []) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: REMITENTE, to: [DESTINO], subject: asunto, text: texto, attachments: adjuntos }),
  })
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`)
  await pausa(700) // Resend gratis admite ~2 correos por segundo
}

const avisar = (asunto, texto) => enviarCorreo(`Puente DNV: ${asunto}`, texto).catch(() => {})

// ---------------------------------------------------------------------------
// Catálogos y reporte (misma forma que usa la app para armar el Excel)
// ---------------------------------------------------------------------------
async function cargarContexto() {
  const pedir = async (q) => {
    const { data, error } = await q
    if (error) throw error
    return data ?? []
  }
  const [sectores, frentes, supervisores, capataces, redlineSupervisores, partidasEstandar, pernos, carpetas] = await Promise.all([
    pedir(sb.from('sectores').select('id, nombre')),
    pedir(sb.from('frentes').select('id, codigo, nombre, sector_id, rdc_control_pernos, carpeta_fotos')),
    pedir(sb.from('rdc_supervisores').select('id, nombre, usuario_id')),
    pedir(sb.from('rdc_capataces').select('id, nombre')),
    pedir(sb.from('rdc_redline_supervisores').select('id, nombre')),
    pedir(sb.from('rdc_partidas_estandar').select('id, bloque, codigo, nombre, unidad, orden').eq('activo', true).order('orden')),
    pedir(sb.from('rdc_pernos_biblioteca').select('id, frente_id, codigo, zona, sistema, ubicacion, diametro, longitud, angulo, plano')),
    pedir(sb.from('puente_carpetas').select('destino, frente_nombre, carpeta')),
  ])
  return {
    catalogos: { sectores, frentes, supervisores, capataces, redlineSupervisores, partidasEstandar, pernos },
    mapa: new Map(carpetas.map((c) => [`${c.destino}|${c.frente_nombre}`, c.carpeta])),
  }
}

const carpetaDe = (ctx, destino, frente) => ctx.mapa.get(`${destino}|${frente}`) ?? limpiar(frente)

async function cargarReporte(id) {
  const { data, error } = await sb
    .from('rdc_reportes')
    .select(
      `*, rdc_reporte_personal(*), rdc_reporte_maquinaria(*), rdc_reporte_hitos(*), rdc_reporte_metrados(*),
       rdc_reporte_elementos(*), rdc_reporte_bitacora(*), rdc_reporte_standby(*), rdc_reporte_programacion(*)`,
    )
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  const lista = (filas, mapear) => (filas ?? []).sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0)).map(mapear)
  return {
    id: data.id, fecha: data.fecha, sectorId: data.sector_id, frenteId: data.frente_id,
    supervisorId: data.supervisor_id, capatazId: data.capataz_id, creadoPor: data.creado_por, estado: data.estado,
    eliminadoAt: data.eliminado_at,
    restriccionAcceso: data.restriccion_acceso, restriccionDescripcion: data.restriccion_descripcion,
    restriccionInicio: data.restriccion_inicio?.slice(0, 5) ?? data.restriccion_inicio,
    restriccionFin: data.restriccion_fin?.slice(0, 5) ?? data.restriccion_fin,
    refrigerioSalida: data.refrigerio_salida?.slice(0, 5) ?? data.refrigerio_salida,
    refrigerioRetorno: data.refrigerio_retorno?.slice(0, 5) ?? data.refrigerio_retorno,
    observaciones: data.observaciones, requerimientos: data.requerimientos, restricciones: data.restricciones,
    inyBolsasCemento: data.iny_bolsas_cemento,
    redline: data.redline, redlineSupervisorId: data.redline_supervisor_id, redlineDescripcion: data.redline_descripcion,
    esCorreccion: data.es_correccion, creadoEnDispositivo: data.creado_en_dispositivo,
    personal: lista(data.rdc_reporte_personal, (d) => ({ id: d.id, categoria: d.categoria, tipo: d.tipo, cantidad: d.cantidad, orden: d.orden })),
    maquinaria: lista(data.rdc_reporte_maquinaria, (d) => ({ id: d.id, maquinariaId: d.maquinaria_id, tipo: d.tipo, categoria: d.categoria, cantidad: d.cantidad, orden: d.orden })),
    hitos: lista(data.rdc_reporte_hitos, (d) => ({ id: d.id, orden: d.orden, nombre: d.nombre, hora: soloHora(d.hora) })),
    metrados: lista(data.rdc_reporte_metrados, (d) => ({ id: d.id, bloque: d.bloque, partidaCodigo: d.partida_codigo, partidaNombre: d.partida_nombre, unidad: d.unidad, cantidad: d.cantidad, horaInicio: soloHora(d.hora_inicio), horaFin: soloHora(d.hora_fin), orden: d.orden })),
    elementos: lista(data.rdc_reporte_elementos, (d) => ({ id: d.id, elemento: d.elemento, actividad: d.actividad, tipo: d.tipo, sistema: d.sistema, zona: d.zona, codigo: d.codigo, ubicacion: d.ubicacion, cantidad: d.cantidad, unidad: d.unidad, ancho: d.ancho, largo: d.largo, diametro: d.diametro, plano: d.plano, tipoPerforadora: d.tipo_perforadora, horaInicio: soloHora(d.hora_inicio), horaFin: soloHora(d.hora_fin), orden: d.orden, regularizado: d.regularizado, motivoRegularizacion: d.motivo_regularizacion })),
    bitacora: lista(data.rdc_reporte_bitacora, (d) => ({ id: d.id, horaInicio: soloHora(d.hora_inicio), horaFin: soloHora(d.hora_fin), actividad: d.actividad, orden: d.orden })),
    standby: lista(data.rdc_reporte_standby, (d) => ({ id: d.id, actividad: d.actividad, desde: soloHora(d.desde), hasta: soloHora(d.hasta), causa: d.causa, causaOtro: d.causa_otro, responsable: d.responsable, comentario: d.comentario, totalHoras: d.total_horas, totalMinutos: d.total_minutos, orden: d.orden })),
    programacion: lista(data.rdc_reporte_programacion, (d) => ({ id: d.id, tipo: d.tipo, etiqueta: d.etiqueta, descripcion: d.descripcion, orden: d.orden })),
  }
}

// ---------------------------------------------------------------------------
// Un reporte → un Excel → un correo
// ---------------------------------------------------------------------------
async function procesarExcel(item, ctx, prefijo) {
  const reporte = await cargarReporte(item.referencia_id)
  if (!reporte || reporte.estado !== 'Finalizado' || reporte.eliminadoAt) return { descartar: true }
  const frente = nombreDe(ctx.catalogos, 'frentes', reporte.frenteId)
  if (!frente) throw new ErrRevisar('El reporte no tiene frente válido')
  const nombre = nombreArchivo(reporte, ctx.catalogos)
  const base64 = workbookABase64(construirWorkbook(reporte, ctx.catalogos))
  const destino = `${prefijo}04 Reportes RDC_app/1. FRENTES ACTIVOS/${carpetaDe(ctx, 'excel', frente)}`
  await enviarCorreo(`DNV|${destino}`, `RDC ${frente} ${reporte.fecha}`, [{ filename: nombre, content: base64 }])
  return { destino, total: 1, enviados: 1 }
}

// ---------------------------------------------------------------------------
// Un envío de fotos / sketches / redlines → uno o más correos
// ---------------------------------------------------------------------------
async function frenteEfectivo(envio) {
  const nombre = (envio.frente_nombre ?? '').trim()
  if (nombre) return nombre
  // La app a veces deja el frente vacío (y le asigna uno cualquiera): se deduce
  // del reporte que ese mismo usuario tiene ese día.
  const uid = envio.creado_por
  const { data: sups } = await sb.from('rdc_supervisores').select('id').eq('usuario_id', uid)
  const ids = (sups ?? []).map((s) => s.id)
  const consultas = [sb.from('rdc_reportes').select('frentes(nombre)').eq('fecha', envio.fecha).is('eliminado_at', null).eq('creado_por', uid)]
  if (ids.length) consultas.push(sb.from('rdc_reportes').select('frentes(nombre)').eq('fecha', envio.fecha).is('eliminado_at', null).in('supervisor_id', ids))
  const frentes = new Set()
  for (const { data } of await Promise.all(consultas)) for (const r of data ?? []) if (r.frentes?.nombre) frentes.add(r.frentes.nombre)
  if (frentes.size === 1) return [...frentes][0]
  throw new ErrRevisar(frentes.size === 0 ? 'Fotos sin frente y sin reporte del usuario ese día' : `Fotos sin frente y con varios frentes ese día: ${[...frentes].join(', ')}`)
}

function rutaFotos(envio, frente, ctx, prefijo) {
  const fecha = envio.fecha
  if (envio.categoria === 'Sketch') return `${prefijo}Sketchs de campo/${carpetaDe(ctx, 'sketch', frente)}/${fecha}`
  if (envio.categoria === 'Redlines') return `${prefijo}Redlines de campo/${carpetaDe(ctx, 'redline', frente)}/${fecha}`
  if (envio.categoria === 'Cierre de vía') return `${prefijo}Cierre de vía/${carpetaDe(ctx, 'cierre', frente)}/${fecha}`
  const [a, m] = fecha.split('-')
  // El prefijo es un correlativo desde julio de 2026 (01 Julio … 05 Noviembre), no el número de mes.
  const orden = String((Number(a) - 2026) * 12 + Number(m) - 6).padStart(2, '0')
  return `${prefijo}Fotos RDC/${orden} ${MESES[Number(m) - 1]} ${a}/${fecha}/${carpetaDe(ctx, 'fotos', frente)}`
}

/** Los envíos del mismo día/usuario/tipo numeraban todos desde _1 y el flujo
 * antiguo los sobrescribía. Acá cada envío sigue la numeración del anterior. */
async function desplazamiento(envio) {
  let q = sb.from('rdc_fotos_envios').select('id, archivos, created_at').eq('fecha', envio.fecha).eq('categoria', envio.categoria)
    .eq('frente_nombre', envio.frente_nombre ?? '').lt('created_at', envio.created_at)
  for (const [col, val] of [['etiqueta', envio.etiqueta], ['rol', envio.rol], ['nombre', envio.nombre]]) q = val == null ? q.is(col, null) : q.eq(col, val)
  const { data, error } = await q
  if (error) throw error
  return (data ?? []).reduce((s, e) => s + (e.archivos?.length ?? 0), 0)
}

function nombreFinal(original, indice, desplaz, frente, envio) {
  let n = original
  if (!(envio.frente_nombre ?? '').trim()) n = n.replace(/^(Sketch|Redline)__/, `$1_${frente}_`)
  if (/_(\d+)(\.(?:jpe?g|pdf))$/i.test(n)) return n.replace(/_(\d+)(\.(?:jpe?g|pdf))$/i, (_, k, ext) => `_${Number(k) + desplaz}${ext}`)
  return desplaz > 0 ? n.replace(/(\.(?:jpe?g|pdf))$/i, `_${desplaz + 1}$1`) : n
}

async function procesarFoto(item, ctx, prefijo, alAvanzar) {
  const { data: envio, error } = await sb.from('rdc_fotos_envios').select('*').eq('id', item.referencia_id).maybeSingle()
  if (error) throw error
  const archivos = envio?.archivos ?? []
  if (!envio || archivos.length === 0) return { descartar: true }

  const frente = await frenteEfectivo(envio)
  const destino = rutaFotos(envio, frente, ctx, prefijo)
  const desplaz = await desplazamiento(envio)
  let hechos = item.archivos_enviados ?? 0

  while (hechos < archivos.length) {
    const lote = []
    let bytes = 0
    for (let i = hechos; i < archivos.length && lote.length < MAX_ARCHIVOS_CORREO; i++) {
      const { data: blob, error: e } = await sb.storage.from('rdc-fotos').download(archivos[i].path)
      if (e || !blob) throw new Error(`No se pudo leer ${archivos[i].path}: ${e?.message ?? 'vacío'}`)
      const buf = new Uint8Array(await blob.arrayBuffer())
      if (lote.length > 0 && bytes + buf.length > MAX_BYTES_CORREO) break
      bytes += buf.length
      lote.push({ filename: nombreFinal(archivos[i].nombreArchivo, i, desplaz, frente, envio), content: encodeBase64(buf) })
    }
    await enviarCorreo(`DNV|${destino}`, `${envio.categoria} ${frente} ${envio.fecha} (${lote.length} archivo/s)`, lote)
    hechos += lote.length
    await alAvanzar?.(hechos, archivos.length, destino)
  }
  return { destino, total: archivos.length, enviados: hechos }
}

// ---------------------------------------------------------------------------
// Cola
// ---------------------------------------------------------------------------
async function reclamar() {
  for (let intento = 0; intento < 5; intento++) {
    const ahora = ahoraISO()
    const { data: cand } = await sb.from('puente_envios').select('*').eq('estado', 'pendiente').lte('proximo_intento', ahora)
      .order('created_at').limit(1)
    if (!cand?.length) return null
    const it = cand[0]
    // "Alquiler" de 10 min: si la corrida muere a medias, otra lo retoma después.
    const { data: tomado } = await sb.from('puente_envios')
      .update({ intentos: it.intentos + 1, proximo_intento: new Date(Date.now() + 10 * 60_000).toISOString(), updated_at: ahora })
      .eq('id', it.id).eq('estado', 'pendiente').lte('proximo_intento', ahora).select().maybeSingle()
    if (tomado) return tomado
  }
  return null
}

async function fallar(item, e) {
  const mensaje = String(e?.message ?? e).slice(0, 500)
  const revisar = e instanceof ErrRevisar
  const agotado = item.intentos >= MAX_INTENTOS
  const estado = revisar ? 'revisar' : agotado ? 'error' : 'pendiente'
  const espera = REINTENTOS_MIN[Math.min(item.intentos - 1, REINTENTOS_MIN.length - 1)] ?? 720
  await sb.from('puente_envios').update({
    estado, ultimo_error: mensaje, updated_at: ahoraISO(),
    proximo_intento: new Date(Date.now() + espera * 60_000).toISOString(),
  }).eq('id', item.id)
  if (estado !== 'pendiente') {
    await avisar('requiere revisión', `El envío ${item.tipo} ${item.referencia_id} quedó en "${estado}".\n\nMotivo: ${mensaje}\n\nPara reintentarlo: actualizar puente_envios (estado='pendiente', intentos=0) o corregir el dato de origen.`)
  }
}

async function enviar() {
  const t0 = Date.now()
  const { data: nuevos } = await sb.rpc('puente_registrar_nuevos')
  const ctx = await cargarContexto()
  let enviados = 0, fallidos = 0
  while (Date.now() - t0 < TIEMPO_MAX_MS) {
    const item = await reclamar()
    if (!item) break
    try {
      const alAvanzar = (hechos, total, destino) =>
        sb.from('puente_envios').update({ archivos_enviados: hechos, archivos_total: total, destino, updated_at: ahoraISO() }).eq('id', item.id)
      const r = item.tipo === 'excel' ? await procesarExcel(item, ctx, '') : await procesarFoto(item, ctx, '', alAvanzar)
      if (r.descartar) {
        await sb.from('puente_envios').delete().eq('id', item.id) // ya no corresponde (reabierto/archivado): se reevaluará si vuelve a aplicar
      } else {
        await sb.from('puente_envios').update({
          estado: 'enviado', destino: r.destino, archivos_total: r.total, archivos_enviados: r.enviados,
          ultimo_error: null, enviado_at: ahoraISO(), updated_at: ahoraISO(),
        }).eq('id', item.id)
        enviados++
      }
    } catch (e) {
      fallidos++
      await fallar(item, e)
    }
  }
  return { ok: true, nuevos, enviados, fallidos, segundos: Math.round((Date.now() - t0) / 1000) }
}

// Prueba controlada: envía UN elemento a "PRUEBA PUENTE/<ruta>" sin tocar el control.
async function prueba({ tipo, id }) {
  const ctx = await cargarContexto()
  const item = { tipo, referencia_id: id, archivos_enviados: 0 }
  const r = tipo === 'excel' ? await procesarExcel(item, ctx, 'PRUEBA PUENTE/') : await procesarFoto(item, ctx, 'PRUEBA PUENTE/')
  return { ok: true, prueba: true, ...r }
}

const DIAS_RETENCION = 30
const PURGA_POR_LOTE = 100

// Borra del almacenamiento los archivos que el puente ya entregó a Teams hace
// más de DIAS_RETENCION días (solo Fotos RDC y Cierre de vía; ver migración).
async function purgar() {
  const { data: pendientes, error } = await sb.rpc('puente_pendientes_purga', { p_dias: DIAS_RETENCION, p_limite: 200 })
  if (error) throw error
  let borrados = 0
  for (const envio of pendientes ?? []) {
    const rutas = (envio.archivos ?? []).map((a) => a.path).filter(Boolean)
    for (let i = 0; i < rutas.length; i += PURGA_POR_LOTE) {
      const { error: e } = await sb.storage.from('rdc-fotos').remove(rutas.slice(i, i + PURGA_POR_LOTE))
      if (e) throw e
    }
    await sb.from('puente_envios').update({ purgado_at: ahoraISO(), updated_at: ahoraISO() }).eq('id', envio.envio_id)
    borrados += rutas.length
  }
  return { ok: true, envios: pendientes?.length ?? 0, archivos: borrados }
}

async function resumen() {
  const desde = new Date(Date.now() - 24 * 3600_000).toISOString()
  const q = (f) => f(sb.from('puente_envios').select('tipo, destino, ultimo_error, referencia_id, estado', { count: 'exact' }))
  const [env, pen, err] = await Promise.all([
    q((x) => x.eq('estado', 'enviado').gte('enviado_at', desde)),
    q((x) => x.eq('estado', 'pendiente')),
    q((x) => x.in('estado', ['error', 'revisar'])),
  ])
  const porTipo = (filas) => ({ excel: filas.filter((f) => f.tipo === 'excel').length, foto: filas.filter((f) => f.tipo === 'foto').length })
  const e = porTipo(env.data ?? [])
  const lineas = [
    `Resumen del puente a Teams (últimas 24 h).`,
    ``,
    `Enviados: ${env.count ?? 0} (Excel: ${e.excel}, fotos/sketch/redline: ${e.foto})`,
    `Pendientes en cola: ${pen.count ?? 0}`,
    `Requieren revisión: ${err.count ?? 0}`,
  ]
  for (const f of err.data ?? []) lineas.push(`  - ${f.tipo} ${f.referencia_id}: ${f.estado} — ${f.ultimo_error ?? ''}`)
  lineas.push('', 'Si un día NO te llega este correo, el puente dejó de correr: revisar pg_cron y la función puente-teams.')
  await enviarCorreo('Puente DNV: resumen diario', lineas.join('\n'))
  return { ok: true, enviados: env.count, pendientes: pen.count, revisar: err.count }
}

Deno.serve(async (req) => {
  const { data: ok } = await sb.rpc('puente_validar_clave', { p_clave: req.headers.get('x-puente-clave') ?? '' })
  if (!ok) return json({ ok: false, error: 'no autorizado' }, 401)
  let cuerpo = {}
  try { cuerpo = await req.json() } catch { /* sin cuerpo */ }
  try {
    if (cuerpo.modo === 'resumen') return json(await resumen())
    if (cuerpo.modo === 'purgar') return json(await purgar())
    if (cuerpo.modo === 'prueba') return json(await prueba(cuerpo))
    return json(await enviar())
  } catch (e) {
    return json({ ok: false, error: String(e?.message ?? e) }, 500)
  }
})
