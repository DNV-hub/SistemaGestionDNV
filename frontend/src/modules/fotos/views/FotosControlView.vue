<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { cargarControl } from '../services/fotosControl'

const dias = ref(7)
const filas = ref([])
const cargando = ref(true)
const error = ref('')
const soloProblemas = ref(false)

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function cargar() {
  cargando.value = true
  error.value = ''
  try {
    const hasta = new Date()
    const desde = new Date()
    desde.setDate(desde.getDate() - (dias.value - 1))
    filas.value = await cargarControl(iso(desde), iso(hasta))
  } catch (e) {
    error.value = e.message ?? String(e)
  } finally {
    cargando.value = false
  }
}
onMounted(cargar)
watch(dias, cargar)

// Estado de cada fila: qué se exigía y qué falta. Una corrección o un motivo
// "sin fotos del día" libera la fila.
function evaluar(f) {
  if (!f.frente_id) return { clave: 'sinfrente', texto: 'Envío sin frente — hay que asignarlo', faltan: [] }
  if (f.es_correccion) return { clave: 'ok', texto: 'Corrección', faltan: [] }
  if (f.sin_fotos_motivo) return { clave: 'motivo', texto: `Sin fotos: ${f.sin_fotos_motivo}`, faltan: [] }
  const faltan = []
  if (f.n_diarias === 0) faltan.push('fotos diarias')
  if (f.req_sketch && f.n_sketch === 0) faltan.push('sketch')
  if (f.req_redline && f.n_redline === 0) faltan.push('redline')
  if (f.req_cierre && f.n_cierre === 0) faltan.push('cierre de vía')
  if (!faltan.length) return { clave: 'ok', texto: 'Completo', faltan }
  return { clave: f.n_diarias === 0 ? 'rojo' : 'ambar', texto: `Falta: ${faltan.join(', ')}`, faltan }
}

const evaluadas = computed(() => filas.value.map((f) => ({ ...f, ev: evaluar(f) })))
const visibles = computed(() => (soloProblemas.value ? evaluadas.value.filter((f) => ['rojo', 'ambar', 'sinfrente'].includes(f.ev.clave)) : evaluadas.value))
const resumen = computed(() => ({
  rojos: evaluadas.value.filter((f) => f.ev.clave === 'rojo').length,
  ambar: evaluadas.value.filter((f) => f.ev.clave === 'ambar').length,
  sinFrente: evaluadas.value.filter((f) => f.ev.clave === 'sinfrente').length,
  ok: evaluadas.value.filter((f) => ['ok', 'motivo'].includes(f.ev.clave)).length,
}))

const celda = (n, exigido) => ({ n, mal: exigido && n === 0, opcional: !exigido })
const fechaCorta = (s) => s.split('-').reverse().join('/')
</script>

<template>
  <div class="fc">
    <div class="fc-top">
      <h2 class="fc-h">Control de fotos</h2>
      <div class="fc-filtros">
        <select v-model.number="dias" aria-label="Rango de días">
          <option :value="3">Últimos 3 días</option>
          <option :value="7">Últimos 7 días</option>
          <option :value="14">Últimos 14 días</option>
          <option :value="30">Últimos 30 días</option>
        </select>
        <label class="fc-chk"><input v-model="soloProblemas" type="checkbox" /> Solo pendientes</label>
        <button type="button" class="fc-btn" :disabled="cargando" @click="cargar">Actualizar</button>
      </div>
    </div>

    <div class="fc-kpis">
      <div class="kpi rojo"><b>{{ resumen.rojos }}</b><span>Sin fotos del día</span></div>
      <div class="kpi ambar"><b>{{ resumen.ambar }}</b><span>Faltan sketch / redline / cierre</span></div>
      <div class="kpi ambar"><b>{{ resumen.sinFrente }}</b><span>Envíos sin frente</span></div>
      <div class="kpi ok"><b>{{ resumen.ok }}</b><span>Completos</span></div>
    </div>

    <p v-if="error" class="fc-error">No se pudo cargar: {{ error }}</p>
    <p v-else-if="cargando" class="fc-vacio">Cargando…</p>
    <p v-else-if="!visibles.length" class="fc-vacio">{{ soloProblemas ? 'Nada pendiente en este rango. 👏' : 'No hay reportes finalizados en este rango.' }}</p>

    <div v-else class="fc-tabla-wrap">
      <table class="fc-tabla">
        <thead>
          <tr><th>Fecha</th><th>Frente</th><th>Diarias</th><th>Sketch</th><th>Redline</th><th>Cierre vía</th><th>Estado</th></tr>
        </thead>
        <tbody>
          <tr v-for="(f, i) in visibles" :key="`${f.fecha}-${f.frente_id}-${i}`" :class="f.ev.clave">
            <td>{{ fechaCorta(f.fecha) }}</td>
            <td class="fc-frente">{{ f.frente_nombre }}</td>
            <td :class="{ mal: celda(f.n_diarias, !!f.frente_id && !f.es_correccion).mal }">{{ f.n_diarias }}</td>
            <td :class="{ mal: celda(f.n_sketch, f.req_sketch).mal, op: !f.req_sketch }">{{ f.n_sketch }}</td>
            <td :class="{ mal: celda(f.n_redline, f.req_redline).mal, op: !f.req_redline }">{{ f.n_redline }}</td>
            <td :class="{ mal: celda(f.n_cierre, f.req_cierre).mal, op: !f.req_cierre }">{{ f.n_cierre }}</td>
            <td class="fc-estado">{{ f.ev.texto }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="fc-nota">Solo se listan frentes con reporte finalizado. Las columnas en gris no eran exigibles ese día; en rojo, sí y están en 0.</p>
  </div>
</template>

<style scoped>
.fc { display: flex; flex-direction: column; gap: 14px; padding: 4px 0 24px; }
.fc-top { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
.fc-h { margin: 0; font-size: 18px; }
.fc-filtros { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.fc-filtros select, .fc-btn { padding: 7px 10px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; font-size: 13px; }
.fc-btn { cursor: pointer; font-weight: 600; }
.fc-chk { font-size: 13px; display: flex; gap: 6px; align-items: center; }
.fc-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.kpi { border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; border: 1px solid #e2e8f0; background: #fff; }
.kpi b { font-size: 24px; }
.kpi span { font-size: 12px; color: #475569; }
.kpi.rojo b { color: #dc2626; } .kpi.ambar b { color: #d97706; } .kpi.ok b { color: #15803d; }
.fc-tabla-wrap { overflow-x: auto; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; }
.fc-tabla { width: 100%; border-collapse: collapse; font-size: 13px; }
.fc-tabla th { text-align: left; padding: 9px 10px; background: #f1f5f9; font-size: 12px; white-space: nowrap; }
.fc-tabla td { padding: 8px 10px; border-top: 1px solid #eef2f7; }
.fc-tabla td:nth-child(n+3):nth-child(-n+6) { text-align: center; font-variant-numeric: tabular-nums; }
.fc-tabla td.mal { color: #dc2626; font-weight: 700; background: #fef2f2; }
.fc-tabla td.op { color: #94a3b8; }
.fc-frente { font-weight: 600; }
tr.rojo .fc-estado { color: #dc2626; font-weight: 700; }
tr.ambar .fc-estado, tr.sinfrente .fc-estado { color: #b45309; font-weight: 600; }
tr.ok .fc-estado, tr.motivo .fc-estado { color: #475569; }
.fc-vacio, .fc-error, .fc-nota { font-size: 13px; color: #64748b; }
.fc-error { color: #dc2626; }
</style>
