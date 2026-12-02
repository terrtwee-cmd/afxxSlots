// Base de datos simple basada en un archivo JSON.
// Suficiente para pruebas y para el arranque real con volumen bajo/medio.
// Si más adelante el volumen crece mucho, esto se puede migrar a Postgres/MySQL
// sin cambiar la forma de las funciones de abajo (get/save), solo su implementación.

const fs = require('fs');
const path = require('path');
const persistencia = require('./persistencia');

const DB_PATH = path.join(__dirname, 'data.json');

// Plantilla de arranque: si data.json NO existe (deploy nuevo o disco limpio
// de Render), se copia esta base. Solo trae los datos de cobro (clabe,
// banco, beneficiario...); nunca usuarios ni contrasenas — eso vive en la
// rama "data" del repo y en el aviso de Telegram de cada registro.
const BASE_PATH = path.join(__dirname, 'data.base.json');

// ---- Ajustes que se pueden FIJAR por variable de entorno ----
// Las variables de entorno (Render -> Environment) NO se borran en un
// reinicio ni en un despliegue, a diferencia de data.json. Por eso la CLABE
// se puede fijar aqui para que nunca cambie sola. Si existe la variable, el
// valor del panel de admin se ignora (y el panel lo avisa).
const AJUSTES_FIJOS = {
  clabe: 'DEPOSIT_CLABE',
  bank: 'DEPOSIT_BANK',
  beneficiary: 'DEPOSIT_BENEFICIARY',
  concept: 'DEPOSIT_CONCEPT',
  inviteLink: 'INVITE_LINK'
};

// Ajustes fijados DENTRO del codigo: no dependen de que alguien configure el
// panel de admin, ni de lo que se restaure de la rama "data" o del backup de
// Telegram. Si existe la variable de entorno, esa tiene prioridad.
// La CLABE de la casa quedo fijada por el dueno: 710969000602104654
const AJUSTES_FIJOS_EN_CODIGO = {
  DEPOSIT_CLABE: '710969000602104654'
};

// Banco destino que se muestra en la pantalla de deposito. A diferencia de la
// CLABE, este valor NO queda bloqueado: se siembra con el valor del codigo
// mientras el admin no lo haya cambiado desde el panel. En cuanto el admin
// lo cambia, su valor gana (asi puede cambiar de institucion sin desplegar).
const BANCO_POR_DEFECTO = 'nvio';
const BANCOS_ANTERIORES = ['Stp/clip', 'Fintoc', 'nuevo', ''];

// Enlace de invitacion que se comparte. Puede verse personalizado (por
// ejemplo https://afxxslots.onrender.com/AFXX): el servidor redirige esa
// ruta a la pagina principal. Igual que el banco, se siembra con el valor
// del codigo mientras el admin no lo haya cambiado desde el panel.
const INVITE_LINK_POR_DEFECTO = 'https://afxxslots.onrender.com/AFXX';
const INVITE_LINKS_ANTERIORES = ['https://afxxslots.onrender.com', 'https://twa.afxx.mx/?ch=1270002', ''];

// Compara enlaces ignorando la "/" final, para no sembrar dos veces el mismo.
const sinSlashFinal = (v) => String(v == null ? '' : v).trim().replace(/\/+$/, '');

// Ajustes que estan fijados (por variable de entorno o dentro del codigo).
const ajustesFijos = Object.keys(AJUSTES_FIJOS).filter(
  (k) => !!process.env[AJUSTES_FIJOS[k]] || !!AJUSTES_FIJOS_EN_CODIGO[AJUSTES_FIJOS[k]]
);

function aplicarAjustesFijos(settings) {
  for (const key of ajustesFijos) {
    const varName = AJUSTES_FIJOS[key];
    settings[key] = process.env[varName] || AJUSTES_FIJOS_EN_CODIGO[varName];
  }
  return settings;
}

