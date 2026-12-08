/* ===== Raw Money · sincronización con Supabase (opcional) =====
   Una fila por usuario en la tabla finanzas_state (user_id, data jsonb, updated_at).
   localStorage sigue siendo la copia de trabajo; la nube es respaldo + sincronización. */
const CLOUD = { client: null, user: null, ready: false, saving: false, lastError: '', enabled: false, stale: false, manual: false };
/* Si la sesión de la nube se pierde sin que tú la cierres, la app NO se bloquea: sigue con tus datos locales
   y avisa para reconectar. Solo se bloquea cuando pulsas «Cerrar sesión». */
const LASTUSER_KEY = 'rawmoney.lastuser';
const cloudWait = ms => new Promise(r => setTimeout(r, ms));
const cloudRetryable = e => !!e && (e.name === 'AuthRetryableFetchError' || /fetch|network|timeout|load failed/i.test(e.message || ''));
function cloudRemember(u) { try { if (u) localStorage.setItem(LASTUSER_KEY, JSON.stringify({ id: u.id, email: u.email })); } catch (e) {} }
function cloudLastUser() { try { return JSON.parse(localStorage.getItem(LASTUSER_KEY) || 'null'); } catch (e) { return null; } }
async function cloudGetSession() { try { const r = await CLOUD.client.auth.getSession(); return { session: r.data && r.data.session, error: r.error }; } catch (e) { return { session: null, error: e }; } }
/* Pasa a modo «sin nube»: sigue desbloqueada con la copia local */
function cloudGoStale(msg) {
  const u = CLOUD.user || cloudLastUser(); if (!u) return false;
  CLOUD.user = CLOUD.user || { id: u.id, email: u.email }; CLOUD.stale = true; setCloudDot();
  if (msg && typeof toast === 'function') toast(msg); return true;
}
async function cloudTryReconnect(silent) {
  if (!CLOUD.client) return false;
  const { session } = await cloudGetSession();
  if (!session) return false;
  const wasStale = CLOUD.stale; CLOUD.user = session.user; CLOUD.stale = false; cloudRemember(session.user); setCloudDot();
  if (wasStale) { await cloudPull(); render(); if (!silent) toast('Nube reconectada'); }
  return true;
}
function cloudEnabled() { return !!(window.SUPABASE && window.SUPABASE.url && window.SUPABASE.anonKey && window.supabase); }

async function initCloud() {
  CLOUD.enabled = cloudEnabled();
  if (!CLOUD.enabled) return;
  CLOUD.client = window.supabase.createClient(window.SUPABASE.url, window.SUPABASE.anonKey);
  let { session, error } = await cloudGetSession();
  if (!session && cloudRetryable(error)) { await cloudWait(1500); ({ session, error } = await cloudGetSession()); }
  CLOUD.user = session ? session.user : null;
  if (session) cloudRemember(session.user);
  else if (cloudRetryable(error) && cloudLastUser()) cloudGoStale(); // sin red: sigues con tus datos locales
  CLOUD.client.auth.onAuthStateChange(async (event, sess) => {
    if (event === 'PASSWORD_RECOVERY') { CLOUD.user = sess ? sess.user : CLOUD.user; formNewPassword(); return; }
    const was = CLOUD.user && CLOUD.user.id; const wasStale = CLOUD.stale;
    if (sess && sess.user) {
      CLOUD.user = sess.user; CLOUD.stale = false; cloudRemember(sess.user); setCloudDot();
      if (sess.user.id !== was) { await cloudPull(); S.locked = false; render(); }
      else if (wasStale) { setTimeout(() => { cloudSave(); toast('Nube reconectada'); }, 0); }
      return;
    }
    if (CLOUD.manual || !was) { CLOUD.user = null; CLOUD.stale = false; if (was) { S.locked = true; render(); } return; }
    // La sesión se perdió sola: no bloquear. Primero ver si otra pestaña ya la renovó; si no, seguir sin nube.
    setTimeout(async () => { if (!(await cloudTryReconnect(true))) cloudGoStale('Se desconectó la nube. Tus datos siguen aquí; reconecta desde Ajustes.'); }, 1500);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && CLOUD.stale) cloudTryReconnect(false); });
  addEventListener('online', () => { if (CLOUD.stale) cloudTryReconnect(false); });
  if (CLOUD.user) { await cloudPull(); }
  CLOUD.ready = true;
}

