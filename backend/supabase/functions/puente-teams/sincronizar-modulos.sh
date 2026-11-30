#!/usr/bin/env bash
# Refresca las copias de los módulos del Excel RDC dentro de esta función.
# Fuente única de verdad: frontend/src/modules/rdc/services. Solo se ajustan los imports
# (Deno exige extensión .js y el paquete xlsx por npm:). Correr cada vez que cambie
# rdcExcel.js, rdcCalculos.js o rdcConstantes.js y volver a desplegar la función.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../../../.." && pwd)"
S="$RAIZ/frontend/src/modules/rdc/services"
D="$RAIZ/backend/supabase/functions/puente-teams"
cp "$S/rdcConstantes.js" "$D/rdcConstantes.js"
sed "s#from './rdcConstantes'#from './rdcConstantes.js'#" "$S/rdcCalculos.js" > "$D/rdcCalculos.js"
sed -e "s#from './rdcConstantes'#from './rdcConstantes.js'#" \
    -e "s#from './rdcCalculos'#from './rdcCalculos.js'#" \
    -e "s#import \* as XLSX from 'xlsx'#import * as XLSX from 'npm:xlsx@0.18.5'#" "$S/rdcExcel.js" > "$D/rdcExcel.js"
echo "Módulos sincronizados."