function defaultData() {
  return {
    // IMPORTANTE: el campo de contraseña del usuario es "password" en TEXTO PLANO
    // (ver advertencia en routes/auth.js). El proyecto fue configurado así a
    // petición expresa del dueño, sabiendo que es inseguro.
    users: [],       // { id, contact, password, status, balance, rolloverRequired, rolloverWagered, createdAt }
    deposits: [],     // { id, userId, method, amount, bonusAccepted, bonusAmount, internalReference, status, createdAt, reviewedAt }
    withdrawals: [],  // { id, userId, accountHolder, bank, accountNumber, amount, status, createdAt, reviewedAt }
    // El usuario invitador manda el ID/contacto de su invitado (ya que el enlace
    // de invitación es el mismo para todos y no permite saber automáticamente
    // quién invitó a quién). El admin revisa y aprueba/rechaza a mano.
    referralClaims: [], // { id, userId, invitedContact, status, createdAt, reviewedAt }
    settings: {
      // Datos de pago que se muestran al usuario en la pantalla de depósito.
      // Se configuran desde el panel de admin (/admin), no por variables de entorno.
      clabe: '710969000602104654',
      bank: 'nvio',
      beneficiary: 'SPEI',
      concept: 'Pago',
      // Enlace único de invitación que se copia al portapapeles cuando el usuario
      // toca "Invita" en cualquier parte de la app. Es el mismo para todos los
      // usuarios y se configura desde el panel de admin. Si el admin nunca lo
      // cambió, se usa este valor por defecto para que la app nunca se quede
      // sin enlace.
      inviteLink: 'https://afxxslots.onrender.com/AFXX',
      // Cuántos referidos válidos (aprobados por el admin) se necesitan para
      // llenar la barra del Cofre de Referidos en la pantalla de Afiliado.
      referralsRequired: 10,
      // Llave del panel de admin. Vacía = se usa la del entorno (ADMIN_KEY).
      // Si tiene valor, ÉSTE manda: así la llave se puede rotar sin tocar
      // el servidor, y no vive en el código del repo (que es público).
      adminKey: ''
    }
  };
}

// ---- Base inicial: la plantilla (data.base.json) si existe, si no los
// ---- valores por defecto. Nunca trae usuarios ni contrasenas.
function baseData() {
  const base = defaultData();
  try {
    if (fs.existsSync(BASE_PATH)) {
      const plantilla = JSON.parse(fs.readFileSync(BASE_PATH, 'utf-8'));
      return {
        ...base,
        ...plantilla,
        settings: { ...base.settings, ...(plantilla.settings || {}) }
      };
    }
  } catch (e) {
    console.error('data.base.json esta danado; se usan los valores por defecto.');
  }
  return base;
}

function load() {
  if (!fs.existsSync(DB_PATH)) {
    save(baseData());
  }
  const raw = fs.readFileSync(DB_PATH, 'utf-8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    console.error('data.json está corrupto o vacío, reiniciando con datos vacíos.');
    data = baseData();
    save(data);
  }
  // Compatibilidad: bases de datos creadas antes de que existiera "settings".
  if (!data.settings) {
    data.settings = baseData().settings;
    save(data);
    return data;
  }
  // Compatibilidad: bases de datos creadas antes de que existieran campos nuevos
  // en "settings" (ej. inviteLink). Si el admin nunca los tocó, los rellenamos
  // con los defaults para que la app no se quede sin valor al leerlos.
  let changed = false;
  const defaults = baseData().settings;
  for (const key of Object.keys(defaults)) {
    if (typeof data.settings[key] === 'undefined') {
      data.settings[key] = defaults[key];
      changed = true;
    }
  }
  if (changed) save(data);

  // El banco destino se siembra con el valor del codigo mientras el admin no
  // lo haya cambiado desde el panel. Si ya lo customize, su valor se respeta.
  if (BANCOS_ANTERIORES.includes(String(data.settings.bank || '').trim())) {
    data.settings.bank = BANCO_POR_DEFECTO;
    save(data);
  }

  // El enlace de invitacion se siembra con el valor del codigo mientras el
  // admin no lo haya cambiado desde el panel. Si ya lo customize, se respeta.
  if (INVITE_LINKS_ANTERIORES.map(sinSlashFinal).includes(sinSlashFinal(data.settings.inviteLink))) {
    data.settings.inviteLink = INVITE_LINK_POR_DEFECTO;
    save(data);
  }

  // Compatibilidad: bases de datos creadas antes de que existiera "referralClaims".
  if (!Array.isArray(data.referralClaims)) {
    data.referralClaims = [];
    save(data);
  }
  // Los valores fijados por variable de entorno mandan sobre el archivo.
  aplicarAjustesFijos(data.settings);
  return data;
}

function save(data) {
  // Marca de tiempo: sirve para saber que version de la base de datos es mas
  // nueva cuando se restaura desde la rama "data" de GitHub.
  data.savedAt = new Date().toISOString();
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2), 'utf-8');
  // Sube la version nueva a GitHub (si hay GITHUB_TOKEN/GITHUB_REPO).
  persistencia.programarGuardado();
}

module.exports = { load, save, ajustesFijos };