/* Trae la fila del usuario. Si no existe y hay datos locales, los sube. */
async function cloudPull() {
  if (!CLOUD.client || !CLOUD.user || CLOUD.stale) return;
  const { data, error } = await CLOUD.client.from('finanzas_state').select('data, updated_at').eq('user_id', CLOUD.user.id).maybeSingle();
  if (error) { CLOUD.lastError = error.message; return; }
  if (S.data.demo) { S.data = emptyData(); try { localStorage.setItem(DB_KEY, JSON.stringify(S.data)); } catch (e) {} }
  if (data && data.data && data.data.version === 1) {
    if (data.data.demo) { // si alguna vez se subió la demo, se limpia la nube
      S.data = emptyData(); try { localStorage.setItem(DB_KEY, JSON.stringify(S.data)); } catch (e) {} await cloudPush(); return;
    }
    const remoteTx = (data.data.transactions || []).length; const localTx = (S.data.transactions || []).length;
    // La nube manda, salvo que la nube esté vacía y aquí haya datos reales.
    if (remoteTx > 0 || localTx === 0) { S.data = { ...emptyData(), ...data.data }; try { localStorage.setItem(DB_KEY, JSON.stringify(S.data)); } catch (e) {} }
    else await cloudPush();
  } else if (S.data.transactions.length || S.data.cards.length || S.data.accounts.length) {
    await cloudPush();
  }
}

let cloudT;
function cloudSave() { if (!CLOUD.client || !CLOUD.user || CLOUD.stale) return; clearTimeout(cloudT); cloudT = setTimeout(cloudPush, 900); }
async function cloudPush() {
  if (!CLOUD.client || !CLOUD.user || CLOUD.stale) return;
  if (S.data.demo) { toast('Los datos demo no se guardan en la nube'); return; }
  CLOUD.saving = true; setCloudDot();
  const { error } = await CLOUD.client.from('finanzas_state').upsert({ user_id: CLOUD.user.id, data: S.data, updated_at: new Date().toISOString() });
  CLOUD.saving = false; CLOUD.lastError = error ? error.message : ''; setCloudDot();
  if (error) toast('No se pudo guardar en la nube');
}
function setCloudDot() { const el = document.querySelector('.cloud-dot'); if (!el) return; el.className = 'cloud-dot ' + (CLOUD.stale || CLOUD.lastError ? 'err' : CLOUD.saving ? 'busy' : CLOUD.user ? 'on' : ''); el.title = CLOUD.stale ? 'Nube desconectada: tus datos siguen aquí' : CLOUD.lastError || (CLOUD.saving ? 'Guardando…' : CLOUD.user ? 'Sincronizado' : 'Sin sesión'); }

