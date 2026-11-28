# CotizaTrack

App web estática de Dak Consultoría para el ciclo comercial y de cobro:
cotización enviada → seguimiento → adjudicación → cuentas de cobro → pago recibido → flujo de caja.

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
- **Importar registros** (mismo botón ⬆ Importar): carga uno o varios `.json` que deja la app `../crear_cotizacion_pdf` junto a cada
  cotización (`cots/`) o cuenta de cobro (`ccs/`). Formato documentado en el `CLAUDE.md` de esa app.
  Una cotización se identifica por `Clave`; reimportarla actualiza el mismo registro.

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
- Evolución mensual: *Cotizado* por mes de envío; *Adjudicado* por mes de la primera cuenta de cobro
  (total o parcial). Sin cuentas, usa la fecha de adjudicación y si no, la de envío.
- La fecha de hoy es la local de Colombia, no UTC.

## Cómo probar

- Servidor local: `.claude/launch.json` (`py -m http.server 5500`).
- Probar con los datos cargados **solo en memoria**, sin iniciar sesión, para no tocar la nube.
- El navegador integrado de Claude bloquea `confirm()`: para probar, sobrescribir `window.confirm` en la página.
- Revisar en teléfono (320 y 375 px), tablet (768 px) y escritorio (1024, 1280, 1440 y 1920 px), sin
  desplazamiento horizontal. El navegador puede cachear `app.js`/`styles.css`: forzar recarga.
