// A stand-in for a VR headset, for the browser tests of this simulator only.
// No headset is attached where the tests run, so this plays one: it gives the
// page navigator.xr and the WebXR classes, lets the test pose the head and the
// controllers, and lets it read back what the page drew for each eye. It is to
// WebXR what fake-audio.mjs is to Web Audio. It proves that the page talks to
// WebXR correctly; it cannot prove how the result feels on a real headset.
//
// A classic script, added to the simulator's own page (served from localhost
// by serve.mjs) before its scripts run:
//
//   await context.addInitScript({ path: 'parking/tests/fake-xr.js' });
//
// It keeps to what a real headset does where that differs from a canvas:
// - a session starts only from a user's press (transient activation);
// - the layer has its own framebuffer, of another size than the canvas, which
//   is cleared before every frame; a frame is only drawn once a layer is set;
// - the layer can only be made on a context that was made XR compatible;
// - a frame's poses and views can only be used during its callback;
// - the controllers appear only after the session has started, with an event;
// - while a session runs, the window's own requestAnimationFrame callbacks do
//   not run (as on a standalone headset); they run again once it has ended.
//
// The test drives it through window.__fakeXR:
//
//   config({ supported, supportError, rejectSession, stencil, views,
//            eyeWidth, eyeHeight, ipd, holdWindowLoop, manual, countGL,
//            startDelay, floorHeight, hideDocument, compatible, checkErrors })
//       before a session starts
//   setHead({ position: [x, y, z], yaw, pitch, roll })   or { orientation: [x, y, z, w] }
//       in the 'local' space, metres and radians: yaw turns to the left,
//       pitch looks up, roll is about +z (the right-hand rule)
//   setController('left' | 'right', { position, yaw, pitch, roll, orientation,
//       buttons: { trigger: 0..1, squeeze: 0..1, thumbstick, a, b, x, y },
//       stick: [x, y] })     stick: x < 0 left, y < 0 pushed away
//   connect(hand), disconnect(hand)          fire inputsourceschange
//   endSession()                             as the headset's menu would
//   setVisibility('visible' | 'visible-blurred' | 'hidden')
//   emitReset()                              the 'local' space was recentred
//   loseTracking(on)                         no viewer pose while on
//   await step(n, dtMs)                      with config({ manual: true }): n frames
//   capture()   -> { width, height, left, right, both }   PNG data URLs
//   readPixel(eye, u, v) -> [r, g, b, a]     u to the right, v up, 0..1
//   stats, session, layer, state()           what happened
(() => {
  'use strict';
  if (window.__fakeXR) return;

  const cfg = {
    supported: true, // isSessionSupported('immersive-vr')
    supportError: false, // ... rejects instead (a blocked frame does)
    rejectSession: false, // requestSession rejects with NotSupportedError
    stencil: true, // the layer gets a stencil buffer when the page asks for one
    views: 2, // 1: a single view, eye 'none'
    eyeWidth: 672, // px per eye; the two eyes sit side by side
    eyeHeight: 688,
    ipd: 0.063, // m between the eyes
    holdWindowLoop: true, // the window's animation frames wait while a session runs
    manual: false, // frames only on step()
    countGL: true, // count the page's draws by wrapping a few GL calls
    startDelay: 20, // ms before requestSession resolves
    floorHeight: 1.2, // m from the floor up to the 'local' origin
    hideDocument: false, // the document counts as hidden while a session runs (as on some headsets)
    compatible: 'ok', // makeXRCompatible: 'ok', 'slow' (300 ms), 'reject', or 'lose' (the context is lost and restored, as on a PC with two graphics cards)
    checkErrors: true, // ask the context for a GL error after every frame
  };
  // fields of view of the left eye, degrees: wider outwards and downwards
  const FOV = { out: 52, in: 44, up: 48, down: 50 };
  const RAD = Math.PI / 180;

  const stats = {
    sessionsStarted: 0,
    sessionsEnded: 0,
    frames: 0, // frames delivered to the page
    framesWithoutLayer: 0, // wanted, not delivered: no layer was set
    drawsLayer: 0, // draw calls into the layer's framebuffer
    drawsCanvas: 0, // ... into the canvas while a session ran
    drawsOther: 0, // ... into any other framebuffer
    drawsLeft: 0, // ... with the left eye's viewport set
    drawsRight: 0,
    drawsOddViewport: 0, // into the layer, with neither eye's viewport
    drawsOutsideFrame: 0, // into the layer outside a frame's callback
    layerMeddled: 0, // attachments of the layer's framebuffer touched, read or deleted
    clearsLayer: 0,
    clearsWipe: 0, // colour clears of the whole layer after a frame's first draw: they wipe the eye drawn before
    glErrors: [], // GL errors found after a frame
    windowRafHeld: 0, // window.requestAnimationFrame calls made during a session
    rafAfterEnd: 0, // session.requestAnimationFrame calls after it ended
    makeXRCompatible: 0,
    pulses: [], // { hand, value, ms }
    errors: [], // messages of errors thrown in frame callbacks
    stateWarnings: [], // GL state the page left set at the end of a frame
    last: null, // counts of the latest frame
  };

  // ------------------------------------------------------------ the maths
  // Matrices are column-major Float32Array(16), as WebXR hands them out.

  const quatEuler = (yaw = 0, pitch = 0, roll = 0) => {
    // Ry(yaw) * Rx(pitch) * Rz(roll)
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
    const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
    const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
    return [cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr, cy * cp * sr - sy * sp * cr, cy * cp * cr + sy * sp * sr];
  };
  const normQuat = (q) => {
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  };
  const matFrom = (p, q) => {
    const [x, y, z, w] = q;
    const m = new Float32Array(16);
    m[0] = 1 - 2 * (y * y + z * z);
    m[1] = 2 * (x * y + z * w);
    m[2] = 2 * (x * z - y * w);
    m[4] = 2 * (x * y - z * w);
    m[5] = 1 - 2 * (x * x + z * z);
    m[6] = 2 * (y * z + x * w);
    m[8] = 2 * (x * z + y * w);
    m[9] = 2 * (y * z - x * w);
    m[10] = 1 - 2 * (x * x + y * y);
    m[12] = p[0];
    m[13] = p[1];
    m[14] = p[2];
    m[15] = 1;
    return m;
  };
  const mul = (a, b) => {
    const m = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return m;
  };
  // the inverse of a rotation and a translation
  const invRigid = (a) => {
    const m = new Float32Array(16);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = a[r * 4 + c];
    for (let r = 0; r < 3; r++) m[12 + r] = -(m[r] * a[12] + m[4 + r] * a[13] + m[8 + r] * a[14]);
    m[15] = 1;
    return m;
  };
  const quatOf = (m) => {
    const t = m[0] + m[5] + m[10];
    let q;
    if (t > 0) {
      const s = Math.sqrt(t + 1) * 2;
      q = [(m[6] - m[9]) / s, (m[8] - m[2]) / s, (m[1] - m[4]) / s, s / 4];
    } else if (m[0] > m[5] && m[0] > m[10]) {
      const s = Math.sqrt(1 + m[0] - m[5] - m[10]) * 2;
      q = [s / 4, (m[1] + m[4]) / s, (m[8] + m[2]) / s, (m[6] - m[9]) / s];
    } else if (m[5] > m[10]) {
      const s = Math.sqrt(1 + m[5] - m[0] - m[10]) * 2;
      q = [(m[1] + m[4]) / s, s / 4, (m[6] + m[9]) / s, (m[8] - m[2]) / s];
    } else {
      const s = Math.sqrt(1 + m[10] - m[0] - m[5]) * 2;
      q = [(m[8] + m[2]) / s, (m[6] + m[9]) / s, s / 4, (m[1] - m[4]) / s];
    }
    return normQuat(q);
  };
  const IDENT = matFrom([0, 0, 0], [0, 0, 0, 1]);
  const projection = (l, r, b, t, near, far) => {
    // angles in degrees from the axis: l and b negative
    const x0 = near * Math.tan(l * RAD), x1 = near * Math.tan(r * RAD);
    const y0 = near * Math.tan(b * RAD), y1 = near * Math.tan(t * RAD);
    const m = new Float32Array(16);
    m[0] = (2 * near) / (x1 - x0);
    m[5] = (2 * near) / (y1 - y0);
    m[8] = (x1 + x0) / (x1 - x0);
    m[9] = (y1 + y0) / (y1 - y0);
    m[10] = -(far + near) / (far - near);
    m[11] = -1;
    m[14] = (-2 * far * near) / (far - near);
    return m;
  };

  const fail = (name, message) => new DOMException(message, name);
  const point = (x, y, z, w) => (typeof DOMPointReadOnly === 'function' ? new DOMPointReadOnly(x, y, z, w) : Object.freeze({ x, y, z, w }));
  // the on<event> attribute of an event target
  const handler = (proto, type) => {
    const key = Symbol(type);
    Object.defineProperty(proto, 'on' + type, {
      configurable: true,
      get() {
        return this[key] || null;
      },
      set(fn) {
        if (this[key]) this.removeEventListener(type, this[key]);
        this[key] = typeof fn === 'function' ? fn : null;
        if (this[key]) this.addEventListener(type, this[key]);
      },
    });
  };
  const fire = (target, type, props = {}) => {
    const e = new Event(type);
    for (const [k, v] of Object.entries(props)) Object.defineProperty(e, k, { value: v, enumerable: true });
    target.dispatchEvent(e);
  };
  const report = (e) => {
    stats.errors.push(String((e && e.message) || e));
    // as an uncaught error in a callback shows up in a real browser
    if (typeof reportError === 'function') reportError(e);
    else setTimeout(() => { throw e; }, 0);
  };

  // --------------------------------------------------------- WebXR classes

  // Matrices read from a frame's poses and views are only good for that frame
  // (a browser may hand out the same arrays again, overwritten): they are
  // spoiled when the frame is over, so a page that kept one shows it.
  let handed = [];
  class XRRigidTransform {
    constructor(position = {}, orientation = {}) {
      let m = null;
      if (position instanceof Float32Array) {
        m = position; // made here, from a matrix
        this._p = [m[12], m[13], m[14]];
        this._q = quatOf(m);
      } else {
        const p = position || {};
        const o = orientation || {};
        if (p.w !== undefined && p.w !== 1) throw new TypeError('position.w must be 1');
        this._p = [p.x || 0, p.y || 0, p.z || 0];
        const q = [o.x || 0, o.y || 0, o.z || 0, o.w === undefined ? 1 : o.w];
        if (!q.every(Number.isFinite) || !this._p.every(Number.isFinite)) throw new TypeError('not finite');
        if (Math.hypot(...q) === 0) throw fail('InvalidStateError', 'orientation of length 0');
        this._q = normQuat(q);
      }
      this._m = m || matFrom(this._p, this._q);
    }
    get position() {
      return point(this._p[0], this._p[1], this._p[2], 1);
    }
    get orientation() {
      return point(this._q[0], this._q[1], this._q[2], this._q[3]);
    }
    get matrix() {
      const m = new Float32Array(this._m);
      if (this._ofFrame) handed.push(m);
      return m;
    }
    get inverse() {
      const t = new XRRigidTransform(invRigid(this._m));
      t._ofFrame = this._ofFrame;
      return t;
    }
  }

  // A space is where something is, as a matrix into the 'local' space.
  class XRSpace extends EventTarget {
    constructor(where) {
      super();
      this._where = where; // () => matrix, or null while it cannot be found
    }
  }
  class XRReferenceSpace extends XRSpace {
    getOffsetReferenceSpace(offset) {
      if (!(offset instanceof XRRigidTransform)) throw new TypeError('an XRRigidTransform is needed');
      const base = this;
      const m = offset._m;
      return new XRReferenceSpace(() => {
        const b = base._where();
        return b && mul(b, m);
      });
    }
  }
  handler(XRReferenceSpace.prototype, 'reset');

  class XRPose {
    constructor(matrix) {
      this.transform = new XRRigidTransform(matrix);
      this.transform._ofFrame = true;
      this.emulatedPosition = false;
      this.linearVelocity = null;
      this.angularVelocity = null;
    }
  }
  class XRView {
    constructor(frame, eye, matrix, proj, index) {
      this._frame = frame;
      this._index = index;
      this.eye = eye;
      this.transform = new XRRigidTransform(matrix);
      this.transform._ofFrame = true;
      this._proj = proj;
      this.recommendedViewportScale = null;
    }
    get projectionMatrix() {
      const m = new Float32Array(this._proj);
      handed.push(m);
      return m;
    }
    requestViewportScale() {}
  }
  class XRViewerPose extends XRPose {
    constructor(matrix, views) {
      super(matrix);
      this.views = views;
    }
  }

  class XRFrame {
    constructor(session, time) {
      this.session = session;
      this._active = true;
      this.predictedDisplayTime = time;
    }
    _check() {
      if (!this._active) throw fail('InvalidStateError', 'this frame is over: its poses can only be read during its callback');
    }
    getViewerPose(ref) {
      this._check();
      if (!(ref instanceof XRReferenceSpace)) throw new TypeError('a reference space is needed');
      const base = ref._where();
      if (!base || head.lost || this.session.visibilityState === 'hidden') return null;
      const toRef = invRigid(base);
      const h = mul(toRef, matFrom(head.p, head.q));
      const rs = this.session.renderState;
      const views = [];
      if (cfg.views === 1) {
        views.push(new XRView(this, 'none', h, projection(-FOV.out, FOV.out, -FOV.down, FOV.up, rs.depthNear, rs.depthFar), 0));
      } else {
        const off = (x) => mul(h, matFrom([x, 0, 0], [0, 0, 0, 1]));
        views.push(new XRView(this, 'left', off(-cfg.ipd / 2), projection(-FOV.out, FOV.in, -FOV.down, FOV.up, rs.depthNear, rs.depthFar), 0));
        views.push(new XRView(this, 'right', off(cfg.ipd / 2), projection(-FOV.in, FOV.out, -FOV.down, FOV.up, rs.depthNear, rs.depthFar), 1));
      }
      return new XRViewerPose(h, views);
    }
    getPose(space, base) {
      this._check();
      if (!(space instanceof XRSpace) || !(base instanceof XRSpace)) throw new TypeError('two spaces are needed');
      const a = space._where();
      const b = base._where();
      if (!a || !b) return null;
      return new XRPose(mul(invRigid(b), a));
    }
  }

  class XRWebGLLayer {
    constructor(session, gl, init = {}) {
      if (!(session instanceof XRSession)) throw new TypeError('a session is needed');
      if (session._ended) throw fail('InvalidStateError', 'the session has ended');
      const is2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
      const is1 = typeof WebGLRenderingContext !== 'undefined' && gl instanceof WebGLRenderingContext;
      if (!is1 && !is2) throw new TypeError('a WebGL context is needed');
      if (gl.isContextLost()) throw fail('InvalidStateError', 'the context is lost');
      const attrs = gl.getContextAttributes() || {};
      if (!compatible.has(gl) && !attrs.xrCompatible) throw fail('InvalidStateError', 'the context is not XR compatible: await gl.makeXRCompatible() first');
      this._session = session;
      this._gl = gl;
      this._is2 = is2;
      this.antialias = init.antialias !== false;
      this.ignoreDepthValues = !!init.ignoreDepthValues;
      this.fixedFoveation = 0;
      this.framebufferWidth = cfg.eyeWidth * (cfg.views === 1 ? 1 : 2);
      this.framebufferHeight = cfg.eyeHeight;
      this._stencil = !!init.stencil && cfg.stencil;
      this._depth = init.depth !== false;
      this._build();
      layer = this;
    }
    _build() {
      const gl = this._gl;
      const raw = rawOf(gl);
      const W = this.framebufferWidth;
      const H = this.framebufferHeight;
      // saved and put back: the framebuffer, renderbuffer and texture bindings
      // (and the pixel unpack buffer in WebGL2)
      const fb0 = saveFB(gl, this._is2);
      const rb0 = gl.getParameter(gl.RENDERBUFFER_BINDING);
      const tex0 = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const pub0 = this._is2 ? gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) : null;
      if (pub0) gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
      this._tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this._tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.framebuffer = gl.createFramebuffer();
      raw.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._tex, 0);
      if (this._depth || this._stencil) {
        this._rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, this._rb);
        if (this._stencil) {
          gl.renderbufferStorage(gl.RENDERBUFFER, this._is2 ? gl.DEPTH24_STENCIL8 : gl.DEPTH_STENCIL, W, H);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this._rb);
        } else {
          gl.renderbufferStorage(gl.RENDERBUFFER, this._is2 ? gl.DEPTH_COMPONENT24 : gl.DEPTH_COMPONENT16, W, H);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this._rb);
        }
      }
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindTexture(gl.TEXTURE_2D, tex0);
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb0);
      if (pub0) gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, pub0);
      restoreFB(gl, this._is2, fb0);
      if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('fake-xr: the layer framebuffer is incomplete (' + status + ')');
      if (cfg.countGL) wrap(gl);
    }
    getViewport(view) {
      if (!(view instanceof XRView)) throw new TypeError('a view is needed');
      if (!view._frame._active) throw fail('InvalidStateError', 'this view belongs to a frame that is over');
      return eyeRect(view._index);
    }
    static getNativeFramebufferScaleFactor(session) {
      if (!(session instanceof XRSession)) throw new TypeError('a session is needed');
      return 1;
    }
  }
  const eyeRect = (i) => ({ x: i * cfg.eyeWidth, y: 0, width: cfg.eyeWidth, height: cfg.eyeHeight });

  class XRInputSource {
    constructor(hand) {
      const c = controllers[hand];
      this.handedness = hand;
      this.targetRayMode = 'tracked-pointer';
      this.profiles = ['meta-quest-touch-plus', 'oculus-touch-v3', 'oculus-touch', 'generic-trigger-squeeze-thumbstick'];
      const where = () => (session && session.visibilityState === 'visible' ? matFrom(c.p, c.q) : null);
      this.gripSpace = new XRSpace(where);
      this.targetRaySpace = new XRSpace(where);
      this.hand = null;
      // the xr-standard layout: trigger, squeeze, touchpad (none here),
      // thumbstick, A or X, B or Y; axes: touchpad x y (none), thumbstick x y
      const b = () => ({ pressed: false, touched: false, value: 0 });
      this.gamepad = {
        id: '',
        index: -1,
        connected: true,
        mapping: 'xr-standard',
        timestamp: 0,
        axes: [0, 0, 0, 0],
        buttons: [b(), b(), b(), b(), b(), b()],
        hapticActuators: [
          {
            pulse(value, ms) {
              stats.pulses.push({ hand, value, ms });
              return Promise.resolve(true);
            },
          },
        ],
      };
    }
  }

  class XRSession extends EventTarget {
    constructor(features) {
      super();
      this._ended = false;
      this._features = features;
      this._callbacks = [];
      this._id = 0;
      this._pending = null;
      this._state = { baseLayer: null, depthNear: 0.1, depthFar: 1000, inlineVerticalFieldOfView: null, layers: [] };
      this._sources = [];
      this._local = new XRReferenceSpace(() => IDENT);
      this.visibilityState = 'visible';
      this.environmentBlendMode = 'opaque';
      this.interactionMode = 'world-space';
      this.frameRate = 72;
      this.supportedFrameRates = new Float32Array([72, 80, 90, 120]);
    }
    get renderState() {
      return this._state;
    }
    get inputSources() {
      return this._sources.slice();
    }
    get enabledFeatures() {
      return this._features.slice();
    }
    updateRenderState(init = {}) {
      if (this._ended) throw fail('InvalidStateError', 'the session has ended');
      if (init.baseLayer && init.baseLayer._session !== this) throw fail('InvalidStateError', 'the layer was made for another session');
      // takes effect at the next frame
      this._pending = { ...(this._pending || {}), ...init };
    }
    updateTargetFrameRate(rate) {
      this.frameRate = rate;
      return Promise.resolve();
    }
    requestReferenceSpace(type) {
      if (this._ended) return Promise.reject(fail('InvalidStateError', 'the session has ended'));
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (type === 'local') resolve(this._local);
          else if (type === 'viewer') resolve(new XRReferenceSpace(() => (head.lost ? null : matFrom(head.p, head.q))));
          else if (type === 'local-floor' && this._features.includes('local-floor')) resolve(new XRReferenceSpace(() => matFrom([0, -cfg.floorHeight, 0], [0, 0, 0, 1])));
          else reject(fail('NotSupportedError', 'no ' + type + ' reference space in this session'));
        }, 0);
      });
    }
    requestAnimationFrame(callback) {
      if (typeof callback !== 'function') throw new TypeError('a function is needed');
      if (this._ended) {
        stats.rafAfterEnd++;
        return 0;
      }
      this._callbacks.push({ id: ++this._id, callback });
      return this._id;
    }
    cancelAnimationFrame(id) {
      const i = this._callbacks.findIndex((c) => c.id === id);
      if (i >= 0) this._callbacks.splice(i, 1);
    }
    end() {
      if (this._ended) return Promise.reject(fail('InvalidStateError', 'the session has ended'));
      return shutdown(this);
    }
  }
  for (const type of ['end', 'inputsourceschange', 'visibilitychange', 'select', 'selectstart', 'selectend', 'squeeze', 'squeezestart', 'squeezeend', 'frameratechange']) handler(XRSession.prototype, type);

  class XRSystem extends EventTarget {
    isSessionSupported(mode) {
      if (cfg.supportError) return Promise.reject(fail('SecurityError', 'not allowed in this document'));
      return new Promise((resolve) => setTimeout(() => resolve(mode === 'inline' || (mode === 'immersive-vr' && cfg.supported)), 0));
    }
    requestSession(mode, init = {}) {
      if (mode !== 'immersive-vr') return Promise.reject(fail('NotSupportedError', 'only immersive-vr is played here'));
      if (session || starting) return Promise.reject(fail('InvalidStateError', 'a session is running or starting'));
      // as browsers do: only from a user's press
      if (navigator.userActivation && !navigator.userActivation.isActive) return Promise.reject(fail('SecurityError', 'requestSession needs a user gesture'));
      if (!cfg.supported || cfg.rejectSession) return Promise.reject(fail('NotSupportedError', 'no headset'));
      const known = ['viewer', 'local', 'local-floor', 'hand-tracking'];
      for (const f of init.requiredFeatures || []) if (!known.includes(f)) return Promise.reject(fail('NotSupportedError', 'feature ' + f));
      const features = ['viewer', 'local', ...[...(init.requiredFeatures || []), ...(init.optionalFeatures || [])].filter((f) => f === 'local-floor')];
      starting = true;
      return new Promise((resolve) => {
        setTimeout(() => {
          starting = false;
          session = new XRSession([...new Set(features)]);
          stats.sessionsStarted++;
          clock = performance.now();
          if (cfg.hideDocument) hideDocument(true);
          // the controllers turn up a moment after the start, with an event
          setTimeout(() => {
            if (session && !session._ended) for (const hand of ['left', 'right']) if (controllers[hand].on) attach(hand);
          }, 0);
          resolve(session);
        }, cfg.startDelay);
      });
    }
  }
  handler(XRSystem.prototype, 'devicechange');

  // -------------------------------------------------------------- state

  let session = null;
  let starting = false;
  let layer = null;
  let clock = 0; // ms, the time of the latest frame
  const head = { p: [0, 0, 0], q: [0, 0, 0, 1], lost: false };
  const controllers = {
    left: { p: [-0.2, -0.25, -0.35], q: [0, 0, 0, 1], on: true, source: null, down: [false, false] },
    right: { p: [0.2, -0.25, -0.35], q: [0, 0, 0, 1], on: true, source: null, down: [false, false] },
  };
  const compatible = new WeakSet(); // contexts made XR compatible

  function attach(hand) {
    const c = controllers[hand];
    if (!session || session._ended || c.source) return;
    c.source = new XRInputSource(hand);
    applyButtons(hand);
    session._sources.push(c.source);
    fire(session, 'inputsourceschange', { session, added: [c.source], removed: [] });
  }
  function detach(hand) {
    const c = controllers[hand];
    if (!session || !c.source) return;
    const gone = c.source;
    c.source = null;
    c.down = [false, false];
    session._sources = session._sources.filter((s) => s !== gone);
    gone.gamepad.connected = false;
    fire(session, 'inputsourceschange', { session, added: [], removed: [gone] });
  }
  const INDEX = { trigger: 0, squeeze: 1, touchpad: 2, thumbstick: 3, a: 4, x: 4, b: 5, y: 5 };
  function applyButtons(hand) {
    const c = controllers[hand];
    if (!c.source) return;
    const g = c.source.gamepad;
    for (const [name, v] of Object.entries(c.buttons || {})) {
      const i = INDEX[name];
      if (i === undefined) continue;
      const value = typeof v === 'number' ? Math.min(1, Math.max(0, v)) : v ? 1 : 0;
      g.buttons[i].value = value;
      g.buttons[i].pressed = value > 0.25;
      g.buttons[i].touched = value > 0;
    }
    if (c.stick) {
      g.axes[2] = c.stick[0];
      g.axes[3] = c.stick[1];
    }
    g.timestamp = performance.now();
  }
  // select and squeeze events at the press and the release
  function pressEvents(frame) {
    for (const hand of ['left', 'right']) {
      const c = controllers[hand];
      if (!c.source || session.visibilityState !== 'visible') continue;
      ['select', 'squeeze'].forEach((type, i) => {
        const now = c.source.gamepad.buttons[i].pressed;
        if (now && !c.down[i]) fire(session, type + 'start', { frame, inputSource: c.source });
        if (!now && c.down[i]) {
          fire(session, type, { frame, inputSource: c.source });
          fire(session, type + 'end', { frame, inputSource: c.source });
        }
        c.down[i] = now;
      });
    }
  }

  // ------------------------------------------------------ the page's GL

  // the context's own methods, whatever the wrapping below put over them
  const rawOf = (gl) => {
    const proto = Object.getPrototypeOf(gl);
    const call = (name) => (...a) => proto[name].apply(gl, a);
    return { bindFramebuffer: call('bindFramebuffer'), clear: call('clear'), viewport: call('viewport') };
  };
  const saveFB = (gl, is2) => (is2 ? { d: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), r: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) } : { d: gl.getParameter(gl.FRAMEBUFFER_BINDING) });
  const restoreFB = (gl, is2, s) => {
    const raw = rawOf(gl);
    if (is2) {
      raw.bindFramebuffer(gl.DRAW_FRAMEBUFFER, s.d);
      raw.bindFramebuffer(gl.READ_FRAMEBUFFER, s.r);
    } else raw.bindFramebuffer(gl.FRAMEBUFFER, s.d);
  };

  // Counting what the page draws and where: a few methods of this one context
  // get a counting wrapper for as long as the session runs.
  let wrapped = null;
  let inFrame = false;
  let frameCount = null;
  function wrap(gl) {
    if (wrapped) return;
    const proto = Object.getPrototypeOf(gl);
    const is2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    const seen = { fb: saveFB(gl, is2).d, vp: Array.from(gl.getParameter(gl.VIEWPORT)) };
    const sameRect = (r) => seen.vp[0] === r.x && seen.vp[1] === r.y && seen.vp[2] === r.width && seen.vp[3] === r.height;
    const draw = () => {
      if (!session) return;
      if (layer && seen.fb === layer.framebuffer) {
        stats.drawsLayer++;
        if (!inFrame) stats.drawsOutsideFrame++;
        if (frameCount) frameCount.draws++;
        if (sameRect(eyeRect(0))) {
          stats.drawsLeft++;
          if (frameCount) frameCount.left++;
        } else if (cfg.views !== 1 && sameRect(eyeRect(1))) {
          stats.drawsRight++;
          if (frameCount) frameCount.right++;
        } else stats.drawsOddViewport++;
      } else if (seen.fb === null) stats.drawsCanvas++;
      else stats.drawsOther++;
    };
    const names = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'].filter((n) => typeof proto[n] === 'function');
    for (const n of names) {
      gl[n] = function (...a) {
        draw();
        return proto[n].apply(this, a);
      };
    }
    gl.bindFramebuffer = function (target, fb) {
      if (target === gl.FRAMEBUFFER || target === gl.DRAW_FRAMEBUFFER) seen.fb = fb || null;
      return proto.bindFramebuffer.call(this, target, fb);
    };
    gl.viewport = function (x, y, w, h) {
      seen.vp = [x, y, w, h];
      return proto.viewport.call(this, x, y, w, h);
    };
    gl.clear = function (mask) {
      if (session && layer && seen.fb === layer.framebuffer) {
        stats.clearsLayer++;
        if (frameCount) frameCount.clears++;
        if (!inFrame) stats.drawsOutsideFrame++;
        if (frameCount && frameCount.draws > 0 && mask & gl.COLOR_BUFFER_BIT && !gl.isEnabled(gl.SCISSOR_TEST)) stats.clearsWipe++;
      }
      return proto.clear.call(this, mask);
    };
    // The layer's framebuffer is the headset's: a page cannot change, read or
    // delete what is attached to it (a real one refuses with a GL error).
    for (const n of ['framebufferTexture2D', 'framebufferRenderbuffer', 'getFramebufferAttachmentParameter']) {
      gl[n] = function (...a) {
        if (session && layer && seen.fb === layer.framebuffer) {
          stats.layerMeddled++;
          return null;
        }
        return proto[n].apply(this, a);
      };
    }
    gl.deleteFramebuffer = function (fb) {
      if (layer && fb === layer.framebuffer) {
        stats.layerMeddled++;
        return undefined;
      }
      return proto.deleteFramebuffer.call(this, fb);
    };
    wrapped = { gl, names: [...names, 'bindFramebuffer', 'viewport', 'clear', 'framebufferTexture2D', 'framebufferRenderbuffer', 'getFramebufferAttachmentParameter', 'deleteFramebuffer'] };
  }
  function unwrap() {
    if (!wrapped) return;
    for (const n of wrapped.names) delete wrapped.gl[n];
    wrapped = null;
  }

  // What the page left set that would spoil its own next clear. (The
  // headset's own clear of the layer does not care; the page's does.)
  function leftovers(gl) {
    const out = [];
    if (gl.isEnabled(gl.SCISSOR_TEST)) out.push('scissor test left on');
    if (!gl.getParameter(gl.DEPTH_WRITEMASK)) out.push('depth mask left off');
    if (!gl.getParameter(gl.COLOR_WRITEMASK).every(Boolean)) out.push('colour mask left off');
    if ((gl.getParameter(gl.STENCIL_WRITEMASK) & 0xff) !== 0xff) out.push('stencil mask left narrowed');
    return out;
  }

  // The layer is cleared before each frame. Saved and put back: the
  // framebuffer bindings, the scissor test, the colour, depth and stencil
  // write masks and the three clear values.
  function clearLayer() {
    const gl = layer._gl;
    if (gl.isContextLost()) return;
    const raw = rawOf(gl);
    const fb0 = saveFB(gl, layer._is2);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    const cm = gl.getParameter(gl.COLOR_WRITEMASK);
    const dm = gl.getParameter(gl.DEPTH_WRITEMASK);
    const sm = gl.getParameter(gl.STENCIL_WRITEMASK);
    const smb = gl.getParameter(gl.STENCIL_BACK_WRITEMASK);
    const cc = gl.getParameter(gl.COLOR_CLEAR_VALUE);
    const dc = gl.getParameter(gl.DEPTH_CLEAR_VALUE);
    const sc = gl.getParameter(gl.STENCIL_CLEAR_VALUE);
    raw.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.stencilMask(0xff);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clearStencil(0);
    raw.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.clearColor(cc[0], cc[1], cc[2], cc[3]);
    gl.clearDepth(dc);
    gl.clearStencil(sc);
    gl.stencilMaskSeparate(gl.FRONT, sm);
    gl.stencilMaskSeparate(gl.BACK, smb);
    gl.depthMask(dm);
    gl.colorMask(cm[0], cm[1], cm[2], cm[3]);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    restoreFB(gl, layer._is2, fb0);
  }

  // ------------------------------------------------------------- frames

  const nativeRAF = window.requestAnimationFrame.bind(window);
  const nativeCAF = window.cancelAnimationFrame.bind(window);
  // The window's own loop: held back while a session runs.
  const held = new Map(); // our id -> callback
  const live = new Map(); // our id -> the browser's id
  let rafId = 0;
  const holding = () => !!session && cfg.holdWindowLoop;
  window.requestAnimationFrame = (callback) => {
    const id = ++rafId;
    if (holding()) {
      stats.windowRafHeld++;
      held.set(id, callback);
    } else {
      live.set(id, nativeRAF((t) => {
        live.delete(id);
        callback(t);
      }));
    }
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    held.delete(id);
    if (live.has(id)) {
      nativeCAF(live.get(id));
      live.delete(id);
    }
  };
  function releaseHeld() {
    const waiting = [...held];
    held.clear();
    for (const [id, callback] of waiting) {
      live.set(id, nativeRAF((t) => {
        live.delete(id);
        callback(t);
      }));
    }
  }

  function runFrame(time) {
    const s = session;
    if (!s || s._ended || s.visibilityState === 'hidden') return false;
    if (s._pending) {
      const p = s._pending;
      s._pending = null;
      s._state = { ...s._state, ...p };
    }
    if (!s._callbacks.length) return false;
    // no layer, no frames: the callbacks wait
    if (!s._state.baseLayer) {
      stats.framesWithoutLayer++;
      return false;
    }
    clock = time;
    const gl = layer._gl;
    if (!gl.isContextLost()) clearLayer();
    const list = s._callbacks;
    s._callbacks = [];
    const frame = new XRFrame(s, time);
    frameCount = { draws: 0, left: 0, right: 0, clears: 0 };
    inFrame = true;
    pressEvents(frame);
    for (const c of list) {
      try {
        c.callback(time, frame);
      } catch (e) {
        report(e);
      }
    }
    inFrame = false;
    frame._active = false;
    for (const m of handed) m.fill(NaN);
    handed = [];
    stats.frames++;
    stats.last = frameCount;
    frameCount = null;
    if (!gl.isContextLost()) {
      for (const w of leftovers(gl)) if (!stats.stateWarnings.includes(w)) stats.stateWarnings.push(w);
      if (cfg.checkErrors) {
        const err = gl.getError();
        if (err && stats.glErrors.length < 20) stats.glErrors.push('0x' + err.toString(16) + ' in frame ' + stats.frames);
      }
    }
    return true;
  }
  // the display's own loop drives the frames, unless the test steps them
  const tick = (t) => {
    nativeRAF(tick);
    if (!cfg.manual) runFrame(t);
  };
  nativeRAF(tick);

  // Some headsets hide the document while a session shows (others keep it
    // visible): the page must not take that for the user having left.
  let hidden = false;
  function hideDocument(on) {
    if (on === hidden) return;
    hidden = on;
    if (on) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
      delete document.hidden;
      delete document.visibilityState;
    }
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event(on ? 'blur' : 'focus'));
  }

  function shutdown(s) {
    s._ended = true;
    s._callbacks = [];
    for (const hand of ['left', 'right']) {
      controllers[hand].source = null;
      controllers[hand].down = [false, false];
    }
    s._sources = [];
    return new Promise((resolve) => {
      setTimeout(() => {
        if (session === s) session = null;
        unwrap();
        stats.sessionsEnded++;
        hideDocument(false);
        releaseHeld();
        fire(s, 'end', { session: s });
        resolve();
      }, 0);
    });
  }

  // ----------------------------------------------------------- installing

  const makeCompatible = function () {
    stats.makeXRCompatible++;
    const gl = this;
    const mode = cfg.compatible;
    if (mode === 'reject') return new Promise((resolve, reject) => setTimeout(() => reject(fail('InvalidStateError', 'no compatible device')), 0));
    if (mode === 'lose' && !compatible.has(gl)) {
      // As where the headset hangs on another graphics card: the context is
      // lost, and restored if the page asked for that (preventDefault on the
      // loss). The promise settles before the page hears of the restore.
      return new Promise((resolve, reject) => {
        const ext = gl.getExtension('WEBGL_lose_context');
        if (!ext) return reject(fail('InvalidStateError', 'fake-xr: no WEBGL_lose_context'));
        const onLost = (e) => {
          setTimeout(() => {
            if (!e.defaultPrevented) return reject(fail('AbortError', 'the context was lost and the page did not ask for it back'));
            ext.restoreContext();
            compatible.add(gl);
            resolve();
          }, 30);
        };
        gl.canvas.addEventListener('webglcontextlost', onLost, { once: true });
        ext.loseContext();
      });
    }
    return new Promise((resolve) => setTimeout(() => {
      compatible.add(gl);
      resolve();
    }, mode === 'slow' ? 300 : 0));
  };
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) if (C) C.prototype.makeXRCompatible = makeCompatible;

  const system = new XRSystem();
  Object.defineProperty(Navigator.prototype, 'xr', { configurable: true, get: () => system });
  Object.assign(window, { XRSystem, XRSession, XRFrame, XRView, XRPose, XRViewerPose, XRSpace, XRReferenceSpace, XRRigidTransform, XRWebGLLayer, XRInputSource });

  // ------------------------------------------------------- for the test

  const pose = (target, o) => {
    if (o.position) target.p = o.position.slice(0, 3);
    if (o.orientation) target.q = normQuat(o.orientation);
    else if (o.yaw !== undefined || o.pitch !== undefined || o.roll !== undefined) target.q = quatEuler(o.yaw || 0, o.pitch || 0, o.roll || 0);
  };
  function readBack() {
    if (!layer) throw new Error('fake-xr: no layer yet');
    const gl = layer._gl;
    const raw = rawOf(gl);
    const W = layer.framebufferWidth;
    const H = layer.framebufferHeight;
    // saved and put back: the framebuffer bindings (and the pixel pack buffer in WebGL2)
    const fb0 = saveFB(gl, layer._is2);
    const ppb0 = layer._is2 ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) : null;
    if (ppb0) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    raw.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (ppb0) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, ppb0);
    restoreFB(gl, layer._is2, fb0);
    return { px, W, H };
  }

  window.__fakeXR = {
    stats,
    get session() {
      return session;
    },
    get layer() {
      return layer;
    },
    config(options = {}) {
      for (const [k, v] of Object.entries(options)) {
        if (!(k in cfg)) throw new Error('fake-xr: no option ' + k);
        cfg[k] = v;
      }
      return { ...cfg };
    },
    setHead(o = {}) {
      pose(head, o);
    },
    loseTracking(on = true) {
      head.lost = !!on;
    },
    setController(hand, o = {}) {
      const c = controllers[hand];
      if (!c) throw new Error('fake-xr: no hand ' + hand);
      pose(c, o);
      if (o.buttons) c.buttons = { ...(c.buttons || {}), ...o.buttons };
      if (o.stick) c.stick = o.stick.slice(0, 2);
      applyButtons(hand);
    },
    connect(hand) {
      controllers[hand].on = true;
      attach(hand);
    },
    disconnect(hand) {
      controllers[hand].on = false;
      detach(hand);
    },
    endSession() {
      return session && !session._ended ? shutdown(session) : Promise.resolve();
    },
    setVisibility(state) {
      if (!session || session.visibilityState === state) return;
      session.visibilityState = state;
      fire(session, 'visibilitychange', { session });
    },
    emitReset() {
      if (session) fire(session._local, 'reset', { referenceSpace: session._local, transform: null });
    },
    // n frames, dtMs apart on the frames' own clock; each gets a task of its own
    async step(n = 1, dtMs = 1000 / 72) {
      let ran = 0;
      for (let i = 0; i < n; i++) {
        if (runFrame(clock + dtMs)) ran++;
        else clock += dtMs;
        await new Promise((resolve) => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => resolve();
          ch.port2.postMessage(0);
        });
      }
      return ran;
    },
    // The eyes as the page drew them last, as PNG (opaque: alpha is dropped).
    capture() {
      const { px, W, H } = readBack();
      const cut = (x0, w) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = H;
        const g = c.getContext('2d');
        const img = g.createImageData(w, H);
        for (let y = 0; y < H; y++) {
          const src = (H - 1 - y) * W * 4 + x0 * 4;
          img.data.set(px.subarray(src, src + w * 4), y * w * 4);
        }
        for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
        g.putImageData(img, 0, 0);
        return c.toDataURL('image/png');
      };
      const two = cfg.views !== 1;
      return { width: W, height: H, left: cut(0, cfg.eyeWidth), right: two ? cut(cfg.eyeWidth, cfg.eyeWidth) : null, both: cut(0, W) };
    },
    // one pixel of an eye: u to the right, v up, both 0..1
    readPixel(eye, u, v) {
      const { px, W, H } = readBack();
      const i = eye === 'right' ? 1 : 0;
      const x = Math.min(cfg.eyeWidth - 1, Math.max(0, Math.floor(u * cfg.eyeWidth))) + i * cfg.eyeWidth;
      const y = Math.min(H - 1, Math.max(0, Math.floor(v * H)));
      const at = (y * W + x) * 4;
      return [px[at], px[at + 1], px[at + 2], px[at + 3]];
    },
    state() {
      return {
        running: !!session && !session._ended,
        visibility: session ? session.visibilityState : null,
        hasLayer: !!(session && session._state.baseLayer),
        stencil: !!(layer && layer._stencil),
        depthNear: session ? session._state.depthNear : null,
        depthFar: session ? session._state.depthFar : null,
        queued: session ? session._callbacks.length : 0,
        heldWindowFrames: held.size,
        sources: session ? session._sources.map((s) => s.handedness) : [],
        features: session ? session._features.slice() : [],
      };
    },
  };
})();
