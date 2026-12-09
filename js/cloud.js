// Cloud copy of the drill library: Google sign-in (Firebase Authentication)
// and one Firestore document per drill under users/<uid>/drills/.
//
// The drills on the device stay the working copy, so the app works the same
// offline or signed out. When signed in, every change is uploaded and changes
// from other devices are merged in, newest change per drill wins (core/sync.js).
// The Firestore rules also refuse an upload older than the cloud copy, so a
// device that was offline can't overwrite a newer edit.
//
// Firebase is loaded from Google only after the first sign-in (and then at
// every start), so the app doesn't depend on it.
import { FIREBASE_CONFIG, FIREBASE_SDK } from './cloud-config.js';
import { mergeDrills } from './core/sync.js';
import { normalizeDrill } from './core/drills.js';
import { store } from './store.js';
import { trace } from './trace.js';

const FLAG = 'novaplus.cloud.v1'; // '1' once signed in on this device

/** Events: 'change' (status), 'drills' (the library changed from the cloud). */
export const cloud = new EventTarget();

// status: off | loading | unavailable | signed-out | syncing | synced | offline | error
let state = { status: 'off', user: null, lastSync: null, error: null };
export const cloudState = () => state;

function set(patch) {
  state = { ...state, ...patch };
  cloud.dispatchEvent(new Event('change'));
}

let fb = null;          // { auth, db, A: auth module, F: firestore module }
let loading = null;
let uid = null;
let unsubscribe = null;
let remote = [];
let serverSeen = false; // merging waits for one snapshot from the server

const flagged = () => { try { return localStorage.getItem(FLAG) === '1'; } catch { return false; } };

/** Loads Firebase. Safe to call often; the Settings screen calls it so sign-in can open its popup at once. */
export function prepareCloud() {
  if (fb) return Promise.resolve();
  loading ??= (async () => {
    set({ status: 'loading', error: null });
    const [appMod, A, F] = await Promise.all(['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js']
      .map(f => import(FIREBASE_SDK + f)));
    const app = appMod.initializeApp(FIREBASE_CONFIG);
    fb = { auth: A.getAuth(app), db: F.getFirestore(app), A, F };
    trace('cloud', 'Firebase loaded');
    A.onAuthStateChanged(fb.auth, onUser, e => trace('cloud', `auth state error: ${e?.code ?? e?.message}`));
  })().catch(e => {
    loading = null;
    trace('cloud', `Firebase failed to load: ${e?.message ?? e}`);
    set({ status: 'unavailable', error: 'Could not load Google sign-in. Check the connection.' });
  });
  return loading;
}

/** At app start: reconnect if this device was signed in before. */
export function startCloud() {
  store.onChange = () => sync('local change');
  if (flagged()) prepareCloud();
  addEventListener('online', () => { if (flagged() && !fb) prepareCloud(); });
}

/** Firebase handles for other cloud features (cloud-traces.js), or null when signed out. */
export const cloudContext = () => (fb && uid ? { fb, uid } : null);

function onUser(user) {
  unsubscribe?.();
  unsubscribe = null;
  remote = [];
  serverSeen = false;
  if (!user) {
    uid = null;
    trace('cloud', 'signed out');
    set({ status: 'signed-out', user: null });
    return;
  }
  uid = user.uid;
  try { localStorage.setItem(FLAG, '1'); } catch { /* ignore */ }
  trace('cloud', `signed in (user ${uid.slice(0, 6)}…)`);
  set({ status: 'syncing', user: { email: user.email, name: user.displayName }, error: null });
  cloud.dispatchEvent(new Event('signed-in'));
  const { F, db } = fb;
  unsubscribe = F.onSnapshot(F.collection(db, 'users', uid, 'drills'), { includeMetadataChanges: true }, snap => {
    remote = snap.docs.map(d => d.data());
    if (!snap.metadata.fromCache && !serverSeen) {
      serverSeen = true;
      trace('cloud', `cloud has ${remote.length} records`);
    }
    sync('cloud snapshot');
    const pending = snap.metadata.hasPendingWrites;
    if (!pending && !snap.metadata.fromCache) set({ status: 'synced', lastSync: Date.now() });
    else set({ status: navigator.onLine ? 'syncing' : 'offline' });
  }, e => {
    trace('cloud', `listen failed: ${e?.code ?? e?.message}`);
    set({ status: 'error', error: e?.code === 'permission-denied'
      ? 'The cloud database refused access. Check the Firestore security rules.'
      : `Sync failed: ${e?.code ?? e?.message}` });
  });
}

function sync(why) {
  if (!fb || !uid || !serverSeen) return;
  // Cloud drills are normalized like the ones on the device, so a tie only
  // counts as different when the drill really is.
  const r = mergeDrills(store.drills, store.deleted, remote, s => normalizeDrill(JSON.parse(s)));
  if (r.changed) {
    store.replaceAll(r.drills, r.deleted);
    trace('cloud', `library updated from the cloud (${why})`);
    cloud.dispatchEvent(new Event('drills'));
  }
  if (!r.push.length) return;
  trace('cloud', `uploading ${r.push.length} (${why})`, r.push.map(x => `${x.deleted ? 'deleted ' : ''}${x.name ?? x.id}`));
  const { F, db } = fb;
  for (const rec of r.push) {
    // One write per drill: the rules may refuse one stale write, and a batch
    // would then fail as a whole.
    F.setDoc(F.doc(db, 'users', uid, 'drills', encodeURIComponent(rec.id)), rec)
      .catch(e => trace('cloud', `upload of ${rec.name ?? rec.id} refused: ${e?.code ?? e?.message}`));
  }
}

/** Opens Google's sign-in popup. Call straight from a click (popup blockers). */
export async function signIn() {
  if (!fb) {
    await prepareCloud();
    if (!fb) return;
  }
  try {
    await fb.A.signInWithPopup(fb.auth, new fb.A.GoogleAuthProvider());
  } catch (e) {
    trace('cloud', `sign-in failed: ${e?.code ?? e?.message}`);
    if (e?.code === 'auth/popup-closed-by-user' || e?.code === 'auth/cancelled-popup-request') return;
    const why = {
      'auth/unauthorized-domain': 'This site is not on the Firebase authorized domains list.',
      'auth/popup-blocked': 'The browser blocked the sign-in window. Tap Sign in again.',
      'auth/network-request-failed': 'No connection.',
    }[e?.code] ?? (e?.message ?? String(e));
    set({ error: why });
  }
}

export async function signOut() {
  if (!fb) return;
  try { localStorage.removeItem(FLAG); } catch { /* ignore */ }
  await fb.A.signOut(fb.auth);
}
