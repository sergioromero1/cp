// ─────────────────────────────────────────────
//  CotizaTrack – App Logic
//  Ciclo de vida: cotización → adjudicación → cuentas de cobro → recaudo
// ─────────────────────────────────────────────

const ESTADOS = ['Por definir', 'Enviada', 'En seguimiento', 'Adjudicada', 'Sin respuesta definitiva', 'Desistida'];
const ESTADO_CSS = { 'Por definir': 'por-definir', 'Enviada': 'enviada', 'En seguimiento': 'seguimiento', 'Adjudicada': 'adjudicada', 'Sin respuesta definitiva': 'perdida', 'Desistida': 'desistida' };
const ESTADOS_ACTIVOS = ['Por definir', 'Enviada', 'En seguimiento'];
const DIAS_ALERTA = 7;        // sin seguimiento hace más de N días → alerta
const DIAS_CRITICO = 14;      // → crítico
const DIAS_COBRO_ALERTA = 15; // cuenta remitida sin pago hace más de N días
const DIAS_POR_DEFINIR = 5;   // 'Por definir' sin resolverse hace más de N días
const LS_KEY = 'cotizaciones_data';  // solo para migrar datos de la versión sin nube
const THEME_KEY = 'cotizaciones_theme';
const PALETTE = ['#6c5ce7', '#0984e3', '#00b894', '#fdcb6e', '#e17055', '#a29bfe', '#74b9ff'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_FULL = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const COBRO_LABEL = {
  'sin-cuentas': 'Sin cuenta',
  'por-remitir': 'Por remitir',
  'en-cobro': 'En cobro',
  'cobrado': 'Cobrado'
};

let data = [];
let sortCol = 'Fecha de envío';
let sortAsc = false;
let contextIdx = -1;
let kpiFilter = '';         // filtro especial desde una tarjeta KPI: '' | clave de KPI_FILTERS
let view = 'cotizaciones';  // 'cotizaciones' | 'cobros'
let cobroFilter = '';       // '' | 'sin-cuentas' | 'por-remitir' | 'en-cobro' | 'cobrado'
let modalPagos = [];        // copia de trabajo de los hitos en el modal
let payingPago = null;      // 'idx:pidx' del hito cuyo pago se está confirmando (input de valor recibido)
let cobroSort = 'pendientes'; // orden de la vista Cobros: 'pendientes' | 'adj-desc' | 'adj-asc' | 'saldo'

const F_ADJ = 'Fecha de adjudicación';

// Filtros que se activan al hacer clic en una tarjeta KPI (data-kpi="<clave>")
const KPI_FILTERS = {
  pipeline: { label: '📂 Pipeline abierto', test: d => ESTADOS_ACTIVOS.includes(d.Estado) },
  followup: { label: '⚠ Requieren seguimiento', test: d => requiereSeguimiento(d) }
};

// ── DOM refs ──
const $ = (s) => document.querySelector(s);
const tableBody = $('#table-body');
const mobileCards = $('#mobile-cards');
const funnelBar = $('#funnel-bar');
const funnelLabels = $('#funnel-labels');
const statsGrid = $('#stats-grid');
const modalOverlay = $('#modal-overlay');
const contextMenu = $('#context-menu');
const toastContainer = $('#toast-container');
const cobrosView = $('#cobros-view');
const flujoView = $('#flujo-view');
const gastosView = $('#gastos-view');

// ── Tema (claro/oscuro) ──
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const btn = $('#btn-theme');
  if (btn) {
    btn.textContent = theme === 'light' ? '☀️' : '🌙';
    btn.title = theme === 'light' ? 'Cambiar a modo oscuro' : 'Cambiar a modo claro';
  }
}

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}

// Aplicar de inmediato para evitar parpadeo
applyTheme(localStorage.getItem(THEME_KEY) || 'dark');

// ── Init ──
document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  bindAuth();
  render();
});

// ─────────────────────────────────────────────
//  Sesión y sincronización con la nube (ver cloud.js)
// ─────────────────────────────────────────────
let currentUser = null;
let unsubscribeData = null;
let synced = new Map();   // _id → contenido serializado del último estado conocido en la nube
let firstSnapshot = true;
// Gastos: colección aparte (users/{uid}/gastos), misma mecánica de sincronización
let gastos = [];
let syncedGastos = new Map();
let unsubscribeGastos = null;

function bindAuth() {
  const status = $('#auth-status');
  if (!window.cloud) { status.textContent = 'No se pudo cargar Firebase. Revisa tu conexión y recarga.'; return; }
  if (!cloud.configured) { status.textContent = 'Falta configurar Firebase en firebase-config.js.'; return; }

  $('#btn-login').disabled = false;
  $('#btn-login').addEventListener('click', async () => {
    status.textContent = '';
    try { await cloud.signIn(); }
    catch (e) { if (e.code !== 'auth/popup-closed-by-user') status.textContent = `No se pudo ingresar: ${e.message}`; }
  });
  $('#btn-logout').addEventListener('click', () => {
    if (confirm('¿Cerrar sesión?')) cloud.signOut();
  });
  cloud.onUser(u => u ? startSession(u) : endSession());
}

function startSession(u) {
  currentUser = u;
  document.body.classList.add('signed-in');
  const avatar = $('#user-avatar');
  avatar.src = u.photoURL || '';
  avatar.style.display = u.photoURL ? '' : 'none';
  $('#user-chip').title = `${u.displayName || ''} · ${u.email}`;
  firstSnapshot = true;
  unsubscribeData = cloud.subscribe(applyRemote, e => toast(`Error leyendo datos: ${e.message}`, true));
  unsubscribeGastos = cloud.subscribe(applyRemoteGastos, e => toast(`Error leyendo costos: ${e.message}`, true), 'gastos');
}

function endSession() {
  if (unsubscribeData) unsubscribeData();
  if (unsubscribeGastos) unsubscribeGastos();
  unsubscribeData = null;
  unsubscribeGastos = null;
  currentUser = null;
  data = [];
  synced = new Map();
  gastos = [];
  syncedGastos = new Map();
  gastoEditId = null;
  document.body.classList.remove('signed-in');
  closeModal();
  render();
}

// Aplica el estado de la nube conservando el orden local (los índices de la UI siguen siendo válidos)
function applyRemote(records, meta) {
  const byId = new Map(records.map(r => [r._id, r]));
  const next = data.filter(d => byId.has(d._id)).map(d => byId.get(d._id));
  const known = new Set(next.map(d => d._id));
  records.forEach(r => { if (!known.has(r._id)) next.push(r); });
  synced = new Map(records.map(r => [r._id, serialize(r)]));
  data = next;
  normalizeData();
  render();

  if (firstSnapshot && !meta.fromCache) {
    firstSnapshot = false;
    if (!records.length) offerLocalMigration();
  }
}

function applyRemoteGastos(records) {
  syncedGastos = new Map(records.map(r => [r._id, serialize(r)]));
  gastos = records;
  render();
}

// Datos que la versión anterior guardaba solo en este navegador
function offerLocalMigration() {
  let local = [];
  try { local = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (e) { /* sin datos locales */ }
  if (!local.length) return;
  if (!confirm(`Hay ${local.length} cotizaciones guardadas en este navegador. ¿Subirlas a tu cuenta?`)) return;
  data = local;
  normalizeData();
  saveData();
  render();
  toast(`${local.length} cotizaciones subidas a tu cuenta`);
}

// Garantiza que cada registro tenga su lista de pagos y migra valores antiguos.
// Si cambia la forma de los datos, agrega aquí la migración: se aplica al leer y se guarda en la próxima escritura.
function normalizeData() {
  data.forEach(d => {
    if (typeof d.Pagos === 'string') d.Pagos = parsePagosStr(d.Pagos);
    if (!Array.isArray(d.Pagos)) d.Pagos = [];
    if (d.Estado === 'Perdida') d.Estado = 'Sin respuesta definitiva';
    if (d.Tipo === 'Reforzamiento') d.Tipo = 'Reforzamiento Estructural';
  });
}

// JSON con llaves ordenadas y sin metadatos, para comparar contra la nube
function serialize(record) {
  const norm = v => Array.isArray(v) ? v.map(norm)
    : v && typeof v === 'object' ? Object.keys(v).filter(k => !k.startsWith('_')).sort().reduce((o, k) => (o[k] = norm(v[k]), o), {})
    : v;
  return JSON.stringify(norm(record));
}

// ── Data: Save ── envía a la nube solo los registros que cambiaron o se eliminaron
function saveData() {
  if (!currentUser) return;
  const upserts = [];
  const current = new Set();
  data.forEach(d => {
    if (!d._id) d._id = cloud.newId();
    current.add(d._id);
    const s = serialize(d);
    if (synced.get(d._id) !== s) { upserts.push(d); synced.set(d._id, s); }
  });
  const deletes = [...synced.keys()].filter(id => !current.has(id));
  deletes.forEach(id => synced.delete(id));
  if (!upserts.length && !deletes.length) return;
  cloud.commit(upserts, deletes).catch(e => toast(`Error guardando en la nube: ${e.message}`, true));
}

function saveGastos() {
  if (!currentUser) return;
  const upserts = [];
  const current = new Set();
  gastos.forEach(g => {
    if (!g._id) g._id = cloud.newId('gastos');
    current.add(g._id);
    const s = serialize(g);
    if (syncedGastos.get(g._id) !== s) { upserts.push(g); syncedGastos.set(g._id, s); }
  });
  const deletes = [...syncedGastos.keys()].filter(id => !current.has(id));
  deletes.forEach(id => syncedGastos.delete(id));
  if (!upserts.length && !deletes.length) return;
  cloud.commit(upserts, deletes, 'gastos').catch(e => toast(`Error guardando costos: ${e.message}`, true));
}

// ─────────────────────────────────────────────
//  CSV (la columna Pagos se serializa: hitos con '|', campos con '~')
//  Las columnas que no estén en CSV_COLUMNS también se importan y exportan,
//  así un campo nuevo agregado en el CSV se conserva sin tocar el código.
//  La columna ID enlaza cada fila con su registro en la nube: al reimportar
//  un CSV exportado, las filas con ID se actualizan en lugar de duplicarse.
// ─────────────────────────────────────────────
const CSV_COLUMNS = ['Fuente', 'Proyecto', 'Tipo', 'Cliente', 'Razón social', 'Fecha de envío', 'Valor', 'Metraje', 'Observación', 'Estado', 'Fecha de último seguimiento', 'Fecha de adjudicación', 'Pagos'];
const CSV_ID = 'ID';

// Parser con soporte de campos entre comillas (comas, comillas dobles y saltos de línea)
function parseCSVRows(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim()));
}

function parseCSV(text) {
  const rows = parseCSVRows(text);
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.trim());
  return rows.slice(1).map(vals => {
    const obj = {};
    headers.forEach((h, i) => {
      if (!h) return;
      const v = (vals[i] || '').trim();
      if (h === CSV_ID) { if (v && !v.includes('/')) obj._id = v; }
      else obj[h] = v;
    });
    obj.Pagos = parsePagosStr(obj.Pagos || '');
    return obj;
  });
}