async function cloudSignIn(email) {
  if (!CLOUD.client) return;
  const { error } = await CLOUD.client.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) toast(error.message); else toast('Te enviamos un enlace a tu correo');
}
async function cloudSignInPassword(email, password) {
  if (!CLOUD.client) return;
  if (!email || !password) { toast('Escribe correo y contraseña'); return; }
  const { error } = await CLOUD.client.auth.signInWithPassword({ email, password });
  if (error) toast(/invalid/i.test(error.message) ? 'Correo o contraseña incorrectos' : error.message);
}
async function cloudSignUp(email, password) {
  if (!CLOUD.client) return;
  if (!email || password.length < 8) { toast('La contraseña debe tener al menos 8 caracteres'); return; }
  const { data, error } = await CLOUD.client.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) { toast(error.message); return; }
  if (data.session) toast('Cuenta creada'); else toast('Cuenta creada: confirma tu correo con el enlace que te enviamos');
}
async function cloudReset(email) {
  if (!CLOUD.client) return;
  if (!email) { toast('Escribe tu correo'); return; }
  const { error } = await CLOUD.client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  if (error) toast(error.message); else toast('Te enviamos un enlace para cambiar la contraseña');
}
function formNewPassword() {
  const dr = openDrawer({ title: 'Nueva contraseña', eyebrow: 'Recuperar acceso', body: `${F.text('pw1', 'Nueva contraseña (mínimo 8 caracteres)', '', '', 'type="password" autocomplete="new-password" required')}${F.text('pw2', 'Repite la contraseña', '', '', 'type="password" autocomplete="new-password" required')}`, saveLabel: 'Guardar contraseña',
    onSave: async (o, f) => { if (o.pw1.length < 8) { toast('Mínimo 8 caracteres'); return; } if (o.pw1 !== o.pw2) { toast('Las contraseñas no coinciden'); return; } const { error } = await CLOUD.client.auth.updateUser({ password: o.pw1 }); if (error) { toast(error.message); return; } closeDrawer(); render(); toast('Contraseña actualizada'); } });
  return dr;
}
async function cloudSignOut() { if (!CLOUD.client) return; CLOUD.manual = true; try { await CLOUD.client.auth.signOut(); } catch (e) {} CLOUD.user = null; CLOUD.stale = false; CLOUD.manual = false; try { localStorage.removeItem(LASTUSER_KEY); } catch (e) {} S.locked = true; render(); }

/* Tarjeta "Nube" para Cuentas y ajustes */
function cloudCardHTML() {
  if (!CLOUD.enabled) return `<div class="card"><div class="ch"><h2>Sesión</h2></div><div class="chips"><button class="btn secondary sm" id="local-pw">Cambiar contraseña</button><button class="btn quiet sm" data-act="lock">Cerrar sesión</button></div></div>`;
  if (CLOUD.user) return `<div class="card"><div class="ch"><h2>Nube</h2><span class="tag ${CLOUD.stale ? 'warn' : 'good'}">${CLOUD.stale ? 'Nube desconectada' : esc(CLOUD.user.email)}</span></div>${CLOUD.stale ? `<p style="font-size:13px">Tu sesión de la nube se venció. Tus datos siguen aquí y se guardan en este navegador. Reconecta para volver a sincronizar.</p>` : ''}${CLOUD.lastError ? `<p class="neg" style="font-size:13px">${esc(CLOUD.lastError)}</p>` : ''}<div class="chips">${CLOUD.stale ? '<button class="btn primary sm" id="cloud-reconnect">Reconectar</button>' : ''}<button class="btn secondary sm" id="cloud-pull">Traer de la nube</button><button class="btn secondary sm" id="cloud-push">Subir ahora</button><button class="btn secondary sm" id="cloud-pw">Cambiar contraseña</button><button class="btn quiet sm" id="cloud-out">Cerrar sesión</button></div></div>`;
  return '';
}
function bindCloudCard(root) {
  const lp = root.querySelector('#local-pw'); if (lp) lp.addEventListener('click', formLocalPassword);
  const o = root.querySelector('#cloud-out'); if (o) o.addEventListener('click', cloudSignOut);
  const rc = root.querySelector('#cloud-reconnect'); if (rc) rc.addEventListener('click', async () => { if (await cloudTryReconnect(false)) { render(); return; } cloudSignOut(); });
  const pwb = root.querySelector('#cloud-pw'); if (pwb) pwb.addEventListener('click', formNewPassword);
  const pl = root.querySelector('#cloud-pull'); if (pl) pl.addEventListener('click', async () => { await cloudPull(); render(); toast('Datos traídos de la nube'); });
  const ps = root.querySelector('#cloud-push'); if (ps) ps.addEventListener('click', async () => { await cloudPush(); toast('Subido'); });
}
