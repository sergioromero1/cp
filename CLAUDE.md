# CotizaTrack

App web estática de Dak Consultoría para el ciclo comercial y de cobro:
cotización enviada → seguimiento → adjudicación → cuentas de cobro → pago recibido → flujo de caja,
más los gastos de la empresa (generales o por proyecto) para ver el flujo neto y el margen.

- Publicada en GitHub Pages: https://sergioromero1.github.io/cp/ (repo público).
- **Claude hace commit; el usuario hace el push** (el push por SSH falla desde las sesiones de Claude).
- Sin build ni dependencias: `index.html`, `app.js`, `styles.css`, `cloud.js`, `firebase-config.js`.

## Datos

- Firebase, proyecto `cotizatrack`. Login con Google (Firebase Auth) y datos en Firestore:
  `users/{uid}/cotizaciones/{id}`, un documento por cotización. Reglas en `firestore.rules`:
  cada usuario solo lee y escribe lo suyo.
- La `apiKey` de `firebase-config.js` es pública por diseño. La alerta de secretos de GitHub es un falso positivo.
- `cloud.js` es la única capa que habla con Firebase; `app.js` solo usa `window.cloud`.
- Firestore no tiene esquema: un campo nuevo se guarda sin migración. Las migraciones de datos viejos van en
  `normalizeData()` de `app.js`.
- Campos: Fuente, Proyecto, Tipo, Cliente, Razón social, Fecha de envío, Valor, Metraje, Observación, Estado,
  Fecha de último seguimiento, Fecha de adjudicación, Clave, Pagos.
- `Pagos` es la lista de cuentas de cobro (hitos): `{ concepto, valor, remitida, pagada, recibido }`,
  con fechas `AAAA-MM-DD`. `recibido` vacío = se recibió el valor completo.
- **Exportar/Importar CSV**: el CSV importado *reemplaza* todos los datos de la cuenta (las filas con ID
  actualizan su registro). En el CSV, `Pagos` va serializado con `|` entre hitos y `~` entre campos.
- **Importar** (⬆): abre una ventana para elegir archivos (CSV o `.json`) o **pegar** registros JSON
  (`cotizacion`, `cuenta_de_cobro`, `gasto`). Los `.json` los deja `../crear_cotizacion_pdf` junto a cada
  documento; el formato está en el `CLAUDE.md` de esa app. Desde un hilo, Claude pega los registros con el
  navegador integrado cuando el usuario dice "agrega a CotizaTrack". Nada se guarda hasta **Aplicar**.
  Una cotización se identifica por `Clave`; reimportarla actualiza el mismo registro y conserva los hitos
  ya remitidos o pagados. Importar una cuenta de cobro marca el hito como remitido y el proyecto como Adjudicado.
- **Gastos** (en la interfaz se llaman **Costos** y no van en rojo; el código y los datos siguen como `gastos`.
  Más adelante se separarán gastos y costos): colección aparte `users/{uid}/gastos/{id}` con Fecha, Valor, Categoría, Descripción, Proveedor,
  ProyectoId (el `_id` de la cotización; vacío = gasto general) y Clave opcional (evita duplicar al reimportar).
  **Recurrentes**: `Recurrente: 'mensual'` y `Hasta: 'AAAA-MM'` (vacío = sin fin). Se guardan una sola vez y
  `gastosVista()` los expande en una ocurrencia por mes (mismo día, ajustado a meses cortos) desde `Fecha` hasta
  `Hasta` o el mes actual. Todo cálculo de gastos (KPIs, flujo, margen, exportación) debe usar `gastosVista()`.
  "Terminar este mes" pone `Hasta` = mes actual y conserva los meses pasados; eliminar borra todas las ocurrencias.
  Las mismas reglas de Firestore los cubren. Se exportan aparte con "Exportar gastos" (el CSV general no los incluye).

## Reglas de negocio

- Estados: Por definir, Enviada, En seguimiento (activos), Adjudicada, Sin respuesta definitiva, Desistida.
- Alertas: 7 días sin seguimiento (alerta), 14 (crítico), "Por definir" más de 5 días, cuenta remitida
  sin pago más de 15 días.
- Un proyecto está **ejecutado** cuando se facturó (remitió o pagó) su valor total.
- Un proyecto está **Cobrado** solo cuando se pagó su valor total, no basta con que las cuentas
  registradas estén pagadas.
- Dashboard: Por cobrar (remitido sin pagar), Por ejecutar (valor sin facturar), Pendiente total
  (suma de ambos), Cobrado. Clic en Pipeline abierto o Req. seguimiento filtra la tabla.
- Retención = valor facturado − valor recibido (retefuente, ICA).
- Margen de un proyecto (en Cobros) = recibido neto − gastos asignados.
- Flujo de caja: entradas = cuentas pagadas (por fecha de pago), salidas = gastos; flujo neto = recibido − gastos.
- Evolución mensual: *Cotizado* por mes de envío; *Adjudicado* por mes de la primera cuenta de cobro
  (total o parcial). Sin cuentas, usa la fecha de adjudicación y si no, la de envío.
- La fecha de hoy es la local de Colombia, no UTC.

## Cómo probar

- Servidor local: `.claude/launch.json` (`py -m http.server 5500`).
- Probar con los datos cargados **solo en memoria**, sin iniciar sesión, para no tocar la nube.
- El navegador integrado de Claude bloquea `confirm()`: para probar, sobrescribir `window.confirm` en la página.
- Revisar en teléfono (320 y 375 px), tablet (768 px) y escritorio (1024, 1280, 1440 y 1920 px), sin
  desplazamiento horizontal. El navegador puede cachear `app.js`/`styles.css`: forzar recarga.