function csvField(v) {
  v = String(v ?? '');
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function toCSV() {
  if (!data.length) return '';
  const extra = [];
  data.forEach(d => Object.keys(d).forEach(k => {
    if (!k.startsWith('_') && !CSV_COLUMNS.includes(k) && !extra.includes(k)) extra.push(k);
  }));
  const headers = [...CSV_COLUMNS, ...extra];
  const lines = [[...headers, CSV_ID].map(csvField).join(',')];
  data.forEach(d => {
    const vals = headers.map(h => h === 'Pagos' ? pagosToStr(d.Pagos) : d[h]);
    lines.push([...vals, d._id].map(csvField).join(','));
  });
  return lines.join('\r\n');
}

function parsePagosStr(str) {
  if (!str) return [];
  return str.split('|').filter(Boolean).map(p => {
    const [concepto = '', valor = '', remitida = '', pagada = '', recibido = ''] = p.split('~');
    return { concepto, valor, remitida, pagada, recibido };
  });
}

function pagosToStr(pagos) {
  if (!Array.isArray(pagos) || !pagos.length) return '';
  return pagos.map(p =>
    [p.concepto, p.valor, p.remitida, p.pagada, p.recibido].map(v => String(v || '').replace(/[|~]/g, ' ')).join('~')
  ).join('|');
}

// ─────────────────────────────────────────────
//  Helpers de fechas / seguimiento
// ─────────────────────────────────────────────
function parseDate(str) {
  if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  const d = new Date(str + 'T00:00:00');
  return isNaN(d) ? null : d;
}

function daysSince(str) {
  const d = parseDate(str);
  if (!d) return null;
  return Math.floor((Date.now() - d.getTime()) / 86400000);
}

// Fecha local (no UTC): con toISOString, después de las 7 p. m. en Colombia salía la fecha de mañana
function hoy() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Días entre dos fechas (str a → str b). null si falta alguna.
function daysBetween(a, b) {
  const da = parseDate(a), db = parseDate(b);
  if (!da || !db) return null;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

// Días que tardó en pagarse una cuenta desde su remisión
function diasEnPagar(p) {
  if (!p.pagada || !p.remitida) return null;
  return Math.max(daysBetween(p.remitida, p.pagada), 0);
}

// Días desde el último contacto (seguimiento o, si no hay, envío)
function diasSinContacto(d) {
  return daysSince(d['Fecha de último seguimiento']) ?? daysSince(d['Fecha de envío']);
}

function requiereSeguimiento(d) {
  if (!ESTADOS_ACTIVOS.includes(d.Estado)) return false;
  const dias = diasSinContacto(d);
  return dias === null || dias > DIAS_ALERTA;
}

function formatDate(str) {
  const d = parseDate(str);
  if (!d) return '—';
  const dia = String(d.getDate()).padStart(2, '0');
  const mes = MESES[d.getMonth()];
  const yy = d.getFullYear() !== new Date().getFullYear() ? ` ${String(d.getFullYear()).slice(2)}` : '';
  return `${dia} ${mes}${yy}`;
}

function relTime(dias) {
  if (dias === null) return '';
  if (dias === 0) return 'hoy';
  if (dias < 0) return `en ${-dias}d`;
  return `hace ${dias}d`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function valor(d) { return parseFloat(d.Valor) || 0; }
function valorPago(p) { return parseFloat(p.valor) || 0; }

// Valor que realmente llegó: si no se indicó, se asume el valor completo de la cuenta
function recibidoPago(p) {
  if (!p.pagada) return 0;
  const r = parseFloat(p.recibido);
  return (p.recibido === '' || p.recibido == null || isNaN(r)) ? valorPago(p) : r;
}

// Diferencia entre lo facturado y lo recibido (retefuente, ICA, etc.)
function retencionPago(p) {
  if (!p.pagada) return 0;
  return Math.max(valorPago(p) - recibidoPago(p), 0);
}

// ─────────────────────────────────────────────
//  Lógica de cobros
// ─────────────────────────────────────────────
// Estado de un hito: 'pendiente' (no remitida) | 'remitida' (esperando pago) | 'pagada'
function pagoEstado(p) {
  if (p.pagada) return 'pagada';
  if (p.remitida) return 'remitida';
  return 'pendiente';
}

// Resumen de cobro de un proyecto
function cobroResumen(d) {
  const pagos = d.Pagos || [];
  const total = valor(d);
  let cobrado = 0, recibido = 0, remitido = 0, porRemitir = 0, nPagados = 0;
  let sumDias = 0, nConTiempo = 0;
  pagos.forEach(p => {
    const v = valorPago(p);
    const e = pagoEstado(p);
    if (e === 'pagada') { cobrado += v; recibido += recibidoPago(p); nPagados++; }
    else if (e === 'remitida') remitido += v;
    else porRemitir += v;
    const dp = diasEnPagar(p);
    if (dp !== null) { sumDias += dp; nConTiempo++; }
  });
  const retenciones = Math.max(cobrado - recibido, 0);
  const diasPromedio = nConTiempo ? Math.round(sumDias / nConTiempo) : null;
  // Ejecutado = facturado (cuentas remitidas o pagadas); el proyecto está ejecutado cuando se facturó su valor total
  const facturado = cobrado + remitido;
  const porEjecutar = Math.max(total - facturado, 0);
  let estado;
  // Cobrado solo cuando se pagó el valor total del proyecto, no basta con que las cuentas registradas estén pagadas
  if (!pagos.length) estado = 'sin-cuentas';
  else if (remitido > 0) estado = 'en-cobro';
  else if (nPagados === pagos.length && cobrado >= total) estado = 'cobrado';
  else estado = 'por-remitir';
  return { pagos, total, cobrado, recibido, retenciones, remitido, porRemitir, facturado, porEjecutar, nPagados, nHitos: pagos.length, estado, diasPromedio };
}

// ── Render everything ──
function render() {
  renderStats();
  renderAlert();
  renderFunnel();
  renderCharts();
  renderTable();
  renderMobileCards();
  renderCobros();
  renderGastos();
  renderFlujo();
  populateFilterOptions();
  updateFilterUI();
  updateTabBadge();
}

function renderList() {
  renderTable();
  renderMobileCards();
  updateFilterUI();
}

// ─────────────────────────────────────────────
//  KPIs
// ─────────────────────────────────────────────
function renderStats() {
  const abiertas = data.filter(d => ESTADOS_ACTIVOS.includes(d.Estado));
  const adjudicadas = data.filter(d => d.Estado === 'Adjudicada');
  const perdidas = data.filter(d => d.Estado === 'Sin respuesta definitiva');
  // Las desistidas no cuentan en la tasa de éxito: el proyecto no se hizo, no se perdió frente a otro
  const desistidas = data.filter(d => d.Estado === 'Desistida');
  const pendientes = data.filter(requiereSeguimiento);

  const valorPipeline = abiertas.reduce((s, d) => s + valor(d), 0);
  const valorAdj = adjudicadas.reduce((s, d) => s + valor(d), 0);
  const decididas = adjudicadas.length + perdidas.length;
  const tasaExito = decididas > 0 ? ((adjudicadas.length / decididas) * 100).toFixed(0) : '—';

  // Adjudicado = cobrado + por cobrar (facturado sin pagar) + por ejecutar (sin facturar)
  let cobrado = 0, remitido = 0, retenciones = 0, porEjecutar = 0, nRemitidas = 0, enEjecucion = 0;
  adjudicadas.forEach(d => {
    const r = cobroResumen(d);
    cobrado += r.cobrado;
    remitido += r.remitido;
    retenciones += r.retenciones;
    porEjecutar += r.porEjecutar;
    nRemitidas += r.pagos.filter(p => pagoEstado(p) === 'remitida').length;
    if (r.porEjecutar > 0) enEjecucion++;
  });
  const porCobrar = remitido;
  const pendienteTotal = porCobrar + porEjecutar;
  const nPendientes = adjudicadas.filter(d => cobroResumen(d).estado !== 'cobrado').length;

  statsGrid.innerHTML = `
    <div class="stat-card clickable ${kpiFilter === 'pipeline' ? 'active' : ''}" data-kpi="pipeline" title="Clic para ver estas cotizaciones">
      <div class="label">Pipeline Abierto</div>
      <div class="value accent">$${formatMoney(valorPipeline)}</div>
      <div class="sub">${abiertas.length} cotizaciones activas</div>
    </div>
    <div class="stat-card">
      <div class="label">Adjudicado</div>
      <div class="value win">$${formatMoney(valorAdj)}</div>
      <div class="sub">${adjudicadas.length} proyectos ganados</div>
    </div>
    <div class="stat-card clickable" data-action="cobros" title="Clic para ver cobros">
      <div class="label">Por Cobrar</div>
      <div class="value ${porCobrar ? 'alert' : ''}">$${formatMoney(porCobrar)}</div>
      <div class="sub">${nRemitidas ? `${nRemitidas} cuenta${nRemitidas > 1 ? 's' : ''} remitida${nRemitidas > 1 ? 's' : ''} sin pagar` : 'facturado y sin pagar'}</div>
    </div>
    <div class="stat-card clickable" data-action="cobros" title="Clic para ver cobros">
      <div class="label">Por Ejecutar</div>
      <div class="value accent">$${formatMoney(porEjecutar)}</div>
      <div class="sub">${enEjecucion ? `${enEjecucion} proyecto${enEjecucion > 1 ? 's' : ''} sin facturar completo` : 'todo lo adjudicado está facturado'}</div>
    </div>
    <div class="stat-card clickable" data-action="cobros" title="Clic para ver cobros">
      <div class="label">Pendiente Total</div>
      <div class="value ${pendienteTotal ? 'alert' : ''}">$${formatMoney(pendienteTotal)}</div>
      <div class="sub">por cobrar + por ejecutar · ${nPendientes} proyecto${nPendientes === 1 ? '' : 's'}</div>
    </div>
    <div class="stat-card clickable" data-action="cobros" title="Clic para ver cobros">
      <div class="label">Cobrado</div>
      <div class="value win">$${formatMoney(cobrado)}</div>
      <div class="sub">${retenciones
        ? `neto recibido $${formatMoneyShort(cobrado - retenciones)} · ret. $${formatMoneyShort(retenciones)}`
        : (valorAdj ? Math.round((cobrado / valorAdj) * 100) + '% del adjudicado' : 'sin adjudicados')}</div>
    </div>
    <div class="stat-card">
      <div class="label">Tasa de Éxito</div>
      <div class="value">${tasaExito}${tasaExito !== '—' ? '%' : ''}</div>
      <div class="sub">${adjudicadas.length} ganadas / ${perdidas.length} sin respuesta${desistidas.length ? ` · ${desistidas.length} desistidas` : ''}</div>
    </div>
    <div class="stat-card clickable ${pendientes.length ? 'warn' : ''} ${kpiFilter === 'followup' ? 'active' : ''}" data-kpi="followup" title="Clic para filtrar">
      <div class="label">Req. Seguimiento</div>
      <div class="value ${pendientes.length ? 'alert' : ''}">${pendientes.length}</div>
      <div class="sub">sin contacto hace +${DIAS_ALERTA} días</div>
    </div>
  `;
}

// ─────────────────────────────────────────────
//  Alertas (seguimiento + cobros)
// ─────────────────────────────────────────────
function renderAlert() {
  const banner = $('#alert-banner');
  const banners = [];

  // Cotizaciones activas sin contacto reciente
  const criticas = data.filter(d => {
    if (!ESTADOS_ACTIVOS.includes(d.Estado)) return false;
    const dias = diasSinContacto(d);
    return dias === null || dias > DIAS_CRITICO;
  });
  if (criticas.length) {
    const valorRiesgo = criticas.reduce((s, d) => s + valor(d), 0);
    banners.push(`
      <div class="alert-banner" data-action="followup">
        <span class="alert-icon">⚠</span>
        <span><strong>${criticas.length} cotización${criticas.length > 1 ? 'es' : ''}</strong> sin contacto hace más de ${DIAS_CRITICO} días
        ${valorRiesgo ? `— <strong>$${formatMoney(valorRiesgo)}</strong> en riesgo` : ''}</span>
        <span class="alert-cta">Ver →</span>
      </div>`);
  }

  // 'Por definir' estancadas hace más de N días
  const porDefinir = data.filter(d => {
    if (d.Estado !== 'Por definir') return false;
    const dias = diasSinContacto(d);
    return dias === null || dias > DIAS_POR_DEFINIR;
  });
  if (porDefinir.length) {
    const valorPD = porDefinir.reduce((s, d) => s + valor(d), 0);
    banners.push(`
      <div class="alert-banner pordefinir" data-action="pordefinir">
        <span class="alert-icon">⏳</span>
        <span><strong>${porDefinir.length} cotización${porDefinir.length > 1 ? 'es' : ''} "Por definir"</strong> sin resolverse hace más de ${DIAS_POR_DEFINIR} días
        ${valorPD ? `— <strong>$${formatMoney(valorPD)}</strong> esperando decisión` : ''}</span>
        <span class="alert-cta">Ver →</span>
      </div>`);
  }

  // Cuentas remitidas sin pago hace demasiado
  let cuentasVencidas = 0, valorVencido = 0;
  data.filter(d => d.Estado === 'Adjudicada').forEach(d => {
    (d.Pagos || []).forEach(p => {
      if (pagoEstado(p) === 'remitida' && (daysSince(p.remitida) ?? 0) > DIAS_COBRO_ALERTA) {
        cuentasVencidas++;
        valorVencido += valorPago(p);
      }
    });
  });
  if (cuentasVencidas) {
    banners.push(`
      <div class="alert-banner cobro" data-action="cobros-vencidos">
        <span class="alert-icon">💰</span>
        <span><strong>${cuentasVencidas} cuenta${cuentasVencidas > 1 ? 's' : ''} de cobro</strong> remitida${cuentasVencidas > 1 ? 's' : ''} sin pago hace más de ${DIAS_COBRO_ALERTA} días
        ${valorVencido ? `— <strong>$${formatMoney(valorVencido)}</strong> por recaudar` : ''}</span>
        <span class="alert-cta">Ver →</span>
      </div>`);
  }

  // Adjudicadas sin ninguna cuenta de cobro
  const sinCuenta = data.filter(d => d.Estado === 'Adjudicada' && cobroResumen(d).estado === 'sin-cuentas');
  if (sinCuenta.length) {
    const valorSin = sinCuenta.reduce((s, d) => s + valor(d), 0);
    banners.push(`
      <div class="alert-banner cobro" data-action="cobros-sincuenta">
        <span class="alert-icon">🧾</span>
        <span><strong>${sinCuenta.length} proyecto${sinCuenta.length > 1 ? 's' : ''} adjudicado${sinCuenta.length > 1 ? 's' : ''}</strong> sin cuenta de cobro registrada
        ${valorSin ? `— <strong>$${formatMoney(valorSin)}</strong> sin facturar` : ''}</span>
        <span class="alert-cta">Ver →</span>
      </div>`);
  }

  banner.innerHTML = banners.join('');
}

// ─────────────────────────────────────────────
//  Funnel (clic = filtrar por estado)
// ─────────────────────────────────────────────
function renderFunnel() {
  const counts = {}, valores = {};
  ESTADOS.forEach(e => { counts[e] = 0; valores[e] = 0; });
  data.forEach(d => {
    if (counts[d.Estado] !== undefined) { counts[d.Estado]++; valores[d.Estado] += valor(d); }
  });
  const total = data.length || 1;
  const estadoActivo = $('#filter-estado').value;

  funnelBar.innerHTML = ESTADOS.map(e => {
    const pct = Math.max((counts[e] / total) * 100, 6);
    const sel = estadoActivo === e ? ' selected' : (estadoActivo ? ' dimmed' : '');
    return `<div class="funnel-segment ${ESTADO_CSS[e]}${sel}" data-estado="${e}" style="width:${pct}%" title="${e}: ${counts[e]} · $${formatMoney(valores[e])}">${counts[e]}</div>`;
  }).join('');

  funnelLabels.innerHTML = ESTADOS.map(e => {
    const pct = Math.max((counts[e] / total) * 100, 6);
    return `<div class="funnel-label" style="width:${pct}%">
      <span class="count">${counts[e]}</span>${e}
      <span class="flabel-valor">${valores[e] ? '$' + formatMoneyShort(valores[e]) : ''}</span>
    </div>`;
  }).join('');
}

// ─────────────────────────────────────────────
//  Charts (insights)
// ─────────────────────────────────────────────
function renderCharts() {
  renderChartMonthly();
  renderChartFuente();
  renderChartTipo();
  renderChartClientes();
  renderChartCartera();
}

// Fecha en que se envió la primera cuenta de cobro (total o parcial) de un proyecto
function fechaPrimeraCuenta(d) {
  const fechas = (d.Pagos || []).map(p => p.remitida || p.pagada).filter(f => parseDate(f)).sort();
  return fechas[0] || '';
}

const MESES_GRAFICA = 8; // meses visibles con la tarjeta contraída
let monthlyExpanded = false;

// Evolución mensual: valor cotizado vs adjudicado por mes
function renderChartMonthly() {
  const el = $('#chart-monthly');
  // Cotizado va al mes de envío de la cotización; adjudicado al mes en que se envió la primera cuenta de cobro.
  // Los adjudicados sin cuentas enviadas usan su fecha de adjudicación (o de envío, si no la tienen).
  const meses = {};
  const mes = key => meses[key] || (meses[key] = { cotizado: 0, adjudicado: 0, n: 0, nAdj: 0, sinCuenta: 0 });
  data.forEach(d => {
    const f = d['Fecha de envío'];
    if (parseDate(f)) {
      const m = mes(f.slice(0, 7));
      m.cotizado += valor(d);
      m.n++;
    }
    if (d.Estado === 'Adjudicada') {
      const primera = fechaPrimeraCuenta(d);
      const fecha = primera || fechaAdjudicacion(d).fecha;
      if (!fecha) return;
      const m = mes(fecha.slice(0, 7));
      m.adjudicado += valor(d);
      m.nAdj++;
      if (!primera) m.sinCuenta++;
    }
  });

  const todas = Object.keys(meses).sort();
  const keys = monthlyExpanded ? todas : todas.slice(-MESES_GRAFICA);
  const hint = $('#monthly-hint');
  hint.textContent = monthlyExpanded ? '· clic para contraer'
    : todas.length > MESES_GRAFICA ? `· clic para ver los ${todas.length} meses` : '· clic para ampliar';
  if (!keys.length) { el.innerHTML = '<div class="chart-empty">Sin datos de fechas</div>'; return; }

  const max = Math.max(...keys.map(k => Math.max(meses[k].cotizado, meses[k].adjudicado)), 1);
  el.innerHTML = `
    <div class="bar-chart">
      ${keys.map(k => {
        const m = meses[k];
        const [y, mo] = k.split('-');
        const label = `${MESES[parseInt(mo) - 1]}${y.slice(2) !== String(new Date().getFullYear()).slice(2) ? ' ' + y.slice(2) : ''}`;
        const nota = m.sinCuenta ? ` (${m.sinCuenta} aún sin cuenta de cobro enviada)` : '';
        return `<div class="bar-group" title="${label}: cotizado $${formatMoney(m.cotizado)} en ${m.n} cot. · adjudicado $${formatMoney(m.adjudicado)} en ${m.nAdj} proy.${nota}">
          <div class="bars">
            <div class="bar bar-cotizado" style="height:${(m.cotizado / max) * 100}%"></div>
            <div class="bar bar-adjudicado" style="height:${(m.adjudicado / max) * 100}%"></div>
          </div>
          <div class="bar-label">${label}</div>
        </div>`;
      }).join('')}
    </div>
    <div class="chart-legend">
      <span><i style="background:var(--accent)"></i>Cotizado (envío de la cotización)</span>
      <span><i style="background:var(--adjudicada)"></i>Adjudicado (envío de la 1.ª cuenta de cobro)</span>
    </div>`;
}

// Rendimiento por fuente: volumen, valor y tasa de conversión
function renderChartFuente() {
  const el = $('#chart-fuente');
  const fuentes = {};
  data.forEach(d => {
    const f = d.Fuente || 'Sin fuente';
    if (!fuentes[f]) fuentes[f] = { n: 0, valor: 0, valorGanado: 0, ganadas: 0, perdidas: 0 };
    fuentes[f].n++;
    fuentes[f].valor += valor(d);
    if (d.Estado === 'Adjudicada') { fuentes[f].ganadas++; fuentes[f].valorGanado += valor(d); }
    if (d.Estado === 'Sin respuesta definitiva') { fuentes[f].perdidas++; }
  });

  const keys = Object.keys(fuentes).sort((a, b) => fuentes[b].valor - fuentes[a].valor);
  if (!keys.length) { el.innerHTML = '<div class="chart-empty">Sin datos</div>'; return; }
  const max = Math.max(...keys.map(k => fuentes[k].valor), 1);

  el.innerHTML = keys.map(k => {
    const f = fuentes[k];
    const decididas = f.ganadas + f.perdidas;
    const conv = decididas > 0 ? Math.round((f.ganadas / decididas) * 100) : null;
    const convClass = conv === null ? '' : conv >= 60 ? 'good' : conv >= 30 ? 'mid' : 'bad';
    return `<div class="hbar-row" title="${esc(k)}: ${f.n} cotizaciones · $${formatMoney(f.valor)} · ${f.ganadas} ganadas, ${f.perdidas} sin respuesta">
      <div class="hbar-head">
        <span class="hbar-name">${esc(k)}</span>
        <span class="hbar-meta">${f.n} cot. · $${formatMoneyShort(f.valor)}
          ${conv !== null ? `<span class="conv-badge ${convClass}">${conv}% conv</span>` : '<span class="conv-badge">sin cerrar</span>'}
        </span>
      </div>
      <div class="hbar-track"><div class="hbar-fill" style="width:${(f.valor / max) * 100}%">
        <div class="hbar-fill-won" style="width:${f.valor ? (f.valorGanado / f.valor) * 100 : 0}%" title="Adjudicado: $${formatMoney(f.valorGanado)}"></div>
      </div></div>
    </div>`;
  }).join('');
}

// Donut por tipo de servicio (por valor cotizado)
function renderChartTipo() {
  const el = $('#chart-tipo');
  const tipos = {};
  data.forEach(d => {
    const t = d.Tipo || 'Sin tipo';
    if (!tipos[t]) tipos[t] = { n: 0, valor: 0 };
    tipos[t].n++;
    tipos[t].valor += valor(d);
  });

  const keys = Object.keys(tipos).sort((a, b) => tipos[b].valor - tipos[a].valor);
  const totalValor = keys.reduce((s, k) => s + tipos[k].valor, 0);
  if (!keys.length || !totalValor) { el.innerHTML = '<div class="chart-empty">Sin datos de valor</div>'; return; }

  let acc = 0;
  const stops = keys.map((k, i) => {
    const from = (acc / totalValor) * 360;
    acc += tipos[k].valor;
    const to = (acc / totalValor) * 360;
    return `${PALETTE[i % PALETTE.length]} ${from}deg ${to}deg`;
  }).join(', ');

  el.innerHTML = `
    <div class="donut-wrap">
      <div class="donut" style="background:conic-gradient(${stops})"><div class="donut-hole">
        <span>$${formatMoneyShort(totalValor)}</span><small>total</small>
      </div></div>
      <div class="donut-legend">
        ${keys.map((k, i) => `<div class="legend-row" title="$${formatMoney(tipos[k].valor)}">
          <i style="background:${PALETTE[i % PALETTE.length]}"></i>
          <span class="legend-name">${esc(k)}</span>
          <span class="legend-val">${Math.round((tipos[k].valor / totalValor) * 100)}% · ${tipos[k].n}</span>
        </div>`).join('')}
      </div>
    </div>`;
}

// Top clientes por valor adjudicado
function renderChartClientes() {
  const el = $('#chart-clientes');
  const clientes = {};
  data.forEach(d => {
    if (d.Estado !== 'Adjudicada') return;
    const c = d['Razón social'] || d.Cliente || 'Sin cliente';
    if (!clientes[c]) clientes[c] = { n: 0, valor: 0 };
    clientes[c].n++;
    clientes[c].valor += valor(d);
  });

  const keys = Object.keys(clientes).sort((a, b) => clientes[b].valor - clientes[a].valor).slice(0, 5);
  if (!keys.length) { el.innerHTML = '<div class="chart-empty">Aún no hay proyectos adjudicados</div>'; return; }
  const max = clientes[keys[0]].valor || 1;

  el.innerHTML = keys.map((k, i) => {
    const c = clientes[k];
    return `<div class="hbar-row">
      <div class="hbar-head">
        <span class="hbar-name">${i + 1}. ${esc(k)}</span>
        <span class="hbar-meta">${c.n} proy. · $${formatMoneyShort(c.valor)}</span>
      </div>
      <div class="hbar-track"><div class="hbar-fill won" style="width:${(c.valor / max) * 100}%"></div></div>
    </div>`;
  }).join('');
}

// Estado de cartera: cobrado / remitido en espera / por facturar (sobre adjudicado)
function renderChartCartera() {
  const el = $('#chart-cartera');
  const adjudicadas = data.filter(d => d.Estado === 'Adjudicada');
  const valorAdj = adjudicadas.reduce((s, d) => s + valor(d), 0);
  if (!valorAdj) { el.innerHTML = '<div class="chart-empty">Aún no hay valor adjudicado</div>'; return; }

  let cobrado = 0, remitido = 0, retenciones = 0, porEjecutar = 0;
  adjudicadas.forEach(d => {
    const r = cobroResumen(d);
    cobrado += r.cobrado;
    remitido += r.remitido;
    retenciones += r.retenciones;
    porEjecutar += r.porEjecutar;
  });
  const total = cobrado + remitido + porEjecutar || 1;

  const segs = [
    { label: 'Cobrado', valor: cobrado, color: 'var(--adjudicada)' },
    { label: 'Por cobrar (remitido)', valor: remitido, color: 'var(--enviada)' },
    { label: 'Por ejecutar (sin facturar)', valor: porEjecutar, color: 'var(--por-definir)' }
  ];

  el.innerHTML = `
    <div class="stack-bar">
      ${segs.filter(s => s.valor > 0).map(s =>
        `<div class="stack-seg" style="width:${(s.valor / total) * 100}%;background:${s.color}" title="${s.label}: $${formatMoney(s.valor)}"></div>`
      ).join('')}
    </div>
    <div class="stack-legend">
      ${segs.map(s => `<div class="legend-row">
        <i style="background:${s.color}"></i>
        <span class="legend-name">${s.label}</span>
        <span class="legend-val">$${formatMoneyShort(s.valor)} · ${Math.round((s.valor / total) * 100)}%</span>
      </div>`).join('')}
      ${retenciones ? `<div class="cartera-nota">Del cobrado, $${formatMoney(retenciones)} fueron retenciones — neto recibido $${formatMoney(cobrado - retenciones)}</div>` : ''}
    </div>`;
}

// ─────────────────────────────────────────────
//  Filter logic
// ─────────────────────────────────────────────
function getFiltered() {
  const search = ($('#search-input').value || '').toLowerCase();
  const estado = $('#filter-estado').value;
  const fuente = $('#filter-fuente').value;
  const tipo = $('#filter-tipo').value;

  let filtered = data.filter(d => {
    if (kpiFilter && !KPI_FILTERS[kpiFilter].test(d)) return false;
    if (estado && d.Estado !== estado) return false;
    if (fuente && d.Fuente !== fuente) return false;
    if (tipo && d.Tipo !== tipo) return false;
    if (search) {
      const hay = [d.Proyecto, d.Cliente, d['Razón social']].join(' ').toLowerCase().includes(search);
      if (!hay) return false;
    }
    return true;
  });

  if (sortCol) {
    filtered.sort((a, b) => {
      let va = a[sortCol] || '', vb = b[sortCol] || '';
      if (sortCol === 'Valor' || sortCol === 'Metraje') {
        va = parseFloat(va) || 0; vb = parseFloat(vb) || 0;
      }
      if (va < vb) return sortAsc ? -1 : 1;
      if (va > vb) return sortAsc ? 1 : -1;
      return 0;
    });
  }
  return filtered;
}

function hasActiveFilters() {
  return !!($('#search-input').value || $('#filter-estado').value || $('#filter-fuente').value || $('#filter-tipo').value || kpiFilter);
}

function updateFilterUI() {
  const filtered = getFiltered();
  const valorTotal = filtered.reduce((s, d) => s + valor(d), 0);
  $('#results-count').innerHTML = kpiFilter
    ? `<span class="chip-followup">${KPI_FILTERS[kpiFilter].label} <button id="chip-clear">✕</button></span> ${filtered.length} de ${data.length}`
    : `Mostrando <strong>${filtered.length}</strong> de ${data.length} cotizaciones`;
  $('#results-value').textContent = valorTotal ? `$${formatMoney(valorTotal)} en este filtro` : '';
  $('#btn-clear-filters').style.display = hasActiveFilters() ? 'inline-flex' : 'none';

  // indicadores de orden
  document.querySelectorAll('.data-table thead th[data-col]').forEach(th => {
    const ind = th.querySelector('.sort-ind');
    if (ind) ind.textContent = th.dataset.col === sortCol ? (sortAsc ? ' ▲' : ' ▼') : '';
  });

  const chipBtn = $('#chip-clear');
  if (chipBtn) chipBtn.addEventListener('click', () => { kpiFilter = ''; renderStats(); renderList(); });
}

// ─────────────────────────────────────────────
//  Table
// ─────────────────────────────────────────────
function seguimientoCell(d) {
  const fecha = d['Fecha de último seguimiento'] || d['Fecha de envío'];
  const dias = diasSinContacto(d);
  const activa = ESTADOS_ACTIVOS.includes(d.Estado);
  let cls = '';
  if (activa) {
    if (dias === null || dias > DIAS_CRITICO) cls = 'seg-critico';
    else if (dias > DIAS_ALERTA) cls = 'seg-alerta';
    else cls = 'seg-ok';
  }
  if (!fecha) return `<span class="seg-badge ${cls}">sin registro</span>`;
  return `${formatDate(fecha)} <span class="seg-badge ${cls}">${relTime(dias)}</span>`;
}

function cobroCell(d) {
  if (d.Estado !== 'Adjudicada') return '—';
  const r = cobroResumen(d);
  if (r.estado === 'sin-cuentas') return `<span class="seg-badge seg-alerta">sin cuenta</span>`;
  const pct = r.total ? Math.min(Math.round((r.cobrado / r.total) * 100), 100) : (r.nPagados === r.nHitos ? 100 : 0);
  return `<div class="mini-cobro" title="Cobrado $${formatMoney(r.cobrado)} de $${formatMoney(r.total)} · ${r.nPagados}/${r.nHitos} cuentas pagadas${r.retenciones ? ` · neto recibido $${formatMoney(r.recibido)} (ret. $${formatMoney(r.retenciones)})` : ''}">
    <div class="mini-track"><div class="mini-fill" style="width:${pct}%"></div></div>
    <span class="mini-label">${pct}%</span>
  </div>`;
}

function renderTable() {
  const filtered = getFiltered();
  if (!filtered.length) {
    tableBody.innerHTML = `<tr><td colspan="12"><div class="empty-state"><div class="icon">📋</div><p>No hay cotizaciones que mostrar</p></div></td></tr>`;
    return;
  }
  tableBody.innerHTML = filtered.map(d => {
    const idx = data.indexOf(d);
    const css = ESTADO_CSS[d.Estado] || '';
    const obs = d['Observación'] ? ` title="${esc(d['Observación'])}"` : '';
    return `<tr data-idx="${idx}">
      <td class="cell-proyecto wrap"${obs}><span>${esc(d.Proyecto)}</span>${d['Observación'] ? '<span class="obs-dot" title="Tiene observación">●</span>' : ''}</td>
      <td class="wrap" title="${esc(d.Cliente)}">${esc(d.Cliente) || '—'}</td>
      <td class="wrap" title="${esc(d['Razón social'])}">${esc(d['Razón social']) || '—'}</td>
      <td class="wrap">${esc(d.Tipo)}</td>
      <td>${esc(d.Fuente)}</td>
      <td>${formatDate(d['Fecha de envío'])}</td>
      <td>${seguimientoCell(d)}</td>
      <td class="num">${valor(d) ? '$' + formatMoney(valor(d)) : '—'}</td>
      <td class="num">${parseFloat(d.Metraje) ? d.Metraje : '—'}</td>
      <td class="cell-estado"><span class="status-badge ${css}"><span class="dot"></span>${esc(d.Estado)}</span></td>
      <td>${cobroCell(d)}</td>
      <td><button class="btn-icon btn-status" data-idx="${idx}" title="Cambiar estado">⋮</button></td>
    </tr>`;
  }).join('');
}

// ── Mobile Cards ──
function renderMobileCards() {
  const filtered = getFiltered();
  if (!filtered.length) {
    mobileCards.innerHTML = `<div class="empty-state"><div class="icon">📋</div><p>No hay cotizaciones</p></div>`;
    return;
  }
  mobileCards.innerHTML = filtered.map(d => {
    const idx = data.indexOf(d);
    const css = ESTADO_CSS[d.Estado] || '';
    const cobro = d.Estado === 'Adjudicada' ? `<div class="mc-seg">Cobro: ${cobroCell(d)}</div>` : '';
    return `<div class="mobile-card" data-idx="${idx}">
      <div class="mobile-card-header">
        <h4>${esc(d.Proyecto)}</h4>
        <span class="status-badge ${css}"><span class="dot"></span>${esc(d.Estado)}</span>
      </div>
      <div class="mobile-card-body">
        <div>Cliente: <strong>${esc(d.Cliente) || '—'}</strong></div>
        <div>Tipo: <strong>${esc(d.Tipo)}</strong></div>
        <div>Valor: <strong>${valor(d) ? '$' + formatMoney(valor(d)) : '—'}</strong></div>
        <div>Envío: <strong>${formatDate(d['Fecha de envío'])}</strong></div>
        <div class="mc-seg">Seguimiento: ${seguimientoCell(d)}</div>
        ${cobro}
      </div>
    </div>`;
  }).join('');
}

// ─────────────────────────────────────────────
//  Vista Cobros
// ─────────────────────────────────────────────
// Fecha de adjudicación registrada; los proyectos anteriores a ese campo usan la fecha de envío
function fechaAdjudicacion(d) {
  if (parseDate(d[F_ADJ])) return { fecha: d[F_ADJ], estimada: false };
  return { fecha: parseDate(d['Fecha de envío']) ? d['Fecha de envío'] : '', estimada: true };
}

function ordenarCobros(lista) {
  const adj = d => fechaAdjudicacion(d).fecha || '';
  const porFechaDesc = (a, b) => adj(b).localeCompare(adj(a));
  const saldo = d => { const r = cobroResumen(d); return r.total - r.cobrado; };
  const orden = {
    'pendientes': (a, b) => (cobroResumen(a).estado === 'cobrado') - (cobroResumen(b).estado === 'cobrado') || porFechaDesc(a, b),
    'adj-desc': porFechaDesc,
    'adj-asc': (a, b) => porFechaDesc(b, a),
    'saldo': (a, b) => saldo(b) - saldo(a) || porFechaDesc(a, b)
  }[cobroSort] || porFechaDesc;
  return [...lista].sort(orden);
}

function renderCobros() {
  const adjudicadas = data.filter(d => d.Estado === 'Adjudicada');
  if (!adjudicadas.length) {
    cobrosView.innerHTML = `<div class="empty-state"><div class="icon">💰</div><p>Aún no hay proyectos adjudicados.<br>Cuando adjudiques una cotización aparecerá aquí para gestionar sus cuentas de cobro.</p></div>`;
    return;
  }

  // Conteos para los chips de filtro
  const counts = { '': adjudicadas.length, 'sin-cuentas': 0, 'por-remitir': 0, 'en-cobro': 0, 'cobrado': 0 };
  adjudicadas.forEach(d => counts[cobroResumen(d).estado]++);

  const chips = ['', 'sin-cuentas', 'por-remitir', 'en-cobro', 'cobrado'].map(k =>
    `<button class="chip ${cobroFilter === k ? 'active' : ''}" data-cfilter="${k}">${k ? COBRO_LABEL[k] : 'Todos'} <span>${counts[k]}</span></button>`
  ).join('');

  const visibles = ordenarCobros(adjudicadas.filter(d => !cobroFilter || cobroResumen(d).estado === cobroFilter));
  const agrupar = cobroSort === 'pendientes';
  const nPendientes = visibles.filter(d => cobroResumen(d).estado !== 'cobrado').length;

  const cards = visibles.map((d, i) => {
    const idx = data.indexOf(d);
    const r = cobroResumen(d);
    const adj = fechaAdjudicacion(d);
    const adjHtml = adj.fecha
      ? `<span class="cobro-adj ${adj.estimada ? 'estimada' : ''}" title="${adj.estimada ? 'Sin fecha de adjudicación: se usa la fecha de envío' : 'Fecha de adjudicación'}">📅 ${adj.estimada ? '~' : ''}${formatDate(adj.fecha)}</span>`
      : '';
    const pendiente = r.estado !== 'cobrado';
    const grupo = !agrupar ? ''
      : i === 0 && pendiente ? `<div class="cobros-grupo">Faltan por cobrar <span>${nPendientes}</span></div>`
      : !pendiente && (i === 0 || cobroResumen(visibles[i - 1]).estado !== 'cobrado') ? `<div class="cobros-grupo">Cobrados <span>${visibles.length - nPendientes}</span></div>`
      : '';
    // Gastos asignados al proyecto: margen = recibido (neto) − gastos
    const gastoProy = gastosDeProyecto(d).reduce((s, g) => s + valorGasto(g), 0);
    const margen = r.recibido - gastoProy;
    const saldos = [
      r.remitido ? `<span class="saldo cobrar">Por cobrar $${formatMoneyShort(r.remitido)}</span>` : '',
      r.porEjecutar ? `<span class="saldo ejecutar">Por ejecutar $${formatMoneyShort(r.porEjecutar)}</span>` : '',
      gastoProy ? `<span class="saldo gasto" title="Costos asignados a este proyecto en la pestaña Costos">Costos $${formatMoneyShort(gastoProy)}</span>` : '',
      gastoProy ? `<span class="saldo margen ${margen < 0 ? 'negativo' : ''}" title="Recibido neto − costos del proyecto">Margen ${margen < 0 ? '−' : ''}$${formatMoneyShort(Math.abs(margen))}${r.recibido > 0 ? ` (${Math.round((margen / r.recibido) * 100)}%)` : ''}</span>` : ''
    ].join('');
    const pct = r.total ? Math.min(Math.round((r.cobrado / r.total) * 100), 100) : (r.nHitos && r.nPagados === r.nHitos ? 100 : 0);

    const hitos = r.pagos.map((p, i) => {
      const e = pagoEstado(p);
      let estadoHtml = '', accion = '';
      if (e === 'pendiente') {
        estadoHtml = `<span class="hito-chip pendiente">Por remitir</span>`;
        accion = `<button class="btn-mini" data-action="remitir" data-idx="${idx}" data-pidx="${i}" title="Marcar como remitida hoy">✉ Remitir</button>`;
      } else if (e === 'remitida') {
        const dias = daysSince(p.remitida);
        const vencida = (dias ?? 0) > DIAS_COBRO_ALERTA;
        estadoHtml = `<span class="hito-chip remitida ${vencida ? 'vencida' : ''}" title="Remitida el ${formatDate(p.remitida)}">Remitida ${relTime(dias)}</span>`;
        if (payingPago === `${idx}:${i}`) {
          accion = `<span class="pay-confirm">
            <input type="number" class="pay-recibido" value="${valorPago(p) || ''}" placeholder="Valor recibido" title="Valor que llegó realmente (después de retenciones)">
            <button class="btn-mini ok" data-action="confirmar-pago" data-idx="${idx}" data-pidx="${i}" title="Confirmar pago con el valor recibido">✓</button>
            <button class="btn-mini" data-action="cancelar-pago" title="Cancelar">✕</button>
          </span>`;
        } else {
          accion = `<button class="btn-mini ok" data-action="pagar" data-idx="${idx}" data-pidx="${i}" title="Registrar pago (podrás indicar el valor recibido)">✓ Pagada</button>`;
        }
      } else {
        const ret = retencionPago(p);
        const dpago = diasEnPagar(p);
        estadoHtml = `<span class="hito-chip pagada" title="Pagada el ${formatDate(p.pagada)} · recibido $${formatMoney(recibidoPago(p))}">✓ Pagada ${formatDate(p.pagada)}</span>`
          + (dpago !== null ? `<span class="hito-chip tiempo ${dpago > DIAS_COBRO_ALERTA ? 'lento' : ''}" title="Remitida ${formatDate(p.remitida)} → pagada ${formatDate(p.pagada)}">⏱ ${dpago === 0 ? 'mismo día' : dpago + 'd en pagar'}</span>` : '')
          + (ret ? `<span class="hito-chip ret" title="Recibido $${formatMoney(recibidoPago(p))} de $${formatMoney(valorPago(p))} facturados">ret. $${formatMoneyShort(ret)}</span>` : '');
      }
      return `<div class="hito-row ${e}">
        <span class="hito-concepto" title="${esc(p.concepto)}">${esc(p.concepto) || 'Cuenta de cobro'}</span>
        <span class="hito-valor">${valorPago(p) ? '$' + formatMoney(valorPago(p)) : '—'}</span>
        ${estadoHtml}
        <span class="hito-actions">${accion}<button class="btn-mini del" data-action="delpago" data-idx="${idx}" data-pidx="${i}" title="Eliminar cuenta">✕</button></span>
      </div>`;
    }).join('');

    const diff = r.total - (r.cobrado + r.remitido + r.porRemitir);

    return `${grupo}<div class="cobro-card estado-${r.estado}">
      <div class="cobro-head" data-idx="${idx}" title="Clic para editar el proyecto">
        <div class="cobro-head-info">
          <h4>${esc(d.Proyecto)}</h4>
          <span class="cobro-cliente">${esc(d['Razón social'] || d.Cliente) || '—'}${adjHtml}</span>
        </div>
        <div class="cobro-head-right">
          <span class="cobro-estado-chip ${r.estado}">${COBRO_LABEL[r.estado]}</span>
          <span class="cobro-valor">$${formatMoney(r.total)}</span>
        </div>
      </div>
      <div class="cobro-progress">
        <div class="cobro-track">
          <div class="cobro-fill" style="width:${pct}%"></div>
          <div class="cobro-fill-remitido" style="width:${r.total ? Math.min(((r.cobrado + r.remitido) / r.total) * 100, 100) : 0}%"></div>
        </div>
        <span class="cobro-pct">${pct}% cobrado · $${formatMoneyShort(r.cobrado)} de $${formatMoneyShort(r.total)}${r.retenciones ? ` · neto recibido $${formatMoneyShort(r.recibido)} <span class="ret-nota">(ret. $${formatMoneyShort(r.retenciones)})</span>` : ''}${r.diasPromedio !== null ? ` · <span class="tiempo-nota">⏱ ${r.nPagados > 1 ? 'prom. ' : ''}${r.diasPromedio === 0 ? 'pago mismo día' : r.diasPromedio + 'd en cobrar'}</span>` : ''}</span>
        ${saldos ? `<div class="cobro-saldos">${saldos}</div>` : ''}
      </div>
      <div class="cobro-hitos">
        ${hitos || '<div class="hito-empty">Sin cuentas de cobro registradas</div>'}
        ${diff > 0 && r.nHitos ? `<div class="hito-resto">Sin asignar a cuentas: $${formatMoney(diff)}</div>` : ''}
      </div>
      <div class="hito-add">
        <input type="text" class="add-concepto" placeholder="Concepto (ej. Anticipo 50%)">
        <input type="number" class="add-valor" placeholder="Valor $">
        <button class="btn-mini add" data-action="addpago" data-idx="${idx}" title="Agregar cuenta de cobro">＋ Agregar</button>
      </div>
    </div>`;
  }).join('');

  const sortOpts = { 'pendientes': 'Faltan por cobrar primero', 'adj-desc': 'Adjudicación: más recientes', 'adj-asc': 'Adjudicación: más antiguas', 'saldo': 'Mayor saldo pendiente' };
  cobrosView.innerHTML = `
    <div class="cobro-toolbar">
      <div class="cobro-filters">${chips}</div>
      <select class="filter-select" id="cobro-sort" aria-label="Ordenar proyectos">
        ${Object.entries(sortOpts).map(([k, l]) => `<option value="${k}" ${cobroSort === k ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div class="cobros-grid">${cards || '<div class="empty-state"><div class="icon">💰</div><p>Ningún proyecto en este estado</p></div>'}</div>`;
}

function updateTabBadge() {
  const pendientes = data.filter(d => d.Estado === 'Adjudicada' && cobroResumen(d).estado !== 'cobrado').length;
  const badge = $('#tab-cobros-badge');
  badge.textContent = pendientes || '';
  badge.style.display = pendientes ? 'inline-flex' : 'none';
}

// ─────────────────────────────────────────────
//  Vista Flujo de caja (entradas = cuentas pagadas; salidas = gastos)
// ─────────────────────────────────────────────
function renderFlujo() {
  // Entradas: cuentas de cobro pagadas con fecha de pago válida
  const pagos = [];
  data.forEach(d => {
    (d.Pagos || []).forEach(p => {
      if (!p.pagada || !parseDate(p.pagada)) return;
      pagos.push({
        proyecto: d.Proyecto,
        cliente: d['Razón social'] || d.Cliente || '',
        concepto: p.concepto,
        fecha: p.pagada,
        facturado: valorPago(p),
        recibido: recibidoPago(p),
        retencion: retencionPago(p)
      });
    });
  });
  // Salidas: gastos con fecha válida
  const salidas = gastosVista().filter(g => parseDate(g.Fecha)).map(g => ({
    fecha: g.Fecha,
    valor: valorGasto(g),
    descripcion: (g._base ? '🔁 ' : '') + (g['Descripción'] || g['Categoría'] || 'Costo'),
    categoria: g['Categoría'] || 'Otros',
    proyecto: g.ProyectoId ? nombreProyecto(g.ProyectoId) : ''
  }));

  if (!pagos.length && !salidas.length) {
    flujoView.innerHTML = `<div class="empty-state"><div class="icon">📈</div><p>Aún no hay cuentas de cobro pagadas ni costos.<br>Cuando registres pagos en Cobros o costos en Costos, verás aquí el flujo de caja mensual.</p></div>`;
    return;
  }

  // Agrupar por mes
  const meses = {};
  const mes = fecha => {
    const f = parseDate(fecha);
    const key = `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}`;
    if (!meses[key]) meses[key] = { recibido: 0, facturado: 0, retencion: 0, gasto: 0, n: 0, nG: 0, items: [], itemsG: [] };
    return meses[key];
  };
  pagos.forEach(p => {
    const m = mes(p.fecha);
    m.recibido += p.recibido;
    m.facturado += p.facturado;
    m.retencion += p.retencion;
    m.n++;
    m.items.push(p);
  });
  salidas.forEach(s => {
    const m = mes(s.fecha);
    m.gasto += s.valor;
    m.nG++;
    m.itemsG.push(s);
  });
  Object.values(meses).forEach(m => { m.neto = m.recibido - m.gasto; });

  const keysAsc = Object.keys(meses).sort();
  const totalRecibido = pagos.reduce((s, p) => s + p.recibido, 0);
  const totalRetencion = pagos.reduce((s, p) => s + p.retencion, 0);
  const totalGasto = salidas.reduce((s, g) => s + g.valor, 0);
  const totalNeto = totalRecibido - totalGasto;
  const promedioNeto = totalNeto / keysAsc.length;

  const labelMes = (key, full = false) => {
    const [y, mo] = key.split('-');
    const idx = parseInt(mo) - 1;
    return full ? `${MESES_FULL[idx]} ${y}` : `${MESES[idx]} ${y.slice(2)}`;
  };

  // KPIs del flujo
  const summary = `
    <div class="flujo-kpis">
      <div class="flujo-kpi"><div class="label">Total Recibido</div><div class="value win">$${formatMoney(totalRecibido)}</div><div class="sub">neto en caja · ${pagos.length} pagos${totalRetencion ? ` · <span class="warn-txt" title="Retenciones descontadas del facturado">ret. $${formatMoneyShort(totalRetencion)}</span>` : ''}</div></div>
      <div class="flujo-kpi"><div class="label">Total Costos</div><div class="value gasto-txt">$${formatMoney(totalGasto)}</div><div class="sub">${salidas.length} costo${salidas.length === 1 ? '' : 's'} registrados</div></div>
      <div class="flujo-kpi"><div class="label">Flujo Neto</div><div class="value ${totalNeto < 0 ? 'neg-txt' : 'win'}">${totalNeto < 0 ? '−' : ''}$${formatMoney(Math.abs(totalNeto))}</div><div class="sub">recibido − costos</div></div>
      <div class="flujo-kpi"><div class="label">Promedio Mensual</div><div class="value">${promedioNeto < 0 ? '−' : ''}$${formatMoney(Math.abs(promedioNeto))}</div><div class="sub">neto en ${keysAsc.length} ${keysAsc.length === 1 ? 'mes' : 'meses'}</div></div>
    </div>`;

  // Barras por mes: entradas (recibido + retención = facturado) junto a los gastos — últimos 12 meses
  const chartKeys = keysAsc.slice(-12);
  const maxBar = Math.max(...chartKeys.map(k => Math.max(meses[k].facturado, meses[k].gasto)), 1);
  const chart = `
    <div class="insight-card flujo-chart-card">
      <h3>Entradas y salidas mensuales</h3>
      <div class="bar-chart flujo-bar-chart">
        ${chartKeys.map(k => {
          const m = meses[k];
          const hFact = (m.facturado / maxBar) * 100;
          const hRet = m.facturado ? (m.retencion / m.facturado) * hFact : 0;
          const hRec = hFact - hRet;
          const hGas = (m.gasto / maxBar) * 100;
          return `<div class="bar-group" title="${labelMes(k, true)}: recibido $${formatMoney(m.recibido)}${m.retencion ? ` · retención $${formatMoney(m.retencion)}` : ''} · costos $${formatMoney(m.gasto)} · neto $${formatMoney(m.neto)}">
            <div class="flujo-bar-val ${m.neto < 0 ? 'neg-txt' : ''}">${m.neto < 0 ? '−' : ''}$${formatMoneyShort(Math.abs(m.neto))}</div>
            <div class="bars flujo-bars">
              <div class="flujo-stack" style="height:${hFact}%">
                ${m.retencion ? `<div class="flujo-seg-ret" style="height:${(hRet / hFact) * 100}%"></div>` : ''}
                ${hFact ? `<div class="flujo-seg-rec" style="height:${(hRec / hFact) * 100}%"></div>` : ''}
              </div>
              ${m.gasto ? `<div class="flujo-gasto" style="height:${hGas}%"></div>` : ''}
            </div>
            <div class="bar-label">${labelMes(k)}</div>
          </div>`;
        }).join('')}
      </div>
      <div class="chart-legend">
        <span><i style="background:var(--adjudicada)"></i>Recibido (neto)</span>
        ${totalRetencion ? '<span><i style="background:var(--seguimiento)"></i>Retención</span>' : ''}
        ${totalGasto ? '<span><i style="background:var(--costo)"></i>Costos</span>' : ''}
      </div>
    </div>`;

  // Gráfico de líneas: flujo neto acumulado en el tiempo
  const lineChart = buildLineChart(chartKeys, meses, labelMes);

  // Detalle por mes (más reciente primero)
  const detalle = keysAsc.slice().reverse().map(k => {
    const m = meses[k];
    const entradas = m.items.map(it => ({ fecha: it.fecha, html: `
      <div class="flujo-row">
        <span class="flujo-fecha">${formatDate(it.fecha)}</span>
        <span class="flujo-proy" title="${esc(it.proyecto)}${it.cliente ? ' · ' + esc(it.cliente) : ''}">${esc(it.proyecto)}${it.concepto ? ` <span class="flujo-concepto">· ${esc(it.concepto)}</span>` : ''}</span>
        <span class="flujo-monto">
          <strong>$${formatMoney(it.recibido)}</strong>
          ${it.retencion ? `<span class="flujo-ret" title="Facturado $${formatMoney(it.facturado)} · retención $${formatMoney(it.retencion)}">ret. $${formatMoneyShort(it.retencion)}</span>` : ''}
        </span>
      </div>` }));
    const salidasMes = m.itemsG.map(s => ({ fecha: s.fecha, html: `
      <div class="flujo-row">
        <span class="flujo-fecha">${formatDate(s.fecha)}</span>
        <span class="flujo-proy" title="${esc(s.descripcion)}">${esc(s.descripcion)} <span class="flujo-concepto">· ${esc(s.categoria)}${s.proyecto ? ' · ' + esc(s.proyecto) : ''}</span></span>
        <span class="flujo-monto"><strong class="gasto-txt">−$${formatMoney(s.valor)}</strong></span>
      </div>` }));
    const filas = [...entradas, ...salidasMes].sort((a, b) => b.fecha.localeCompare(a.fecha)).map(x => x.html).join('');
    const partes = [`${m.n} pago${m.n === 1 ? '' : 's'}`];
    if (m.nG) partes.push(`costos $${formatMoneyShort(m.gasto)}`);
    if (m.retencion) partes.push(`ret. $${formatMoneyShort(m.retencion)}`);
    return `
      <div class="flujo-month">
        <div class="flujo-month-head">
          <h4>${labelMes(k, true)}</h4>
          <div class="flujo-month-tot">
            <strong class="${m.neto < 0 ? 'neg-txt' : ''}">${m.neto < 0 ? '−' : ''}$${formatMoney(Math.abs(m.neto))}</strong>
            <span>${partes.join(' · ')}</span>
          </div>
        </div>
        <div class="flujo-rows">${filas}</div>
      </div>`;
  }).join('');

  flujoView.innerHTML = summary + chart + lineChart + `<div class="flujo-detalle">${detalle}</div>`;
}

// Gráfico de líneas (SVG) del flujo neto acumulado mes a mes (recibido − gastos; puede ser negativo)
function buildLineChart(chartKeys, meses, labelMes) {
  let acc = 0;
  const pts = chartKeys.map(k => { acc += meses[k].neto; return { key: k, acum: acc, mes: meses[k].neto }; });
  const maxV = Math.max(...pts.map(p => p.acum), 0);
  const minV = Math.min(...pts.map(p => p.acum), 0);
  const rango = Math.max(maxV - minV, 1);

  const W = 720, H = 210, padX = 12, padTop = 20, padBottom = 12;
  const innerW = W - padX * 2, innerH = H - padTop - padBottom;
  const baseY = H - padBottom;
  const x = i => pts.length === 1 ? W / 2 : padX + (i * innerW) / (pts.length - 1);
  const y = v => baseY - ((v - minV) / rango) * innerH;
  const ceroY = y(0);

  const coords = pts.map((p, i) => ({ x: x(i), y: y(p.acum), ...p }));
  const linePath = coords.map((c, i) => `${i ? 'L' : 'M'}${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = coords.length
    ? `M${coords[0].x.toFixed(1)} ${ceroY.toFixed(1)} ` + coords.map(c => `L${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ') + ` L${coords[coords.length - 1].x.toFixed(1)} ${ceroY.toFixed(1)} Z`
    : '';
  const sign = v => (v < 0 ? '−$' : '$') + formatMoney(Math.abs(v));

  const dots = coords.map(c =>
    `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5" class="line-dot" vector-effect="non-scaling-stroke">
       <title>${labelMes(c.key, true)}: acumulado ${sign(c.acum)} · mes ${sign(c.mes)}</title>
     </circle>`).join('');

  const labels = chartKeys.map(k => `<span>${labelMes(k)}</span>`).join('');

  return `
    <div class="insight-card flujo-line-card">
      <h3>Flujo neto acumulado <span class="line-total ${acc < 0 ? 'neg-txt' : ''}">${sign(acc)}</span></h3>
      <div class="line-chart-wrap">
        <svg class="line-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">
          <defs>
            <linearGradient id="lineFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#6c5ce7" stop-opacity="0.35"/>
              <stop offset="100%" stop-color="#6c5ce7" stop-opacity="0"/>
            </linearGradient>
          </defs>
          ${minV < 0 ? `<line x1="0" x2="${W}" y1="${ceroY.toFixed(1)}" y2="${ceroY.toFixed(1)}" class="line-cero" vector-effect="non-scaling-stroke"/>` : ''}
          ${areaPath ? `<path d="${areaPath}" fill="url(#lineFill)"/>` : ''}
          <path class="line-path" d="${linePath}" fill="none" stroke-width="2.5"
                stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
          ${dots}
        </svg>
        <div class="line-labels">${labels}</div>
      </div>
    </div>`;
}

// ─────────────────────────────────────────────
//  Vista Gastos (salidas de caja; opcionalmente asignadas a un proyecto)
// ─────────────────────────────────────────────
const CATEGORIAS_GASTO = ['Nómina y honorarios', 'Seguridad social', 'Transporte y viáticos', 'Ensayos y laboratorio',
  'Software y licencias', 'Impuestos', 'Oficina y servicios', 'Marketing y publicidad', 'Otros'];
let gastoEditId = null;   // _id del gasto que se está editando en el formulario
let gastosMes = '';       // filtro de mes 'AAAA-MM' ('' = todos)

function valorGasto(g) { return parseFloat(g.Valor) || 0; }
function mesDe(fecha) { return /^\d{4}-\d{2}/.test(fecha || '') ? fecha.slice(0, 7) : ''; }
function gastosDeProyecto(d) { return d._id ? gastosVista().filter(g => g.ProyectoId === d._id) : []; }

// ── Gastos recurrentes ──
// Un gasto con Recurrente = 'mensual' se guarda una sola vez: su Fecha es el primer mes y se repite el mismo
// día de cada mes hasta 'Hasta' (AAAA-MM, inclusive) o, si no tiene fin, hasta el mes actual.
// Terminarlo (poner Hasta) conserva los meses ya contados; eliminarlo borra también los anteriores.
function esRecurrente(g) { return g.Recurrente === 'mensual'; }
function recurrenteActivo(g) { return esRecurrente(g) && (!g.Hasta || g.Hasta >= hoy().slice(0, 7)); }
function sumarMes(ym, n) {
  let [y, m] = ym.split('-').map(Number);
  m += n;
  y += Math.floor((m - 1) / 12);
  m = (((m - 1) % 12) + 12) % 12 + 1;
  return `${y}-${String(m).padStart(2, '0')}`;
}
function labelYM(ym) { return ym ? `${MESES_FULL[parseInt(ym.slice(5)) - 1]} ${ym.slice(0, 4)}` : ''; }

// Gastos tal como cuentan en cada mes: los recurrentes se expanden en una ocurrencia por mes
function gastosVista() {
  const limite = hoy().slice(0, 7);
  const out = [];
  gastos.forEach(g => {
    if (!esRecurrente(g) || !mesDe(g.Fecha)) { out.push(g); return; }
    const fin = g.Hasta && g.Hasta < limite ? g.Hasta : limite;
    const dia = parseInt(g.Fecha.slice(8, 10)) || 1;
    for (let ym = mesDe(g.Fecha), n = 0; ym <= fin && n < 600; ym = sumarMes(ym, 1), n++) {
      const [y, m] = ym.split('-').map(Number);
      const dd = Math.min(dia, new Date(y, m, 0).getDate());
      out.push({ ...g, Fecha: `${ym}-${String(dd).padStart(2, '0')}`, _base: g._id });
    }
  });
  return out;
}
function nombreProyecto(id) { const d = data.find(x => x._id === id); return d ? d.Proyecto : ''; }
function nuevoIdGasto() { return currentUser ? cloud.newId('gastos') : 'local-' + Math.random().toString(36).slice(2, 10); }

function opcionesProyectoGasto(sel) {
  const activos = data
    .filter(d => d._id && (d.Estado === 'Adjudicada' || d._id === sel))
    .sort((a, b) => String(b['Fecha de envío'] || '').localeCompare(String(a['Fecha de envío'] || '')));
  return `<option value="">General (sin proyecto)</option>` + activos
    .map(d => `<option value="${esc(d._id)}" ${d._id === sel ? 'selected' : ''}>${esc(d.Proyecto)}${d.Cliente ? ' · ' + esc(d.Cliente) : ''}</option>`).join('');
}

let limpiarFormGasto = false; // true tras guardar/cancelar: el formulario vuelve a quedar vacío
const CAMPOS_FORM_GASTO = ['g-fecha', 'g-valor', 'g-categoria', 'g-proyecto', 'g-descripcion', 'g-proveedor', 'g-hasta'];

function renderGastos() {
  // Si llegan datos de la nube mientras se escribe, se conserva lo digitado en el formulario
  const form = $('#gasto-form');
  const borrador = !limpiarFormGasto && form && form.dataset.editId === String(gastoEditId || '')
    ? { ...Object.fromEntries(CAMPOS_FORM_GASTO.map(id => [id, $('#' + id).value])), rec: $('#g-recurrente').checked } : null;
  limpiarFormGasto = false;
  renderGastosHTML();
  $('#gasto-form').dataset.editId = gastoEditId || '';
  if (borrador) {
    CAMPOS_FORM_GASTO.forEach(id => { $('#' + id).value = borrador[id]; });
    $('#g-recurrente').checked = borrador.rec;
  }
  actualizarCamposRecurrente();
}

function actualizarCamposRecurrente() {
  const rec = $('#g-recurrente')?.checked;
  $('#g-hasta-wrap')?.toggleAttribute('hidden', !rec);
  const etiqueta = $('#g-fecha-label');
  if (etiqueta) etiqueta.textContent = rec ? 'Desde (primer cobro)' : 'Fecha';
}

function renderGastosHTML() {
  const g0 = gastoEditId ? gastos.find(g => g._id === gastoEditId) : null;
  if (gastoEditId && !g0) gastoEditId = null;
  const hoyStr = hoy();
  const mesActual = hoyStr.slice(0, 7), anioActual = hoyStr.slice(0, 4);
  const sum = list => list.reduce((s, g) => s + valorGasto(g), 0);
  const vista = gastosVista();
  const delMes = vista.filter(g => mesDe(g.Fecha) === mesActual);
  const delAnio = vista.filter(g => (g.Fecha || '').startsWith(anioActual));
  const asignados = delAnio.filter(g => g.ProyectoId);
  const recMes = delMes.filter(g => g._base);

  const kpis = `
    <div class="flujo-kpis">
      <div class="flujo-kpi"><div class="label">Costos este mes</div><div class="value gasto-txt">$${formatMoney(sum(delMes))}</div><div class="sub">${delMes.length} registro${delMes.length === 1 ? '' : 's'} · ${MESES_FULL[parseInt(mesActual.slice(5)) - 1]}${recMes.length ? ` · 🔁 $${formatMoneyShort(sum(recMes))} recurrentes` : ''}</div></div>
      <div class="flujo-kpi"><div class="label">Costos ${anioActual}</div><div class="value gasto-txt">$${formatMoney(sum(delAnio))}</div><div class="sub">${delAnio.length} registro${delAnio.length === 1 ? '' : 's'}</div></div>
      <div class="flujo-kpi"><div class="label">Asignados a proyectos</div><div class="value">$${formatMoney(sum(asignados))}</div><div class="sub">${anioActual} · el resto son costos generales</div></div>
      <div class="flujo-kpi"><div class="label">Generales</div><div class="value">$${formatMoney(sum(delAnio) - sum(asignados))}</div><div class="sub">${anioActual} · sin proyecto</div></div>
    </div>`;

  const v = (k, def = '') => esc(g0 ? (g0[k] ?? def) : def);
  const form = `
    <div class="insight-card gasto-form" id="gasto-form">
      <h3>${g0 ? 'Editar costo' : 'Registrar costo'}</h3>
      <div class="gasto-grid">
        <label><span id="g-fecha-label">Fecha</span><input type="date" id="g-fecha" value="${v('Fecha', hoyStr)}"></label>
        <label>Valor<input type="number" id="g-valor" placeholder="0" value="${v('Valor')}"></label>
        <label>Categoría<select id="g-categoria">${CATEGORIAS_GASTO.map(c => `<option ${(g0 ? g0['Categoría'] : '') === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Proyecto<select id="g-proyecto">${opcionesProyectoGasto(g0?.ProyectoId || '')}</select></label>
        <label class="gasto-desc">Descripción<input type="text" id="g-descripcion" placeholder="Ej. Ensayo de esclerometría, transporte a Cali…" value="${v('Descripción')}"></label>
        <label>Proveedor<input type="text" id="g-proveedor" placeholder="Opcional" value="${v('Proveedor')}"></label>
        <label class="gasto-check"><input type="checkbox" id="g-recurrente" ${g0 && esRecurrente(g0) ? 'checked' : ''}> 🔁 Se repite cada mes</label>
        <label id="g-hasta-wrap" hidden>Hasta (opcional, inclusive)<input type="month" id="g-hasta" value="${v('Hasta')}"></label>
      </div>
      ${g0 && esRecurrente(g0) ? `<p class="gasto-nota">Se cuenta cada mes desde ${labelYM(mesDe(g0.Fecha))}${g0.Hasta ? ` hasta ${labelYM(g0.Hasta)}` : ', sin fecha de fin'}. Al terminarlo se conservan los meses ya contados.</p>` : ''}
      <div class="gasto-actions">
        ${g0 ? '<button class="btn btn-secondary" data-gasto="cancelar">Cancelar</button><button class="btn btn-danger" data-gasto="eliminar">Eliminar</button>' : ''}
        ${g0 && recurrenteActivo(g0) ? '<button class="btn btn-secondary" data-gasto="terminar" title="Deja de repetirse desde el próximo mes">⏹ Terminar este mes</button>' : ''}
        <button class="btn btn-primary" data-gasto="guardar">${g0 ? 'Guardar cambios' : '＋ Agregar costo'}</button>
      </div>
    </div>`;

  // Por categoría (año en curso)
  const porCat = {};
  delAnio.forEach(g => { const c = g['Categoría'] || 'Otros'; porCat[c] = (porCat[c] || 0) + valorGasto(g); });
  const cats = Object.entries(porCat).sort((a, b) => b[1] - a[1]);
  const maxCat = Math.max(...cats.map(c => c[1]), 1);
  const categorias = `
    <div class="insight-card">
      <h3>Por categoría · ${anioActual}</h3>
      ${cats.length ? cats.map(([c, val]) => `
        <div class="gasto-cat">
          <span class="gasto-cat-nombre">${esc(c)}</span>
          <span class="gasto-cat-barra"><i style="width:${(val / maxCat) * 100}%"></i></span>
          <span class="gasto-cat-valor">$${formatMoneyShort(val)}</span>
        </div>`).join('') : '<p class="gasto-vacio">Aún no hay costos este año.</p>'}
    </div>`;

  // Gastos recurrentes: activos primero
  const recurrentes = gastos.filter(esRecurrente)
    .sort((a, b) => (recurrenteActivo(b) - recurrenteActivo(a)) || valorGasto(b) - valorGasto(a));
  const totalRecActivo = sum(recurrentes.filter(recurrenteActivo));
  const tarjetaRec = recurrentes.length ? `
    <div class="insight-card gastos-rec">
      <h3>🔁 Recurrentes <span class="card-hint">$${formatMoney(totalRecActivo)} / mes activos</span></h3>
      ${recurrentes.map(g => `
        <div class="gasto-rec-row ${recurrenteActivo(g) ? '' : 'terminado'} ${g._id === gastoEditId ? 'editando' : ''}" data-gasto-id="${esc(g._id)}" title="Clic para editar">
          <span class="gasto-rec-nombre">${esc(g['Descripción'] || g['Categoría'] || 'Costo')}</span>
          <span class="gasto-rec-desde">${recurrenteActivo(g) ? `desde ${labelYM(mesDe(g.Fecha))}${g.Hasta ? ` · hasta ${labelYM(g.Hasta)}` : ''}` : `terminado en ${labelYM(g.Hasta)}`}</span>
          <strong class="gasto-txt">$${formatMoney(valorGasto(g))}</strong>
        </div>`).join('')}
    </div>` : '';

  // Listado por mes (más reciente primero)
  const meses = [...new Set(vista.map(g => mesDe(g.Fecha)).filter(Boolean))].sort().reverse();
  if (gastosMes && !meses.includes(gastosMes)) gastosMes = '';
  const labelMes = labelYM;
  const visibles = meses.filter(k => !gastosMes || k === gastosMes);
  const listado = visibles.map(k => {
    const items = vista.filter(g => mesDe(g.Fecha) === k).sort((a, b) => (b.Fecha || '').localeCompare(a.Fecha || ''));
    return `
      <div class="flujo-month">
        <div class="flujo-month-head">
          <h4>${labelMes(k)}</h4>
          <div class="flujo-month-tot"><strong class="gasto-txt">$${formatMoney(sum(items))}</strong><span>${items.length} costo${items.length === 1 ? '' : 's'}</span></div>
        </div>
        <div class="flujo-rows">${items.map(g => `
          <div class="flujo-row gasto-row ${g._id === gastoEditId ? 'editando' : ''}" data-gasto-id="${esc(g._id)}" title="${g._base ? 'Costo recurrente: clic para editar o terminar' : 'Clic para editar'}">
            <span class="flujo-fecha">${formatDate(g.Fecha)}</span>
            <span class="flujo-proy">${g._base ? '<span class="rec-badge" title="Se repite cada mes">🔁</span> ' : ''}${esc(g['Descripción'] || g['Categoría'] || 'Costo')}
              <span class="flujo-concepto">· ${esc(g['Categoría'] || 'Otros')}${g.ProyectoId ? ` · ${esc(nombreProyecto(g.ProyectoId) || 'proyecto eliminado')}` : ''}${g.Proveedor ? ` · ${esc(g.Proveedor)}` : ''}</span></span>
            <span class="flujo-monto"><strong class="gasto-txt">−$${formatMoney(valorGasto(g))}</strong></span>
          </div>`).join('')}
        </div>
      </div>`;
  }).join('');

  const toolbar = `
    <div class="cobro-toolbar">
      <select class="filter-select" id="gastos-mes" aria-label="Filtrar por mes">
        <option value="">Todos los meses</option>
        ${meses.map(k => `<option value="${k}" ${k === gastosMes ? 'selected' : ''}>${labelMes(k)}</option>`).join('')}
      </select>
      <button class="btn btn-secondary" data-gasto="exportar" title="Descargar los costos en CSV">⬇ Exportar costos</button>
    </div>`;

  gastosView.innerHTML = kpis + `<div class="gastos-top">${form}<div class="gastos-lado">${categorias}${tarjetaRec}</div></div>` + toolbar
    + `<div class="flujo-detalle">${listado || '<div class="empty-state"><div class="icon">🧾</div><p>Aún no hay costos registrados.</p></div>'}</div>`;
}

function guardarGasto() {
  const valorG = numStr($('#g-valor').value);
  const fecha = $('#g-fecha').value;
  if (!parseFloat(valorG)) { toast('Indica el valor del costo', true); $('#g-valor').focus(); return; }
  if (!isoDate(fecha)) { toast('Indica la fecha del costo', true); $('#g-fecha').focus(); return; }
  const rec = $('#g-recurrente').checked;
  const hasta = rec ? $('#g-hasta').value : '';
  if (hasta && hasta < mesDe(fecha)) { toast('"Hasta" no puede ser antes del primer mes', true); $('#g-hasta').focus(); return; }
  const campos = {
    Fecha: fecha,
    Valor: valorG,
    'Categoría': $('#g-categoria').value,
    'Descripción': $('#g-descripcion').value.trim(),
    Proveedor: $('#g-proveedor').value.trim(),
    ProyectoId: $('#g-proyecto').value,
    Recurrente: rec ? 'mensual' : '',
    Hasta: hasta
  };
  const i = gastoEditId ? gastos.findIndex(g => g._id === gastoEditId) : -1;
  if (i >= 0) { gastos[i] = { ...gastos[i], ...campos }; toast('Costo actualizado'); }
  else { gastos.push({ _id: nuevoIdGasto(), ...campos }); toast('Costo registrado'); }
  gastoEditId = null;
  limpiarFormGasto = true;
  saveGastos();
  render();
}

// Deja de repetir un gasto recurrente: el mes actual es el último que cuenta
function terminarGasto() {
  const g = gastos.find(x => x._id === gastoEditId);
  if (!g || !esRecurrente(g)) return;
  g.Hasta = hoy().slice(0, 7) < mesDe(g.Fecha) ? mesDe(g.Fecha) : hoy().slice(0, 7);
  gastoEditId = null;
  limpiarFormGasto = true;
  saveGastos();
  render();
  toast(`Recurrente terminado: último mes ${labelYM(g.Hasta)}`);
}

function eliminarGasto() {
  const g = gastos.find(x => x._id === gastoEditId);
  const msg = g && esRecurrente(g)
    ? 'Este costo se repite cada mes. Eliminarlo también lo quita de los meses anteriores.\n\nSi solo quieres que deje de repetirse, usa "Terminar este mes".\n\n¿Eliminarlo de todas formas?'
    : '¿Eliminar este costo?';
  if (!gastoEditId || !confirm(msg)) return;
  gastos = gastos.filter(g => g._id !== gastoEditId);
  gastoEditId = null;
  limpiarFormGasto = true;
  saveGastos();
  render();
  toast('Costo eliminado');
}

function exportGastosCSV() {
  if (!gastos.length) { toast('No hay costos para exportar', true); return; }
  // Una fila por gasto y mes (los recurrentes salen en cada mes que cuentan)
  const cols = ['Fecha', 'Valor', 'Categoría', 'Descripción', 'Proveedor', 'Proyecto', 'Recurrente', 'Clave'];
  const lines = [cols.map(csvField).join(',')];
  gastosVista().sort((a, b) => (a.Fecha || '').localeCompare(b.Fecha || '')).forEach(g => {
    lines.push(cols.map(c => csvField(c === 'Proyecto' ? nombreProyecto(g.ProyectoId) : c === 'Recurrente' ? (g._base ? 'sí' : '') : g[c])).join(','));
  });
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `gastos_${hoy()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast('Costos exportados');
}

function bindGastos() {
  gastosView.addEventListener('click', e => {
    const accion = e.target.closest('[data-gasto]')?.dataset.gasto;
    if (accion === 'guardar') return guardarGasto();
    if (accion === 'eliminar') return eliminarGasto();
    if (accion === 'terminar') return terminarGasto();
    if (accion === 'cancelar') { gastoEditId = null; limpiarFormGasto = true; return renderGastos(); }
    if (accion === 'exportar') return exportGastosCSV();
    const row = e.target.closest('[data-gasto-id]');
    if (row) {
      gastoEditId = row.dataset.gastoId;
      limpiarFormGasto = true;
      renderGastos();
      $('#gasto-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  gastosView.addEventListener('change', e => {
    if (e.target.id === 'gastos-mes') { gastosMes = e.target.value; renderGastos(); }
    if (e.target.id === 'g-recurrente') actualizarCamposRecurrente();
  });
  gastosView.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.closest('#gasto-form') && e.target.tagName === 'INPUT') guardarGasto();
  });
}

// ── Cambio de vista ──
function switchView(v) {
  view = v;
  document.querySelectorAll('.view-tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  const cotiz = ['funnel-section', 'insights-grid', 'filter-bar', 'results-bar', 'table-container', 'mobile-cards'];
  cotiz.forEach(id => document.getElementById(id).classList.toggle('view-hidden', v !== 'cotizaciones'));
  cobrosView.classList.toggle('view-hidden', v !== 'cobros');
  gastosView.classList.toggle('view-hidden', v !== 'gastos');
  flujoView.classList.toggle('view-hidden', v !== 'flujo');
}

// ── Populate filter dropdowns ──
function populateFilterOptions() {
  const fuentes = [...new Set(data.map(d => d.Fuente).filter(Boolean))].sort();
  const tipos = [...new Set(data.map(d => d.Tipo).filter(Boolean))].sort();

  const selFuente = $('#filter-fuente');
  const selTipo = $('#filter-tipo');
  const curFuente = selFuente.value;
  const curTipo = selTipo.value;

  selFuente.innerHTML = '<option value="">Todas las fuentes</option>' + fuentes.map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
  selTipo.innerHTML = '<option value="">Todos los tipos</option>' + tipos.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');

  selFuente.value = curFuente;
  selTipo.value = curTipo;
}

// ─────────────────────────────────────────────
//  Events
// ─────────────────────────────────────────────
function bindEvents() {
  $('#btn-theme').addEventListener('click', toggleTheme);
  $('#btn-new').addEventListener('click', () => openModal());
  $('#btn-export').addEventListener('click', exportCSV);
  $('#btn-import').addEventListener('click', openImport);
  $('#file-import').addEventListener('change', importFiles);
  $('#import-body').addEventListener('click', e => {
    const accion = e.target.closest('[data-import]')?.dataset.import;
    if (accion === 'archivos') $('#file-import').click();
    if (accion === 'revisar') revisarTextoPegado();
  });
  $('#import-apply').addEventListener('click', applyImport);
  ['#import-close', '#import-cancel'].forEach(s => $(s).addEventListener('click', closeImport));

  // Toggle insights
  $('#btn-insights').addEventListener('click', () => {
    const grid = $('#insights-grid');
    grid.classList.toggle('collapsed');
    $('#btn-insights').classList.toggle('active', !grid.classList.contains('collapsed'));
  });

  // Tabs
  bindGastos();
  document.querySelectorAll('.view-tab').forEach(tab => {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  });

  // Modal
  $('#modal-close').addEventListener('click', closeModal);
  $('#btn-cancel').addEventListener('click', closeModal);
  modalOverlay.addEventListener('click', e => { if (e.target === modalOverlay) closeModal(); });
  $('#btn-save').addEventListener('click', saveEntry);
  $('#btn-delete').addEventListener('click', deleteEntry);

  // Enter = guardar (excepto en textarea)
  modalOverlay.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); saveEntry(); }
  });

  // Hitos en el modal
  $('#btn-add-pago').addEventListener('click', () => {
    modalPagos.push({ concepto: '', valor: '', remitida: '', pagada: '', recibido: '' });
    renderModalPagos();
    const rows = document.querySelectorAll('#pagos-list .pago-row');
    const last = rows[rows.length - 1];
    if (last) last.querySelector('.p-concepto').focus();
  });

  $('#pagos-list').addEventListener('input', e => {
    const row = e.target.closest('.pago-row');
    if (!row) return;
    const i = parseInt(row.dataset.pidx);
    const map = { 'p-concepto': 'concepto', 'p-valor': 'valor', 'p-remitida': 'remitida', 'p-pagada': 'pagada', 'p-recibido': 'recibido' };
    for (const cls in map) {
      if (e.target.classList.contains(cls)) { modalPagos[i][map[cls]] = e.target.value; break; }
    }
    // actualizar chip de estado del hito en vivo
    const chip = row.querySelector('.hito-chip');
    if (chip) {
      const est = pagoEstado(modalPagos[i]);
      chip.className = 'hito-chip ' + est;
      chip.textContent = { pendiente: 'Por remitir', remitida: 'Remitida', pagada: '✓ Pagada' }[est];
    }
    updatePagosSummary();
  });

  $('#pagos-list').addEventListener('click', e => {
    const del = e.target.closest('.p-del');
    if (!del) return;
    const row = del.closest('.pago-row');
    modalPagos.splice(parseInt(row.dataset.pidx), 1);
    renderModalPagos();
  });

  $('#f-valor').addEventListener('input', updatePagosSummary);
  // Al adjudicar desde el formulario se propone la fecha de hoy (editable)
  $('#f-estado').addEventListener('change', e => {
    if (e.target.value === 'Adjudicada' && !$('#f-adjudicacion').value) $('#f-adjudicacion').value = hoy();
  });

  cobrosView.addEventListener('change', e => {
    if (e.target.id === 'cobro-sort') { cobroSort = e.target.value; renderCobros(); }
  });

  // Filters
  $('#search-input').addEventListener('input', renderList);
  $('#filter-estado').addEventListener('change', () => { renderFunnel(); renderList(); });
  $('#filter-fuente').addEventListener('change', renderList);
  $('#filter-tipo').addEventListener('change', renderList);
  $('#btn-clear-filters').addEventListener('click', clearFilters);

  // KPI / banner
  // Evolución mensual: clic amplía la tarjeta a todo el ancho y muestra todos los meses
  $('#card-monthly').addEventListener('click', () => {
    monthlyExpanded = !monthlyExpanded;
    $('#card-monthly').classList.toggle('expanded', monthlyExpanded);
    renderChartMonthly();
  });

  statsGrid.addEventListener('click', e => {
    const kpi = e.target.closest('[data-kpi]');
    if (kpi) { switchView('cotizaciones'); toggleKpiFilter(kpi.dataset.kpi); return; }
    if (e.target.closest('[data-action="cobros"]')) switchView('cobros');
  });
  $('#alert-banner').addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    if (action === 'followup') {
      switchView('cotizaciones');
      kpiFilter = 'followup';
      renderStats(); renderList(); scrollToTable();
    } else if (action === 'pordefinir') {
      switchView('cotizaciones');
      kpiFilter = '';
      $('#filter-estado').value = 'Por definir';
      renderStats(); renderFunnel(); renderList(); scrollToTable();
    } else if (action === 'cobros-vencidos') {
      cobroFilter = 'en-cobro'; renderCobros(); switchView('cobros');
    } else if (action === 'cobros-sincuenta') {
      cobroFilter = 'sin-cuentas'; renderCobros(); switchView('cobros');
    }
  });

  // Vista cobros: chips + acciones de hitos
  cobrosView.addEventListener('click', e => {
    const chip = e.target.closest('.chip[data-cfilter]');
    if (chip) { cobroFilter = chip.dataset.cfilter; renderCobros(); return; }

    const btn = e.target.closest('[data-action]');
    if (btn) {
      const idx = parseInt(btn.dataset.idx);
      const action = btn.dataset.action;
      if (action === 'addpago') {
        const card = btn.closest('.cobro-card');
        const concepto = card.querySelector('.add-concepto').value.trim();
        const vlr = card.querySelector('.add-valor').value;
        if (!concepto && !vlr) { toast('Indica concepto o valor de la cuenta', true); return; }
        data[idx].Pagos.push({ concepto, valor: vlr, remitida: '', pagada: '', recibido: '' });
        saveData(); render();
        toast('Cuenta de cobro agregada');
      } else if (action === 'remitir') {
        data[idx].Pagos[parseInt(btn.dataset.pidx)].remitida = hoy();
        saveData(); render();
        toast('Cuenta marcada como remitida hoy');
      } else if (action === 'pagar') {
        payingPago = `${idx}:${btn.dataset.pidx}`;
        renderCobros();
        const input = cobrosView.querySelector('.pay-recibido');
        if (input) { input.focus(); input.select(); }
      } else if (action === 'confirmar-pago') {
        const pago = data[idx].Pagos[parseInt(btn.dataset.pidx)];
        const input = btn.closest('.pay-confirm').querySelector('.pay-recibido');
        pago.pagada = hoy();
        pago.recibido = input.value;
        payingPago = null;
        saveData(); render();
        const ret = retencionPago(pago);
        toast(ret ? `💰 Pago registrado · retención de $${formatMoney(ret)}` : '💰 Pago registrado');
      } else if (action === 'cancelar-pago') {
        payingPago = null;
        renderCobros();
      } else if (action === 'delpago') {
        if (confirm('¿Eliminar esta cuenta de cobro?')) {
          data[idx].Pagos.splice(parseInt(btn.dataset.pidx), 1);
          saveData(); render();
          toast('Cuenta eliminada');
        }
      }
      return;
    }

    const head = e.target.closest('.cobro-head');
    if (head) openModal(parseInt(head.dataset.idx));
  });

  // Enter en el alta rápida de hitos = agregar; Enter en valor recibido = confirmar pago
  cobrosView.addEventListener('keydown', e => {
    if (e.key === 'Escape' && payingPago) { payingPago = null; renderCobros(); return; }
    if (e.key !== 'Enter') return;
    if (e.target.classList.contains('add-concepto') || e.target.classList.contains('add-valor')) {
      e.preventDefault();
      const btn = e.target.closest('.hito-add').querySelector('[data-action="addpago"]');
      if (btn) btn.click();
    } else if (e.target.classList.contains('pay-recibido')) {
      e.preventDefault();
      const btn = e.target.closest('.pay-confirm').querySelector('[data-action="confirmar-pago"]');
      if (btn) btn.click();
    }
  });

  // Funnel → filtrar por estado
  funnelBar.addEventListener('click', e => {
    const seg = e.target.closest('.funnel-segment');
    if (!seg) return;
    const sel = $('#filter-estado');
    sel.value = sel.value === seg.dataset.estado ? '' : seg.dataset.estado;
    renderFunnel();
    renderList();
  });

  // Sort
  document.querySelectorAll('.data-table thead th[data-col]').forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.col;
      if (sortCol === col) sortAsc = !sortAsc; else { sortCol = col; sortAsc = true; }
      renderList();
    });
  });

  // Row click → edit
  tableBody.addEventListener('click', e => {
    const btn = e.target.closest('.btn-status');
    if (btn) { showContextMenu(e, parseInt(btn.dataset.idx)); return; }
    const tr = e.target.closest('tr[data-idx]');
    if (tr) openModal(parseInt(tr.dataset.idx));
  });

  mobileCards.addEventListener('click', e => {
    const card = e.target.closest('.mobile-card');
    if (card) openModal(parseInt(card.dataset.idx));
  });

  // Context menu
  contextMenu.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      if (contextIdx >= 0 && contextIdx < data.length) {
        data[contextIdx].Estado = btn.dataset.status;
        // al cambiar estado registramos contacto de hoy
        data[contextIdx]['Fecha de último seguimiento'] = hoy();
        if (btn.dataset.status === 'Adjudicada' && !data[contextIdx][F_ADJ]) data[contextIdx][F_ADJ] = hoy();
        saveData(); render();
        toast(`Estado actualizado a "${btn.dataset.status}"`);
      }
      hideContextMenu();
    });
  });

  document.addEventListener('click', e => {
    if (!contextMenu.contains(e.target)) hideContextMenu();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeModal(); hideContextMenu(); }
  });
}

// Clic en una tarjeta KPI: activa su filtro (o lo quita si ya estaba activo)
function toggleKpiFilter(key) {
  kpiFilter = kpiFilter === key ? '' : key;
  renderStats();
  renderList();
  if (kpiFilter) scrollToTable();
}

function clearFilters() {
  kpiFilter = '';
  $('#search-input').value = '';
  $('#filter-estado').value = '';
  $('#filter-fuente').value = '';
  $('#filter-tipo').value = '';
  renderStats();
  renderFunnel();
  renderList();
}

function scrollToTable() {
  $('#filter-bar').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ─────────────────────────────────────────────
//  Modal
// ─────────────────────────────────────────────
function openModal(idx = -1) {
  const isEdit = idx >= 0;
  $('#modal-title').textContent = isEdit ? 'Editar Cotización' : 'Nueva Cotización';
  $('#edit-index').value = idx;
  $('#btn-delete').style.display = isEdit ? 'inline-flex' : 'none';

  if (isEdit) {
    const d = data[idx];
    $('#f-fuente').value = d.Fuente || '';
    $('#f-tipo').value = d.Tipo || '';
    $('#f-proyecto').value = d.Proyecto || '';
    $('#f-cliente').value = d.Cliente || '';
    $('#f-razon').value = d['Razón social'] || '';
    $('#f-fecha').value = d['Fecha de envío'] || '';
    $('#f-seguimiento').value = d['Fecha de último seguimiento'] || '';
    $('#f-estado').value = d.Estado || 'Por definir';
    $('#f-adjudicacion').value = d[F_ADJ] || '';
    $('#f-valor').value = d.Valor || '';
    $('#f-metraje').value = d.Metraje || '';
    $('#f-obs').value = d['Observación'] || '';
    modalPagos = JSON.parse(JSON.stringify(d.Pagos || []));
  } else {
    ['f-proyecto', 'f-cliente', 'f-razon', 'f-valor', 'f-metraje', 'f-obs'].forEach(id => $(`#${id}`).value = '');
    $('#f-fuente').value = 'Referido';
    $('#f-tipo').value = 'Peritaje Estructural';
    $('#f-estado').value = 'Por definir';
    $('#f-adjudicacion').value = '';
    $('#f-fecha').value = hoy();
    $('#f-seguimiento').value = '';
    modalPagos = [];
  }

  renderModalPagos();
  modalOverlay.classList.add('active');
  setTimeout(() => $('#f-proyecto').focus(), 100);
}

function closeModal() { modalOverlay.classList.remove('active'); }

// ── Hitos dentro del modal ──
function renderModalPagos() {
  const list = $('#pagos-list');
  if (!modalPagos.length) {
    list.innerHTML = '<div class="pagos-empty">Sin cuentas de cobro. Agrega hitos de pago (anticipo, entregas, saldo…)</div>';
  } else {
    list.innerHTML = modalPagos.map((p, i) => `
      <div class="pago-row" data-pidx="${i}">
        <div class="pago-main">
          <input type="text" class="p-concepto" placeholder="Concepto (ej. Anticipo 50%)" value="${esc(p.concepto)}">
          <input type="number" class="p-valor" placeholder="Valor $" value="${esc(p.valor)}">
          <button type="button" class="btn-mini del p-del" title="Eliminar cuenta">✕</button>
        </div>
        <div class="pago-dates">
          <label>Remitida <input type="date" class="p-remitida" value="${esc(p.remitida)}"></label>
          <label>Pagada <input type="date" class="p-pagada" value="${esc(p.pagada)}"></label>
          <label>Recibido $ <input type="number" class="p-recibido" value="${esc(p.recibido)}" placeholder="= valor" title="Valor que llegó realmente (si hubo retenciones). Vacío = valor completo"></label>
          <span class="hito-chip ${pagoEstado(p)}">${{ pendiente: 'Por remitir', remitida: 'Remitida', pagada: '✓ Pagada' }[pagoEstado(p)]}</span>
        </div>
      </div>`).join('');
  }
  updatePagosSummary();
}

function updatePagosSummary() {
  const summary = $('#pagos-summary');
  if (!modalPagos.length) { summary.textContent = ''; return; }
  const totalHitos = modalPagos.reduce((s, p) => s + valorPago(p), 0);
  const valorProy = parseFloat($('#f-valor').value) || 0;
  const cobrado = modalPagos.filter(p => p.pagada).reduce((s, p) => s + valorPago(p), 0);
  const retenciones = modalPagos.reduce((s, p) => s + retencionPago(p), 0);
  let txt = `Total en cuentas: $${formatMoney(totalHitos)}`;
  if (valorProy) {
    const diff = valorProy - totalHitos;
    txt += diff === 0 ? ' · cubre el valor del proyecto ✓'
      : diff > 0 ? ` · faltan $${formatMoney(diff)} por asignar`
      : ` · excede el valor del proyecto en $${formatMoney(-diff)}`;
  }
  if (cobrado) txt += ` · cobrado $${formatMoney(cobrado)}`;
  if (retenciones) txt += ` · retenciones $${formatMoney(retenciones)} (neto $${formatMoney(cobrado - retenciones)})`;
  summary.textContent = txt;
}

// ── Save ──
function saveEntry() {
  const proyecto = $('#f-proyecto').value.trim();
  if (!proyecto) { toast('El nombre del proyecto es obligatorio', true); $('#f-proyecto').focus(); return; }

  const idx = parseInt($('#edit-index').value);
  // Se parte del registro existente para conservar su _id y los campos que el formulario no muestra
  const entry = {
    ...(idx >= 0 ? data[idx] : {}),
    Fuente: $('#f-fuente').value,
    Proyecto: proyecto,
    Tipo: $('#f-tipo').value,
    Cliente: $('#f-cliente').value.trim(),
    'Razón social': $('#f-razon').value.trim(),
    'Fecha de envío': $('#f-fecha').value,
    Valor: $('#f-valor').value,
    Metraje: $('#f-metraje').value,
    'Observación': $('#f-obs').value.trim(),
    Estado: $('#f-estado').value,
    'Fecha de último seguimiento': $('#f-seguimiento').value,
    [F_ADJ]: $('#f-adjudicacion').value,
    Pagos: modalPagos.filter(p => (p.concepto || '').trim() || valorPago(p))
  };

  if (idx >= 0) {
    data[idx] = entry;
    toast('Cotización actualizada');
  } else {
    data.push(entry);
    toast('Cotización creada');
  }

  saveData();
  render();
  closeModal();
}

// ── Delete ──
function deleteEntry() {
  const idx = parseInt($('#edit-index').value);
  if (idx >= 0 && confirm('¿Eliminar esta cotización?')) {
    data.splice(idx, 1);
    saveData();
    render();
    closeModal();
    toast('Cotización eliminada');
  }
}

// ── Context Menu ──
function showContextMenu(event, idx) {
  event.stopPropagation();
  contextIdx = idx;
  const x = Math.min(event.clientX, window.innerWidth - 200);
  const y = Math.min(event.clientY, window.innerHeight - 250);
  contextMenu.style.left = x + 'px';
  contextMenu.style.top = y + 'px';
  contextMenu.classList.add('visible');
}

function hideContextMenu() { contextMenu.classList.remove('visible'); contextIdx = -1; }

// ── Export CSV ──
function exportCSV() {
  const csv = toCSV();
  if (!csv) { toast('No hay datos para exportar', true); return; }
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cotizaciones_${hoy()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast('CSV exportado');
}

// ── Import CSV ── el archivo reemplaza los datos de la cuenta; las filas con ID actualizan su registro
function importCSV(file) {
  const reader = new FileReader();
  reader.onload = (ev) => {
    const imported = parseCSV(ev.target.result);
    if (!imported.length) { toast('No se encontraron datos en el archivo', true); return; }
    // Una fila duplicada (mismo ID) se trata como registro nuevo
    const ids = new Set();
    imported.forEach(d => { if (ids.has(d._id)) delete d._id; else if (d._id) ids.add(d._id); });
    const updated = data.filter(d => ids.has(d._id)).length;
    const removed = data.length - updated;
    const created = imported.length - updated;
    const msg = `Importar ${file.name}:\n\n` +
      `• ${updated} cotizaciones se actualizan\n• ${created} se crean\n• ${removed} que no están en el archivo se eliminan\n\n` +
      '¿Continuar?';
    if (data.length && !confirm(msg)) return;
    data = imported;
    normalizeData();
    saveData();
    render();
    toast(`${imported.length} cotizaciones importadas`);
  };
  reader.readAsText(file, 'UTF-8');
}

// ── Importar ── la ventana ofrece elegir archivos o pegar registros JSON.
//    Un CSV reemplaza los datos; uno o varios .json (o texto pegado) son registros sueltos.
function openImport() {
  importPlan = [];
  $('#import-body').innerHTML = `
    <div class="import-inicio">
      <button class="btn btn-secondary" data-import="archivos">📁 Elegir archivos (.csv o .json)</button>
      <label for="import-texto">o pega aquí uno o varios registros JSON</label>
      <textarea id="import-texto" rows="7" spellcheck="false" placeholder='{ "registro": "cotizacion", "clave": "...", "Proyecto": "...", ... }'></textarea>
      <button class="btn btn-primary" data-import="revisar">Revisar</button>
    </div>`;
  $('#import-apply').style.display = 'none';
  $('#import-overlay').classList.add('active');
}

async function importFiles(e) {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const csvs = files.filter(f => /\.csv$/i.test(f.name));
  if (csvs.length) {
    if (files.length > 1) { toast('Importa el CSV solo, sin otros archivos', true); return; }
    closeImport();
    importCSV(csvs[0]);
    return;
  }
  const textos = [];
  for (const f of files) textos.push({ nombre: f.name, texto: await f.text() });
  importRegistros(textos);
}

function revisarTextoPegado() {
  const texto = $('#import-texto').value.trim();
  if (!texto) { toast('Pega al menos un registro', true); return; }
  importRegistros([{ nombre: 'Texto pegado', texto }]);
}

// ─────────────────────────────────────────────
//  Registros JSON (crear_cotizacion_pdf los deja junto a cada documento, o Claude los pega aquí)
//    { registro: 'cotizacion', clave, Proyecto, Cliente, Valor, Pagos: [{concepto, valor}], ... }
//    { registro: 'cuenta_de_cobro', clave_cotizacion, concepto, valor, remitida, pagada?, recibido? }
//    { registro: 'gasto', fecha, valor, categoria, descripcion, proveedor?, clave_cotizacion?, clave? }
//  Una cotización se identifica por su Clave: reimportarla actualiza el mismo registro.
//  Un gasto con clave (ej. número de factura) también se actualiza en lugar de duplicarse.
// ─────────────────────────────────────────────
let importPlan = [];

const normTxt = s => String(s || '').trim().toLowerCase();
const numStr = v => (v === undefined || v === null || v === '') ? '' : String(v).replace(/[^\d.-]/g, '');
const isoDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';

// Acepta un objeto, un arreglo, o varios objetos JSON seguidos (uno por línea o pegados)
function parseRegistros(texto) {
  try {
    const p = JSON.parse(texto);
    return Array.isArray(p) ? p : [p];
  } catch (e) {
    const out = [];
    let depth = 0, start = -1, inStr = false, escp = false;
    for (let i = 0; i < texto.length; i++) {
      const c = texto[i];
      if (inStr) { if (escp) escp = false; else if (c === '\\') escp = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') { if (depth++ === 0) start = i; }
      else if (c === '}' && --depth === 0) out.push(JSON.parse(texto.slice(start, i + 1)));
    }
    if (!out.length) throw e;
    return out;
  }
}

function importRegistros(textos) {
  const items = [];
  textos.forEach(({ nombre, texto }) => {
    try {
      parseRegistros(texto).forEach(r => items.push({ file: nombre, r }));
    } catch (err) {
      items.push({ file: nombre, error: 'No es un JSON válido' });
    }
  });

  const clavesLote = new Map(); // clave → item de cotización en este mismo lote
  items.forEach(it => {
    if (it.error) return;
    const r = it.r;
    if (!r || typeof r !== 'object') { it.error = 'Registro vacío'; return; }
    if (r.registro === 'cotizacion') {
      if (!r.clave || !String(r.Proyecto || '').trim()) { it.error = 'Faltan la clave o el proyecto'; return; }
      it.kind = 'cot';
      it.idx = data.findIndex(d => d.Clave === r.clave);
      clavesLote.set(r.clave, it);
    } else if (r.registro === 'cuenta_de_cobro') {
      if (!numStr(r.valor)) { it.error = 'La cuenta de cobro no tiene valor'; return; }
      it.kind = 'cc';
    } else if (r.registro === 'gasto' || r.registro === 'costo') {
      if (!numStr(r.valor) || !isoDate(r.fecha)) { it.error = 'El costo necesita valor y fecha (AAAA-MM-DD)'; return; }
      it.kind = 'gasto';
      it.gIdx = r.clave ? gastos.findIndex(g => g.Clave === r.clave) : -1;
    } else {
      it.error = 'Tipo de registro desconocido (se espera "cotizacion", "cuenta_de_cobro" o "costo")';
    }
  });
  // Cuentas y gastos se enlazan a su cotización por clave: en la nube o en este mismo lote
  items.forEach(it => {
    if (it.kind !== 'cc' && it.kind !== 'gasto') return;
    const clave = it.r.clave_cotizacion;
    it.idx = clave ? data.findIndex(d => d.Clave === clave) : -1;
    it.enLote = clave && it.idx < 0 && clavesLote.has(clave) ? clave : '';
    if (it.kind === 'gasto' && it.gIdx >= 0 && !clave) {
      const actual = data.findIndex(d => d._id && d._id === gastos[it.gIdx].ProyectoId);
      it.idx = actual;
    }
  });

  importPlan = items;
  renderImport();
  $('#import-overlay').classList.add('active');
}

function opcionesProyecto() {
  return data
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => !['Sin respuesta definitiva', 'Desistida'].includes(d.Estado))
    .sort((a, b) => String(b.d['Fecha de envío'] || '').localeCompare(String(a.d['Fecha de envío'] || '')))
    .map(({ d, i }) => `<option value="${i}">${esc(d.Proyecto)}${d.Cliente ? ' · ' + esc(d.Cliente) : ''} · $${formatMoney(valor(d))}</option>`)
    .join('');
}

function renderImport() {
  const opts = opcionesProyecto();
  $('#import-body').innerHTML = importPlan.map((it, n) => {
    const r = it.r || {};
    if (it.error) {
      return `<div class="import-item error"><strong>⚠ ${esc(it.file)}</strong><span>${esc(it.error)}. Se omite.</span></div>`;
    }
    if (it.kind === 'cot') {
      const accion = it.idx >= 0 ? 'Se actualiza' : 'Se crea';
      const hitos = (r.Pagos || []).length;
      return `<div class="import-item"><strong>📄 ${esc(r.Proyecto)}</strong>
        <span>Cotización · ${accion} · ${esc(r.Cliente || r['Razón social'] || 'sin cliente')} · $${formatMoney(parseFloat(numStr(r.Valor)) || 0)}${hitos ? ` · ${hitos} hito(s) de pago` : ''}</span></div>`;
    }
    const destino = it.idx >= 0
      ? `<span>Proyecto: ${esc(data[it.idx].Proyecto)}</span>`
      : it.enLote
        ? `<span>Proyecto: la cotización que se importa en este mismo lote</span>`
        : `<label class="import-pick">${it.kind === 'gasto' ? 'Asignar a un proyecto (opcional):' : 'Escoge el proyecto:'}
            <select data-n="${n}"><option value="">${it.kind === 'gasto' ? 'General (sin proyecto)' : '— Sin asignar (se omite) —'}</option>${opts}</select></label>`;
    if (it.kind === 'gasto') {
      return `<div class="import-item"><strong>🧾 ${esc(r.descripcion || r.categoria || 'Costo')} · −$${formatMoney(parseFloat(numStr(r.valor)) || 0)}</strong>
        <span>Gasto${r.recurrente ? ' 🔁 cada mes' + (r.hasta ? ' hasta ' + esc(r.hasta) : '') : ''} · ${it.gIdx >= 0 ? 'Se actualiza' : 'Se crea'} · ${formatDate(r.fecha)} · ${esc(CATEGORIAS_GASTO.find(c => normTxt(c) === normTxt(r.categoria)) || 'Otros')}${r.proveedor ? ' · ' + esc(r.proveedor) : ''}</span>${destino}</div>`;
    }
    return `<div class="import-item"><strong>💰 ${esc(r.concepto || 'Cuenta de cobro')} · $${formatMoney(parseFloat(numStr(r.valor)) || 0)}</strong>
      <span>Cuenta de cobro · remitida ${formatDate(isoDate(r.remitida) || hoy())}${r.pagada ? ` · pagada ${formatDate(isoDate(r.pagada))}` : ''}</span>${destino}</div>`;
  }).join('') || '<p>No hay registros.</p>';

  $('#import-body').querySelectorAll('select[data-n]').forEach(sel => sel.addEventListener('change', () => {
    importPlan[+sel.dataset.n].idx = sel.value === '' ? -1 : +sel.value;
  }));
  $('#import-apply').style.display = '';
  $('#import-apply').disabled = !importPlan.some(it => !it.error);
}

function closeImport() {
  $('#import-overlay').classList.remove('active');
  importPlan = [];
}

function cotizacionDesdeRegistro(r, prev) {
  const nuevosHitos = (r.Pagos || []).map(p => ({ concepto: String(p.concepto || ''), valor: numStr(p.valor), remitida: '', pagada: '', recibido: '' }));
  // Se conservan los hitos que ya tienen movimiento; los planeados se reemplazan por los del registro
  const conMovimiento = (prev?.Pagos || []).filter(p => p.remitida || p.pagada);
  const usados = new Set(conMovimiento.map(p => normTxt(p.concepto)));
  const fecha = isoDate(r['Fecha de envío']) || prev?.['Fecha de envío'] || hoy();
  return {
    ...(prev || {}),
    Fuente: r.Fuente || prev?.Fuente || 'Otro',
    Proyecto: String(r.Proyecto).trim(),
    Tipo: r.Tipo || prev?.Tipo || 'Otro',
    Cliente: r.Cliente ?? prev?.Cliente ?? '',
    'Razón social': r['Razón social'] ?? prev?.['Razón social'] ?? '',
    'Fecha de envío': fecha,
    Valor: numStr(r.Valor),
    Metraje: numStr(r.Metraje) || prev?.Metraje || '',
    'Observación': r['Observación'] ?? prev?.['Observación'] ?? '',
    Estado: prev?.Estado || r.Estado || 'Enviada',
    'Fecha de último seguimiento': prev?.['Fecha de último seguimiento'] || fecha,
    [F_ADJ]: prev?.[F_ADJ] || '',
    Clave: r.clave,
    Pagos: [...conMovimiento, ...nuevosHitos.filter(p => !usados.has(normTxt(p.concepto)))]
  };
}

// Devuelve false si la cuenta ya estaba registrada igual
function aplicarCuenta(d, r) {
  const v = numStr(r.valor);
  const remitida = isoDate(r.remitida) || hoy();
  const pagos = d.Pagos || (d.Pagos = []);
  let p = pagos.find(x => r.concepto && normTxt(x.concepto) === normTxt(r.concepto))
    || pagos.find(x => !x.remitida && !x.pagada && numStr(x.valor) === v);
  if (p && p.remitida === remitida && numStr(p.valor) === v && (!r.pagada || p.pagada === isoDate(r.pagada))) return false;
  if (!p) { p = { concepto: '', valor: '', remitida: '', pagada: '', recibido: '' }; pagos.push(p); }
  if (r.concepto && !p.concepto) p.concepto = String(r.concepto);
  p.valor = v;
  p.remitida = remitida;
  if (isoDate(r.pagada)) p.pagada = isoDate(r.pagada);
  if (r.recibido !== undefined && r.recibido !== '') p.recibido = numStr(r.recibido);
  // Pasar una cuenta de cobro implica que el proyecto se adjudicó
  if (d.Estado !== 'Adjudicada') d.Estado = 'Adjudicada';
  if (!d[F_ADJ]) d[F_ADJ] = remitida;
  return true;
}

function gastoDesdeRegistro(r, prev, proyectoId) {
  const cat = CATEGORIAS_GASTO.find(c => normTxt(c) === normTxt(r.categoria)) || 'Otros';
  return {
    ...(prev || {}),
    _id: prev?._id || nuevoIdGasto(),
    Fecha: isoDate(r.fecha),
    Valor: numStr(r.valor),
    'Categoría': cat,
    'Descripción': String(r.descripcion || '').trim(),
    Proveedor: String(r.proveedor || prev?.Proveedor || '').trim(),
    ProyectoId: proyectoId || '',
    Recurrente: r.recurrente === undefined ? (prev?.Recurrente || '') : (r.recurrente ? 'mensual' : ''),
    Hasta: r.recurrente === false ? '' : (/^\d{4}-\d{2}$/.test(String(r.hasta || '')) ? String(r.hasta) : (prev?.Hasta || '')),
    ...(r.clave ? { Clave: String(r.clave) } : {})
  };
}

function applyImport() {
  let creadas = 0, actualizadas = 0, cuentas = 0, nGastos = 0, omitidas = 0;
  const porClave = new Map();
  importPlan.filter(it => it.kind === 'cot').forEach(it => {
    const prev = it.idx >= 0 ? data[it.idx] : null;
    const reg = cotizacionDesdeRegistro(it.r, prev);
    if (!reg._id && currentUser) reg._id = cloud.newId();
    if (!reg._id) reg._id = 'local-' + Math.random().toString(36).slice(2, 10);
    if (prev) { data[it.idx] = reg; actualizadas++; } else { data.push(reg); creadas++; }
    porClave.set(it.r.clave, reg);
  });
  const destino = it => it.enLote ? porClave.get(it.enLote) : it.idx >= 0 ? data[it.idx] : null;
  importPlan.filter(it => it.kind === 'cc').forEach(it => {
    const d = destino(it);
    if (!d) { omitidas++; return; }
    if (aplicarCuenta(d, it.r)) cuentas++; else omitidas++;
  });
  importPlan.filter(it => it.kind === 'gasto').forEach(it => {
    const prev = it.gIdx >= 0 ? gastos[it.gIdx] : null;
    const g = gastoDesdeRegistro(it.r, prev, destino(it)?._id);
    if (prev) gastos[it.gIdx] = g; else gastos.push(g);
    nGastos++;
  });
  omitidas += importPlan.filter(it => it.error).length;

  closeImport();
  saveData();
  saveGastos();
  render();
  const partes = [];
  if (creadas) partes.push(`${creadas} cotización(es) creada(s)`);
  if (actualizadas) partes.push(`${actualizadas} actualizada(s)`);
  if (cuentas) partes.push(`${cuentas} cuenta(s) de cobro`);
  if (nGastos) partes.push(`${nGastos} costo(s)`);
  if (omitidas) partes.push(`${omitidas} omitido(s)`);
  toast(partes.join(' · ') || 'Nada que importar', !creadas && !actualizadas && !cuentas && !nGastos);
}

// ── Toast ──
function toast(msg, isError = false) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.style.borderLeft = `3px solid ${isError ? 'var(--perdida)' : 'var(--adjudicada)'}`;
  el.innerHTML = `${isError ? '⚠' : '✓'} ${esc(msg)}`;
  toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

// ── Format ──
function formatMoney(n) {
  return n.toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function formatMoneyShort(n) {
  if (n >= 1e6) return (n / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(Math.round(n));
}
