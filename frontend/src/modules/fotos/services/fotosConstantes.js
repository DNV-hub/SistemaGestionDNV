// Constantes del módulo Fotos. Igual que en RDC, estas cinco categorías no
// son un catálogo editable: definen cómo se nombra cada archivo y a qué
// carpeta de SharePoint llega (vía el campo `categoria` del payload). Un
// cambio acá altera el contrato con el flujo de Power Automate.

export const FOTO_TIPOS = {
  diarias: { categoria: 'Fotos RDC', etiqueta: 'Fotos diarias', color: '#2563EB' },
  redline: { categoria: 'Redlines', etiqueta: 'Redline', color: '#DC2626' },
  sketch_perf: { categoria: 'Sketch', etiqueta: 'Sketch — Perforación', color: '#059669' },
  sketch_iny: { categoria: 'Sketch', etiqueta: 'Sketch — Inyección', color: '#059669' },
  sketch_malla: { categoria: 'Sketch', etiqueta: 'Sketch — Malla', color: '#059669' },
  cierre_via: { categoria: 'Cierre de vía', etiqueta: 'Control de cierre de vía', color: '#7C3AED' },
}

// Redline, Sketch y Cierre de vía admiten PDF escaneado (se conserva la
// resolución completa; la foto se reduce a 1600 px y pierde detalle en hojas
// manuscritas). Cierre de vía es SOLO PDF. Las fotos del día siguen siendo
// imagen comprimida.
export const TIPOS_CON_PDF = ['redline', 'sketch_perf', 'sketch_iny', 'sketch_malla', 'cierre_via']
export const SOLO_PDF = ['cierre_via']
// Tope por PDF: con señal débil de campo un archivo mayor no llega a subir.
export const MAX_PDF_BYTES = 5 * 1024 * 1024

// Ancho máximo y calidad JPEG al comprimir — igual que el RDC original, para
// que el tamaño de archivo que llega a SharePoint no cambie.
const COMPRESION = { maxAncho: 1600, calidad: 0.7 }

/** Nombre de archivo por tipo. Redline es uno solo por envío (no lleva
 * índice); el resto numera correlativamente dentro de su categoría. */
export function nombreArchivoFoto(tipoFoto, idx, ctx, ext = 'jpg') {
  const { rol, nombreSinEspacios, frente, fecha } = ctx
  if (tipoFoto === 'redline') return `Redline_${frente}_${fecha}${idx > 0 ? `_${idx + 1}` : ''}.${ext}`
  if (tipoFoto === 'sketch_perf') return `Sketch_${frente}_${fecha}_PERF_${idx + 1}.${ext}`
  if (tipoFoto === 'sketch_iny') return `Sketch_${frente}_${fecha}_INY_${idx + 1}.${ext}`
  if (tipoFoto === 'sketch_malla') return `Sketch_${frente}_${fecha}_MALLA_${idx + 1}.${ext}`
  if (tipoFoto === 'cierre_via') return `Cierre_via_${frente}_${fecha}_${idx + 1}.${ext}`
  return `${rol}_${nombreSinEspacios}_${idx + 1}.${ext}`
}

/** Lee un PDF tal cual (sin recomprimir) y lo devuelve en base64. Valida
 * tamaño y que de verdad sea un PDF (cabecera %PDF). */
export async function leerPdf(file) {
  if (file.size > MAX_PDF_BYTES) {
    throw new Error(`pesa ${(file.size / 1048576).toFixed(1)} MB; el máximo es ${MAX_PDF_BYTES / 1048576} MB (usa calidad media en la app de escaneo)`)
  }
  const cabecera = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  if (String.fromCharCode(...cabecera) !== '%PDF') throw new Error('no es un PDF válido')
  return new Promise((resolve, reject) => {
    const lector = new FileReader()
    lector.onload = () => resolve(String(lector.result).split(',')[1] ?? '')
    lector.onerror = () => reject(new Error('No se pudo leer el PDF'))
    lector.readAsDataURL(file)
  })
}

/** Miniatura para un PDF (no hay vista previa real): un recuadro con el
 * nombre, que funciona en cualquier <img> sin tocar las pantallas. */
export function miniaturaPdf(nombre = 'PDF') {
  const corto = nombre.length > 16 ? `${nombre.slice(0, 13)}…` : nombre
  const seguro = corto.replace(/[<>&"']/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" rx="10" fill="#fee2e2"/><text x="60" y="62" font-family="Arial" font-size="30" font-weight="700" fill="#b91c1c" text-anchor="middle">PDF</text><text x="60" y="88" font-family="Arial" font-size="10" fill="#7f1d1d" text-anchor="middle">${seguro}</text></svg>`
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

/** Redimensiona a `maxAncho` y recodifica en JPEG con `calidad` reducida.
 * Se comprime al SELECCIONAR la foto (no al enviar): así el envío offline
 * solo tiene que guardar y mandar texto (base64), sin retener el archivo
 * original completo en memoria hasta que haya señal. */
export function comprimirImagen(file, maxAncho = COMPRESION.maxAncho, calidad = COMPRESION.calidad) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      let w = img.width
      let h = img.height
      if (w > maxAncho) {
        h = Math.round(h * (maxAncho / w))
        w = maxAncho
      }
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d').drawImage(img, 0, 0, w, h)
      URL.revokeObjectURL(url)
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('No se pudo comprimir la imagen'))
            return
          }
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = () => reject(new Error('No se pudo leer la imagen comprimida'))
          reader.readAsDataURL(blob)
        },
        'image/jpeg',
        calidad,
      )
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('No se pudo leer la imagen'))
    }
    img.src = url
  })
}
